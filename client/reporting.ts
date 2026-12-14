import { stringify } from 'csv-stringify/browser/esm/sync'
import { OWNER, money, split } from '../shared/domain.ts'
import type { Entry } from '../shared/types.ts'
import { compareNames } from './peopleView.ts'

export interface DateSpan { start: string; end: string }
export interface Figures {
  opening: number; charged: number; received: number; free: number; settled: number
  closing: number; due: number; credit: number; count: number
}
export interface PersonRow extends Figures { name: string }
export interface Month { month: string; gross: number; received: number; free: number }
export interface Report {
  rows: PersonRow[]; total: Figures; months: Month[]; gross: number; owner: number; debtors: number
}
interface Bucket { beforeCharged: number; beforeReceived: number; charged: number; received: number; free: number; count: number }
export interface Activity {
  index: number; date: string; description: string; role: 'regular' | 'free' | 'receipt'
  charged: number; received: number; free: number; balance: number
}
export interface Statement { figures: Figures; rows: Activity[] }

export const invalidSpan = (span: DateSpan) => Boolean(span.start && span.end && span.end < span.start)
export const spanLabel = (span: DateSpan) => !span.start && !span.end ? '全部日期' : `${span.start || '最早记录'} 至 ${span.end || '最新记录'}`
function bucket(): Bucket { return { beforeCharged: 0, beforeReceived: 0, charged: 0, received: 0, free: 0, count: 0 } }
function figures(b: Bucket): Figures {
  const opening = b.beforeCharged - b.beforeReceived
  const charges = b.beforeCharged + b.charged, receipts = b.beforeReceived + b.received
  const closing = charges - receipts
  return { opening, charged: b.charged, received: b.received, free: b.free, settled: Math.min(charges, receipts), closing,
    due: Math.max(0, closing), credit: Math.max(0, -closing), count: b.count }
}
function include(b: Bucket, before: boolean, charged: number, received: number, free: number, expense: boolean) {
  if (before) { b.beforeCharged += charged; b.beforeReceived += received }
  else { b.charged += charged; b.received += received; b.free += free; if (expense) b.count++ }
}

export function reconcile(entries: Entry[], span: DateSpan): Report {
  if (invalidSpan(span)) throw new Error('结束日期不能早于开始日期。')
  const people = new Map<string, Bucket>(), byMonth = new Map<string, Month>()
  let gross = 0, owner = 0, debtors = 0
  function person(name: string): Bucket {
    let result = people.get(name)
    if (!result) { result = bucket(); people.set(name, result) }
    return result
  }
  for (const entry of entries) {
    if (span.end && entry.date > span.end) continue
    const before = Boolean(span.start && entry.date < span.start)
    let month: Month | undefined
    if (!before) {
      const key = entry.date.slice(0, 7)
      month = byMonth.get(key)
      if (!month) { month = { month: key, gross: 0, received: 0, free: 0 }; byMonth.set(key, month) }
    }
    if (entry.amount < 0) {
      include(person(entry.people[0].name), before, 0, -entry.amount, 0, false)
      if (month) month.received -= entry.amount
      continue
    }
    if (month) { gross += entry.amount; month.gross += entry.amount }
    for (const share of split(entry)) {
      if (share.name === OWNER) { if (month) owner += share.amount; continue }
      const free = share.free ? share.amount : 0
      include(person(share.name), before, share.free ? 0 : share.amount, 0, free, true)
      if (month) month.free += free
    }
  }
  const rows: PersonRow[] = [], total = figures(bucket())
  for (const [name, b] of people) {
    const f = figures(b)
    rows.push({ name, ...f })
    if (f.due > 0) debtors++
    total.opening += f.opening; total.charged += f.charged; total.received += f.received; total.free += f.free
    total.settled += f.settled; total.closing += f.closing; total.due += f.due; total.credit += f.credit; total.count += f.count
  }
  rows.sort((a, b) => b.due - a.due || compareNames(a.name, b.name))
  return { rows, total, gross, owner, debtors, months: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)) }
}

export function statement(entries: Entry[], name: string, span: DateSpan): Statement {
  if (invalidSpan(span)) throw new Error('结束日期不能早于开始日期。')
  const b = bucket(), rows: Activity[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (span.end && entry.date > span.end) continue
    const part = entry.people.findIndex(p => p.name === name)
    if (part === -1) continue
    const before = Boolean(span.start && entry.date < span.start)
    const receipt = entry.amount < 0, guest = entry.people[part].free
    const amount = receipt ? -entry.amount : split(entry)[part].amount
    const charged = receipt || guest ? 0 : amount, received = receipt ? amount : 0, free = guest ? amount : 0
    include(b, before, charged, received, free, !receipt)
    if (!before) rows.push({ index, date: entry.date, description: entry.description,
      role: receipt ? 'receipt' : guest ? 'free' : 'regular', charged, received, free, balance: 0 })
  }
  const f = figures(b)
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.index - a.index)
  // Each row shows the balance after that entry, before undoing it for the preceding row.
  let running = f.closing
  for (const row of rows) { row.balance = running; running -= row.charged - row.received }
  return { figures: f, rows }
}

// Only user text is neutralized; legitimate negative financial values remain numeric.
function sheetText(value: string): string {
  const significant = value.normalize('NFKC').replace(/^[\p{White_Space}\p{Cc}\p{Cf}]*/u, '')
  return /^[=+@-]/u.test(significant) || /^[\t\r\n]/u.test(value) ? `'${value}` : value
}
const csvOptions = { record_delimiter: '\r\n', quoted_match: /[\r\n\t;]/ }
const monetary = (f: Figures) => [f.opening, f.charged, f.received, f.free, f.settled, f.closing, f.due, f.credit].map(money)

export function reconciliationCsv(report: Report, span: DateSpan, ownerName: string): string {
  const rows: (string | number)[][] = [
    ['对账报表（非导入账本）', spanLabel(span), '金额单位：元'],
    ['参与人', '期初净额', '本期应收', '本期已收', '本期免费', '截至期末已结', '期末净额', '期末待收', '期末预存', '本期参与次数'],
  ]
  for (const r of report.rows) rows.push([sheetText(r.name), ...monetary(r), r.count])
  rows.push(['合计', ...monetary(report.total), report.total.count], [], ['本期总支出', sheetText(`${ownerName}自用`), sheetText(`${ownerName}承担（含免费）`), '期末待收人数'],
    [money(report.gross), money(report.owner), money(report.owner + report.total.free), report.debtors], [], ['月份', '本期总支出', '本期已收', '本期免费'])
  for (const m of report.months) rows.push([m.month, money(m.gross), money(m.received), money(m.free)])
  return stringify(rows, csvOptions)
}
export function statementCsv(name: string, data: Statement, span: DateSpan): string {
  const rows: (string | number)[][] = [
    ['个人往来报表（非导入账本）', sheetText(name), spanLabel(span), '金额单位：元'],
    ['期初净额', '本期应收', '本期已收', '本期免费', '截至期末已结', '期末净额', '期末待收', '期末预存'], monetary(data.figures), [],
    ['日期', '说明', '身份', '应收', '已收', '免费', '结余净额'],
  ]
  for (const r of data.rows) rows.push([r.date, sheetText(r.description), r.role === 'receipt' ? '收' : r.role === 'free' ? sheetText(`${name}(free)`) : 'AA',
    money(r.charged), money(r.received), money(r.free), money(r.balance)])
  return stringify(rows, csvOptions)
}
