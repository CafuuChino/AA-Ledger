import type { Balance, Change, Contact, Entry, Ledger, Person, Share } from './types.ts'

export const OWNER = '本人'
export const FIELD_LIMIT = 16_384
export const PARTICIPANT_LIMIT = 4_096
export const IMPORT_LIMIT = 50_000
const FREE = '(free)'
const sourceLines = new WeakMap<object, number>()

// File locations are diagnostic only; never serialize them or use them as identities.
export function atSourceLine<T extends object>(record: T, line: number): T {
  sourceLines.set(record, line)
  return record
}
function location(file: string, record: unknown, index: number): string {
  const line = typeof record === 'object' && record !== null ? sourceLines.get(record) : undefined
  return line === undefined ? `${file} 第 ${index + 1} 条记录` : `${file} 第 ${line} 行`
}
function fail(at: string, reason: string): never { throw new Error(`${at}：${reason}`) }
function object(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(at, '应为对象')
  return value as Record<string, unknown>
}
function shape(value: unknown, at: string, required: readonly string[], optional: readonly string[] = []) {
  const obj = object(value, at)
  for (const key of required) if (!Object.hasOwn(obj, key)) fail(at, `缺少字段 ${key}`)
  for (const key of Object.keys(obj)) if (!required.includes(key) && !optional.includes(key)) fail(at, `不支持字段 ${key}`)
  return obj
}
function list(value: unknown, at: string): unknown[] {
  return Array.isArray(value) ? value : fail(at, '应为列表')
}
// Preserve references (in particular the ledger on metadata-only edits) unless normalization changes a value.
function mapped<I, T>(items: I[], fn: (item: I, index: number) => T): T[] {
  let result: (I | T)[] = items
  for (let i = 0; i < items.length; i++) {
    const value = fn(items[i], i)
    if (!Object.is(value, items[i])) {
      if (result === items) result = items.slice()
      result[i] = value
    }
  }
  return result as T[]
}
function text(value: unknown, at: string): string {
  if (typeof value !== 'string') fail(at, '应为文本')
  if (value.length > FIELD_LIMIT) fail(at, `文本不能超过 ${FIELD_LIMIT} 个字符`)
  if (/[\uD800-\uDFFF]/u.test(value)) fail(at, '包含无法保存为 UTF-8 的字符')
  return value
}
function label(value: unknown, at: string): string {
  const name = text(value, at).trim()
  return name || fail(at, '不能为空')
}
export function personName(value: unknown, at: string, ownerAllowed = false): string {
  const name = label(value, at)
  if (name.endsWith(FREE)) fail(at, '规范姓名不能以 (free) 结尾')
  if (!ownerAllowed && name === OWNER) fail(at, '“本人”是保留名称，不能作为联系人')
  return name
}
export function checkedOwner(value: unknown): string {
  const name = personName(value, '本人名称', true)
  if (name.length > 32 || /[\r\n]/.test(name)) fail('本人名称', '须为单行文本，最多 32 个字符')
  return name
}
function flag(value: unknown, at: string): boolean {
  return typeof value === 'boolean' ? value : fail(at, '应为布尔值')
}
function safeAmount(value: unknown, at: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(at, '金额必须是精确范围内的整数分')
  return value
}
export function money(fen: number): string {
  safeAmount(fen, '金额')
  const digits = String(Math.abs(fen)).padStart(3, '0')
  return `${fen < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`
}
export function parseMoney(text: string): number {
  const match = typeof text === 'string' && /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) fail('金额', '请输入不含分隔符且最多两位小数的十进制金额')
  const fen = Number(match[2] + (match[3] ?? '').padEnd(2, '0'))
  safeAmount(fen, '金额')
  return fen !== 0 && match[1] === '-' ? -fen : fen
}
function calendar(value: unknown, at: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(at, '应为 YYYY-MM-DD 格式的日期')
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8))
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
  if (year === 0 || month < 1 || month > 12 || day < 1 || day > days) fail(at, '不是有效的公历日期')
  return value
}
export function checkedEntry(value: unknown, at: string): Entry {
  const obj = shape(value, at, ['date', 'description', 'amount', 'people'])
  const date = calendar(obj.date, `${at} 日期`)
  const description = text(obj.description, `${at} 说明`)
  if (!description.trim()) fail(`${at} 说明`, '不能为空')
  const amount = safeAmount(obj.amount, `${at} 金额`)
  if (amount === 0) fail(`${at} 金额`, '不能为零')
  const people = participants(obj.people, amount, at)
  return people === obj.people ? value as Entry : { date, description, amount, people }
}
function participants(value: unknown, amount: number, at: string): Person[] {
  const raw = list(value, `${at} 参与人`)
  if (!raw.length || raw.length > PARTICIPANT_LIMIT) fail(`${at} 参与人`, `人数必须为 1 至 ${PARTICIPANT_LIMIT}`)
  if (amount < 0 && raw.length !== 1) fail(`${at} 付款人`, '收款只能有一个普通参与人')
  const seen = new Set<string>()
  return mapped(raw, (p, i): Person => {
    const field = `${at} 第 ${i + 1} 位参与人`, person = shape(p, field, ['name', 'free'])
    const name = personName(person.name, field, true), free = flag(person.free, `${field} 免费标记`)
    if (free && name === OWNER) fail(field, '本人不能设置为免费')
    if (amount < 0 && (name === OWNER || free)) fail(field, '收款的付款人不能是本人或免费来宾')
    if (seen.has(name)) fail(field, `姓名“${name}”重复`)
    seen.add(name)
    return name === person.name ? p as Person : { name, free }
  })
}

// Receipts visit their sole payer with a negative amount. The dividend after subtracting
// the remainder is exactly divisible, even at the upper end of the safe-integer range.
function portions(entry: Entry, visit: (person: Person, amount: number) => void): void {
  if (entry.amount < 0) { visit(entry.people[0], entry.amount); return }
  const n = entry.people.length, remainder = entry.amount % n, base = (entry.amount - remainder) / n
  for (let i = 0; i < n; i++) visit(entry.people[i], base + (i < remainder ? 1 : 0))
}
export function split(entry: Entry): Share[] {
  safeAmount(entry.amount, '金额')
  if (entry.amount <= 0) return []
  const people = participants(entry.people, entry.amount, '分摊'), shares: Share[] = []
  portions(people === entry.people ? entry : { ...entry, people }, (person, amount) => shares.push({ ...person, amount }))
  return shares
}
export function emptyContact(name: string): Contact {
  return { name: personName(name, '姓名'), group: '', aliases: [], pin: null, longTerm: false, archived: false }
}
function unique<T>(seen: Set<T>, value: T, at: string): T {
  if (seen.has(value)) fail(at, `“${value}”重复`)
  seen.add(value)
  return value
}
function checkedContact(value: unknown, at: string): Contact {
  const obj = shape(value, at, ['name', 'group', 'aliases', 'pin', 'longTerm', 'archived'])
  const name = personName(obj.name, `${at} 姓名`), group = text(obj.group, `${at} 分组`).trim()
  const seen = new Set<string>()
  const aliases = mapped(list(obj.aliases, `${at} 别名`), alias => unique(seen, personName(alias, `${at} 别名`), `${at} 别名`))
  const pin = obj.pin
  if (pin !== null && (typeof pin !== 'number' || !Number.isSafeInteger(pin) || pin < 1)) fail(`${at} pin_order`, '置顶序号必须为空或正整数')
  const longTerm = flag(obj.longTerm, `${at} long_term_debt`), archived = flag(obj.archived, `${at} archived`)
  if (name === obj.name && group === obj.group && aliases === obj.aliases) return value as Contact
  const out = { name, group, aliases, pin, longTerm, archived }, line = sourceLines.get(obj)
  return line === undefined ? out : atSourceLine(out, line)
}
function directory(groupInput: unknown, contactInput: unknown, groupLines?: number[]) {
  const groupSet = new Set<string>(), names = new Map<string, Contact>(), aliasSet = new Set<string>(), pins = new Set<number>()
  const groups = mapped(list(groupInput, '分组'), (g, i) => {
    const at = groupLines ? `contacts.csv 第 ${groupLines[i]} 行 分组` : `第 ${i + 1} 个分组`
    return unique(groupSet, label(g, at), at)
  })
  const contacts = mapped(list(contactInput, '联系人'), (raw, i) => {
    const at = location('contacts.csv', raw, i), c = checkedContact(raw, at)
    if (names.has(c.name)) fail(`${at} 姓名`, `已存在联系人“${c.name}”`)
    if (c.group && !groupSet.has(c.group)) fail(`${at} group`, `分组“${c.group}”不存在`)
    if (c.pin !== null) unique(pins, c.pin, `${at} pin_order`)
    names.set(c.name, c)
    for (const alias of c.aliases) aliasSet.add(alias)
    return c
  })
  return { groups, contacts, names, aliasSet }
}
export function checkedDirectory(groups: string[], contacts: Contact[], groupLines: number[]): Pick<Ledger, 'contacts' | 'groups'> {
  const book = directory(groups, contacts, groupLines)
  return { groups: book.groups, contacts: book.contacts }
}
interface Totals { expense: number; cash: number }
export function addTotal(totals: Totals, amount: number, direction: 1 | -1, at: string): void {
  const key = amount > 0 ? 'expense' : 'cash'
  totals[key] += Math.abs(amount) * direction
  if (!Number.isSafeInteger(totals[key])) fail(`${at} 金额`, `${key === 'expense' ? '支出' : '已收'}合计超出精确整数范围`)
}
interface Model extends Ledger, Totals {
  names: Map<string, Contact>; aliasSet: Set<string>; net: Map<string, number>; originalContacts: Contact[]
  unlisted: Set<string>
}
function post(m: Model, entry: Entry, direction: 1 | -1, at: string, discover = m.autoAddContacts !== false): void {
  addTotal(m, entry.amount, direction, at)
  portions(entry, (p, amount) => {
    if (p.name === OWNER) return
    if (!m.names.has(p.name) && !m.unlisted.has(p.name)) {
      if (m.aliasSet.has(p.name)) fail(`${at} 参与人`, `“${p.name}”是别名，请明确选择规范姓名`)
      if (discover) {
        const contact = emptyContact(p.name)
        m.names.set(p.name, contact)
        if (m.contacts === m.originalContacts) m.contacts = m.contacts.slice()
        m.contacts.push(contact)
      } else m.unlisted.add(p.name)
    }
    if (!p.free) m.net.set(p.name, (m.net.get(p.name) ?? 0) + direction * amount)
  })
}
function model(ledger: Ledger): Model {
  const obj = object(ledger, '账本'), book = directory(obj.groups, obj.contacts)
  const m: Model = { ...book, entries: [], originalContacts: book.contacts, net: new Map(), unlisted: new Set(), expense: 0, cash: 0 }
  if (obj.ownerName !== undefined) m.ownerName = checkedOwner(obj.ownerName)
  if (obj.autoAddContacts !== undefined) m.autoAddContacts = flag(obj.autoAddContacts, '自动添加联系人')
  // Only legacy books and explicit directory rebuilds infer contacts from existing rows.
  // Once the setting is saved, it applies to first appearances, never to replay.
  const rebuild = m.autoAddContacts === undefined
  m.entries = mapped(list(obj.entries, '账目'), (raw, i) => {
    const at = location('ledger.csv', raw, i), entry = checkedEntry(raw, at)
    post(m, entry, 1, at, rebuild)
    return entry
  })
  for (const [i, c] of m.contacts.entries()) {
    if (c.longTerm && (m.net.get(c.name) ?? 0) <= 0) fail(`${location('contacts.csv', c, i)} long_term_debt`, `“${c.name}”没有待收，不能设置长期账目`)
  }
  return m
}
function data({ entries, contacts, groups, ownerName = OWNER, autoAddContacts, unlisted }: Model): Ledger {
  const ledger: Ledger = { entries, contacts, groups }
  if (autoAddContacts !== undefined) ledger.autoAddContacts = autoAddContacts
  if (ownerName === OWNER) return ledger
  const folded = ownerName.toLowerCase()
  const conflicts = (name: string) => name.toLowerCase() === folded
  if (contacts.some(c => conflicts(c.name) || c.aliases.some(conflicts))) {
    fail('本人名称', `“${ownerName}”与联系人姓名或别名重复，不能合并身份`)
  }
  for (const name of unlisted) if (conflicts(name)) fail('本人名称', `“${ownerName}”与参与人重复，不能合并身份`)
  ledger.ownerName = ownerName
  return ledger
}
export function validateLedger(ledger: Ledger): Ledger { return data(model(ledger)) }

function newBalance(): Balance { return { charged: 0, received: 0, settled: 0, due: 0, credit: 0, free: 0, count: 0, last: '' } }
export function balances(ledger: Ledger): Map<string, Balance> {
  const result = new Map<string, Balance>(), totals: Totals = { expense: 0, cash: 0 }
  for (const contact of ledger.contacts) result.set(contact.name, newBalance())
  for (const [i, e] of ledger.entries.entries()) {
    addTotal(totals, e.amount, 1, location('ledger.csv', e, i))
    portions(e, (p, amount) => {
      if (p.name === OWNER) return
      let b = result.get(p.name)
      if (!b) { b = newBalance(); result.set(p.name, b) }
      if (e.date > b.last) b.last = e.date
      if (e.amount < 0) b.received -= amount
      else { b.count++; if (p.free) b.free += amount; else b.charged += amount }
    })
  }
  for (const b of result.values()) {
    b.settled = Math.min(b.charged, b.received)
    b.due = b.charged - b.settled
    b.credit = b.received - b.settled
  }
  return result
}

const changeFields = {
  owner: [['kind', 'name'], []],
  autoAddContacts: [['kind', 'enabled'], []],
  entry: [['kind', 'entry'], ['index']], delete: [['kind', 'index'], []],
  contact: [['kind', 'contact'], ['original']], removeContact: [['kind', 'name'], []],
  pins: [['kind', 'names'], []], groups: [['kind', 'names'], ['rename']], append: [['kind', 'entries'], []],
} as const
function entryIndex(value: unknown, length: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= length) fail('账目序号', '记录不存在，请刷新后重试')
  return value
}
export function applyChange(ledger: Ledger, change: Change): Ledger {
  const obj = object(change, '操作')
  if (typeof obj.kind !== 'string' || !Object.hasOwn(changeFields, obj.kind)) fail('操作', '不支持的操作类型')
  const [required, optional] = changeFields[change.kind]
  shape(obj, '操作', required, optional)
  const m = model(ledger)
  switch (change.kind) {
    case 'owner':
      m.ownerName = checkedOwner(change.name)
      return data(m)
    case 'autoAddContacts':
      m.autoAddContacts = flag(change.enabled, '自动添加联系人')
      return data(m)
    case 'entry': {
      const e = checkedEntry(change.entry, '账目')
      if (change.index === undefined) m.entries = [...m.entries, e]
      else {
        const i = entryIndex(change.index, m.entries.length)
        post(m, m.entries[i], -1, '原账目')
        m.entries = m.entries.slice()
        m.entries[i] = e
      }
      post(m, e, 1, '账目')
      break
    }
    case 'delete': {
      const i = entryIndex(change.index, m.entries.length)
      post(m, m.entries[i], -1, '原账目')
      m.entries = m.entries.slice()
      m.entries.splice(i, 1)
      break
    }
    case 'append': {
      const rows = list(change.entries, '追加账目')
      if (!rows.length || rows.length > IMPORT_LIMIT) fail('追加账目', `每批应有 1 至 ${IMPORT_LIMIT} 条记录`)
      const additions = mapped(rows, (row, i) => {
        const at = `追加第 ${i + 1} 条记录`, entry = checkedEntry(row, at)
        post(m, entry, 1, at)
        return entry
      })
      m.entries = m.entries.concat(additions)
      break
    }
    case 'contact': {
      const c = checkedContact(change.contact, '联系人')
      const original = change.original === undefined ? undefined : personName(change.original, '原姓名')
      if (original !== undefined && !m.names.has(original)) fail('原姓名', '联系人不存在')
      if (original !== c.name && m.names.has(c.name)) fail('姓名', `已存在联系人“${c.name}”`)
      if (original !== undefined && m.unlisted.has(c.name)) fail('姓名', `已有参与人“${c.name}”，不能合并身份`)
      for (const alias of c.aliases) if (alias !== c.name && m.unlisted.has(alias)) fail('别名', `已存在参与人“${alias}”`)
      if (c.group && !m.groups.includes(c.group)) fail('分组', '分组不存在')
      if (c.pin !== null && m.contacts.some(other => other.name !== original && other.pin === c.pin)) fail('pin_order', '置顶序号已使用')
      if (c.longTerm && (original === undefined || (m.net.get(original) ?? 0) <= 0)) fail('长期账目', '只有正待收余额的联系人可设置长期账目')
      if (original === undefined) m.contacts = [...m.contacts, c]
      else {
        m.contacts = m.contacts.map(other => other.name === original ? c : other)
        if (original !== c.name) m.entries = m.entries.map(entry => !entry.people.some(p => p.name === original) ? entry : {
          ...entry, people: entry.people.map(p => p.name === original ? { ...p, name: c.name } : p),
        })
      }
      return data(m)
    }
    case 'removeContact': {
      const name = personName(change.name, '姓名')
      if (!m.names.has(name)) fail('姓名', '联系人不存在')
      if (m.entries.some(e => e.people.some(p => p.name === name))) fail('删除联系人', '存在历史账目，只能归档')
      m.contacts = m.contacts.filter(c => c.name !== name)
      return data(m)
    }
    case 'pins': {
      const ranks = new Map<string, number>()
      for (const raw of list(change.names, '置顶顺序')) {
        const name = personName(raw, '置顶姓名')
        if (!m.names.has(name) || ranks.has(name)) fail('置顶顺序', `联系人“${name}”不存在或重复`)
        ranks.set(name, ranks.size + 1)
      }
      m.contacts = mapped(m.contacts, c => {
        const pin = ranks.get(c.name) ?? null
        return pin === c.pin ? c : { ...c, pin }
      })
      return data(m)
    }
    case 'groups': {
      const set = new Set<string>()
      const groups = mapped(list(change.names, '分组顺序'), g => unique(set, label(g, '分组名称'), '分组名称'))
      let from: string | undefined, to = ''
      if (change.rename !== undefined) {
        const rename = shape(change.rename, '分组改名', ['from', 'to'])
        from = label(rename.from, '原分组名称'); to = label(rename.to, '新分组名称')
        if (!m.groups.includes(from) || m.groups.includes(to) || set.has(from) || !set.has(to)) fail('分组改名', '原分组、新名称与提交的分组列表不一致，不能合并分组')
      }
      m.groups = groups
      m.contacts = mapped(m.contacts, c => {
        const group = c.group === from ? to : set.has(c.group) ? c.group : ''
        return group === c.group ? c : { ...c, group }
      })
      return data(m)
    }
  }
  // Only financial changes may automatically clear flags. Check the whole batch's final balance.
  m.contacts = mapped(m.contacts, c => c.longTerm && (m.net.get(c.name) ?? 0) <= 0 ? { ...c, longTerm: false } : c)
  return data(m)
}
