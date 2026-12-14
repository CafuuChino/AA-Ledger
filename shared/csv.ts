import { parse } from 'csv-parse/browser/esm/sync'
import { stringify } from 'csv-stringify/browser/esm/sync'
import {
  addTotal, atSourceLine, checkedDirectory, checkedEntry, emptyContact, FIELD_LIMIT, IMPORT_LIMIT,
  checkedOwner, money, OWNER, parseMoney, PARTICIPANT_LIMIT, personName, validateLedger,
} from './domain.ts'
import type { Contact, Entry, ImportRow, Ledger } from './types.ts'

const HEADER = ['kind', 'name', 'group', 'alias', 'pin_order', 'long_term_debt', 'archived']
const IMPORT_BYTES = 5 * 1024 * 1024
const parseOptions = { columns: false as const, relax_column_count: true, record_delimiter: ['\r\n', '\n'] }
const writeOptions = { record_delimiter: '\n', quoted_match: /\r/ }
type FileName = 'ledger.csv' | 'contacts.csv'
interface Frame { start: number; end: number; next: number; line: number; error?: string }

// Frame logical records, not fields: the CSV library alone decodes quoting/escaping. Bound
// input before allocating parser fields and retain exact text, even for an invalid draft row.
function* frames(text: string, file: FileName, importing: boolean): Generator<Frame> {
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let field = start, column = 1, firstLine = 1, line = 1, count = 0, quoted = false, issue = ''
  const maxColumns = file === 'ledger.csv' ? PARTICIPANT_LIMIT + 3 : HEADER.length
  function endField(end: number) {
    // Quoting may double every character; a guest suffix and its surrounding quotes are also valid.
    if (end - field > 2 * FIELD_LIMIT + 8 && !issue) issue = `第 ${column} 列：字段过长`
  }
  function frame(end: number, next: number): Frame {
    endField(end)
    if (importing && ++count > IMPORT_LIMIT) throw new Error(`${file} 第 ${firstLine} 行：每批最多 ${IMPORT_LIMIT} 条记录`)
    return { start, end, next, line: firstLine, error: issue || undefined }
  }
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 34) {
      if (quoted && text.charCodeAt(i + 1) === 34) i++
      else if (quoted || i === field) quoted = !quoted
    } else if (c === 44 && !quoted) {
      endField(i)
      field = i + 1
      if (++column > maxColumns && !issue) issue = `字段数超过 ${maxColumns} 列`
    } else if (c === 10) {
      if (!quoted) {
        const end = i > start && text.charCodeAt(i - 1) === 13 ? i - 1 : i
        yield frame(end, i + 1)
        firstLine = line + 1; field = start = i + 1; column = 1; issue = ''
      }
      line++
    }
  }
  if (start < text.length) yield frame(text.length, text.length)
}
function syntaxError(err: unknown): string {
  const e = err as { code?: string; index?: number }
  const field = Number.isInteger(e.index) ? `第 ${e.index! + 1} 列` : 'CSV 字段'
  switch (e.code) {
    case 'CSV_QUOTE_NOT_CLOSED': return `${field}：引号未闭合`
    case 'INVALID_OPENING_QUOTE': return `${field}：双引号只能出现在字段开头，内部引号需转义`
    case 'CSV_INVALID_CLOSING_QUOTE': return `${field}：闭合引号后只能是分隔符或记录结束`
    default: return `${field}：CSV 格式不正确，请检查引号、转义和分隔符`
  }
}
function readRows(text: string, file: FileName, importing: boolean,
  visit: (frame: Frame, fields: string[] | undefined, error?: string) => void): void {
  if (typeof text !== 'string') throw new Error(`${file}：需要 UTF-8 文本`)
  if (importing && (text.length > IMPORT_BYTES || (text.length > IMPORT_BYTES / 3 && new Blob([text]).size > IMPORT_BYTES))) {
    throw new Error(`${file}：每次导入不能超过 5 MiB`)
  }
  const batch: Frame[] = []
  // Parse ordinary files in blocks. Isolate syntax failures so one bad quoted field does
  // not discard valid neighboring records or lose any draft text in the import editor.
  function decode(lo: number, hi: number): void {
    if (lo === hi) return
    let rows: string[][]
    try {
      rows = parse(text.slice(batch[lo].start, batch[hi - 1].next), parseOptions)
      if (rows.length !== hi - lo) throw new Error('CSV 记录边界不正确')
    } catch (err) {
      if (hi - lo === 1) visit(batch[lo], undefined, syntaxError(err))
      else { const mid = (lo + hi) >>> 1; decode(lo, mid); decode(mid, hi) }
      return
    }
    for (let i = lo; i < hi; i++) {
      const fields = rows[i - lo]
      if (fields.length !== 1 || fields[0].trim()) visit(batch[i], fields)
    }
  }
  for (const f of frames(text, file, importing)) {
    if (f.error) {
      decode(0, batch.length); batch.length = 0
      visit(f, undefined, f.error)
    } else {
      batch.push(f)
      if (batch.length === 256) { decode(0, batch.length); batch.length = 0 }
    }
  }
  decode(0, batch.length)
}
function ledgerRecord(fields: string[], at: string, ownerName: string): Entry | undefined {
  let n = fields.length
  while (n && !fields[n - 1].trim()) n--
  if (!n) return undefined
  if (n < 4) throw new Error(`${at} 字段数：需要日期、说明、金额及至少一位参与人`)
  let amount: number
  try { amount = parseMoney(fields[2]) } catch (err) { throw new Error(`${at} ${(err as Error).message}`) }
  const people = []
  for (let i = 3; i < n; i++) {
    const token = fields[i].trim(), free = token.endsWith('(free)')
    const name = free ? token.slice(0, -6).trim() : token
    people.push({ name: name === ownerName ? OWNER : name, free })
  }
  return checkedEntry({ date: fields[0], description: fields[1], amount, people }, at)
}
export function readLedger(text: string, ownerName: string = OWNER): Entry[] {
  const entries: Entry[] = [], totals = { expense: 0, cash: 0 }
  readRows(text, 'ledger.csv', false, (frame, fields, error) => {
    const at = `ledger.csv 第 ${frame.line} 行`
    if (!fields) throw new Error(`${at} ${error}`)
    const e = ledgerRecord(fields, at, ownerName)
    if (e) { addTotal(totals, e.amount, 1, at); entries.push(atSourceLine(e, frame.line)) }
  })
  return entries
}
export function readContacts(text: string): Omit<Ledger, 'entries'> {
  let header = false, ownerName: string | undefined, autoAddContacts: boolean | undefined
  const groups: string[] = [], groupLines: number[] = [], contacts = new Map<string, Contact>()
  const aliases: { name: string; alias: string; line: number }[] = []
  const headerError = `表头必须为 ${HEADER.join(',')}`
  readRows(text, 'contacts.csv', false, (frame, fields, error) => {
    const at = `contacts.csv 第 ${frame.line} 行`
    if (!fields) throw new Error(`${at} ${error}`)
    if (!header) {
      if (fields.length !== HEADER.length || HEADER.some((v, i) => fields[i] !== v)) throw new Error(`${at} ${headerError}`)
      header = true; return
    }
    if (fields.length !== HEADER.length) throw new Error(`${at} 字段数：必须恰好为七列`)
    const [kind, rawName, group, alias, pin, debt, archived] = fields
    function unused(...indices: number[]) {
      for (const i of indices) if (fields![i] !== '') throw new Error(`${at} ${HEADER[i]}：${kind} 行的该字段必须留空`)
    }
    function bool(value: string, field: string): boolean {
      if (value !== 'true' && value !== 'false') throw new Error(`${at} ${field}：只能填写小写 true 或 false`)
      return value === 'true'
    }
    switch (kind) {
      case 'owner':
        unused(2, 3, 4, 5, 6)
        if (ownerName !== undefined) throw new Error(`${at}：本人名称重复`)
        ownerName = checkedOwner(rawName)
        break
      case 'auto_add_contacts':
        unused(2, 3, 4, 5, 6)
        if (autoAddContacts !== undefined) throw new Error(`${at}：自动添加联系人设置重复`)
        autoAddContacts = bool(rawName, 'auto_add_contacts')
        break
      case 'group':
        unused(2, 3, 4, 5, 6)
        groups.push(rawName); groupLines.push(frame.line); break
      case 'contact': {
        unused(3)
        const name = personName(rawName, `${at} name`)
        if (contacts.has(name)) throw new Error(`${at} name：联系人“${name}”重复`)
        if (pin !== '' && !/^\d+$/.test(pin)) throw new Error(`${at} pin_order：应为空或正整数`)
        const c: Contact = { ...emptyContact(name), group, pin: pin === '' ? null : Number(pin),
          longTerm: bool(debt, 'long_term_debt'), archived: bool(archived, 'archived') }
        contacts.set(name, atSourceLine(c, frame.line)); break
      }
      case 'alias':
        unused(2, 4, 5, 6)
        aliases.push({ name: personName(rawName, `${at} name`), alias: personName(alias, `${at} alias`), line: frame.line }); break
      default: throw new Error(`${at} kind：必须为 owner、auto_add_contacts、group、contact 或 alias`)
    }
  })
  if (!header) throw new Error(`contacts.csv 第 1 行 ${headerError}`)
  const pairs = new Map<string, Set<string>>()
  for (const { name, alias, line } of aliases) {
    const at = `contacts.csv 第 ${line} 行`, c = contacts.get(name)
    if (!c) throw new Error(`${at} name：别名引用的联系人“${name}”不存在`)
    let seen = pairs.get(name)
    if (!seen) { seen = new Set(); pairs.set(name, seen) }
    if (seen.has(alias)) throw new Error(`${at} alias：“${name}”的别名“${alias}”重复`)
    seen.add(alias); c.aliases.push(alias)
  }
  const book: Omit<Ledger, 'entries'> = checkedDirectory(groups, [...contacts.values()], groupLines)
  if (ownerName !== undefined) book.ownerName = ownerName
  if (autoAddContacts !== undefined) book.autoAddContacts = autoAddContacts
  return book
}
// The internal owner identity stays stable, but both CSV files carry the chosen name.
function tokens(e: Entry, ownerName: string = OWNER): string[] {
  return e.people.map(p => p.name === OWNER ? ownerName : p.free ? `${p.name}(free)` : p.name)
}
export function writeLedger(entries: Entry[], ownerName: string = OWNER): string {
  const totals = { expense: 0, cash: 0 }
  return stringify(entries.map((raw, i) => {
    const at = `账目第 ${i + 1} 条记录`, e = checkedEntry(raw, at)
    addTotal(totals, e.amount, 1, at)
    return [e.date, e.description, money(e.amount), ...tokens(e, ownerName)]
  }), writeOptions)
}
export function writeContacts(ledger: Ledger): string {
  const { groups, contacts, ownerName, autoAddContacts } = validateLedger(ledger), rows: string[][] = [HEADER]
  if (ownerName) rows.push(['owner', ownerName, '', '', '', '', ''])
  if (autoAddContacts !== undefined) rows.push(['auto_add_contacts', String(autoAddContacts), '', '', '', '', ''])
  for (const group of groups) rows.push(['group', group, '', '', '', '', ''])
  for (const c of contacts) {
    rows.push(['contact', c.name, c.group, '', c.pin === null ? '' : String(c.pin), String(c.longTerm), String(c.archived)])
    for (const alias of c.aliases) rows.push(['alias', c.name, '', alias, '', '', ''])
  }
  return stringify(rows, writeOptions)
}
function signature(e: Entry): string { return JSON.stringify([e.date, e.description, e.amount, tokens(e)]) }
export function previewCsv(text: string, existing: Entry[], ownerName: string = OWNER): ImportRow[] {
  const saved = new Map<string, number>(), earlier = new Map<string, number>(), result: ImportRow[] = []
  for (const [i, e] of existing.entries()) {
    const key = signature(e)
    if (!saved.has(key)) saved.set(key, i + 1)
  }
  readRows(text, 'ledger.csv', true, (frame, fields, error) => {
    const at = `ledger.csv 第 ${frame.line} 行`, row: ImportRow = { line: frame.line, raw: text.slice(frame.start, frame.end) }
    if (fields) {
      try {
        const entry = ledgerRecord(fields, at, ownerName)
        if (!entry) return
        row.entry = atSourceLine(entry, frame.line)
        const key = signature(entry), savedAt = saved.get(key), batchAt = earlier.get(key)
        if (savedAt || batchAt) row.duplicate = '可能重复：' + [savedAt && `已有账目第 ${savedAt} 条`, batchAt && `本批第 ${batchAt} 行`].filter(Boolean).join('、')
        if (!batchAt) earlier.set(key, frame.line)
      } catch (err) { row.error = (err as Error).message }
    } else row.error = `${at} ${error}`
    result.push(row)
  })
  return result
}
