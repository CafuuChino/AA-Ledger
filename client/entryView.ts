import type { Balance, Contact, Entry, Ledger, Person, Share } from '../shared/types.ts'
import { OWNER, parseMoney } from '../shared/domain.ts'
import { compareNames } from './peopleView.ts'

export const zeroBalance: Readonly<Balance> = Object.freeze({
  charged: 0, received: 0, settled: 0, due: 0, credit: 0, free: 0, count: 0, last: '',
})

export function personLabel(person: Person, ownerLabel: string): string {
  if (person.name === OWNER) return ownerLabel
  return person.free ? `${person.name}(free)` : person.name
}

export function peopleLabel(people: Person[], ownerLabel: string): string {
  return people.map(person => personLabel(person, ownerLabel)).join('、')
}

export function inputMoney(text: string, allowZero = false): { amount: number | null; error: string } {
  if (!text.trim()) return { amount: null, error: '' }
  try {
    const amount = parseMoney(text.trim())
    if (amount < 0 || (!allowZero && !amount)) {
      return { amount: null, error: allowZero ? '金额不能为负数。' : '请输入大于零的金额。' }
    }
    return { amount, error: '' }
  } catch (error) {
    return { amount: null, error: error instanceof Error ? error.message : '请输入有效金额，最多两位小数。' }
  }
}

export function expenseFlows(shares: Share[]) {
  let charged = 0, free = 0, personal = 0
  for (const share of shares) {
    if (share.name === OWNER) personal += share.amount
    else if (share.free) free += share.amount
    else charged += share.amount
  }
  return { charged, free, personal }
}

/** Picker tiers are frozen for a draft; the split order can subsequently diverge. */
export function makePicker(ledger: Ledger, today: string, historical: ReadonlySet<string>) {
  const contacts = new Map<string, Contact>()
  const pins: Contact[] = []
  for (const contact of ledger.contacts) {
    if (contact.archived && !historical.has(contact.name)) continue
    contacts.set(contact.name, contact)
    if (contact.pin !== null) pins.push(contact)
  }
  const names = new Set([OWNER])
  for (const pin of pins.sort((a, b) => a.pin! - b.pin!)) names.add(pin.name)

  // Clamp to the last day of the preceding month (e.g. March 31 → February 28/29).
  const previous = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
  previous.setUTCDate(0)
  previous.setUTCDate(Math.min(Number(today.slice(8)), previous.getUTCDate()))
  const cutoff = previous.toISOString().slice(0, 10)
  let latest: Entry | undefined
  const recent: Entry[] = []
  for (let i = ledger.entries.length - 1; i >= 0; i--) {
    const entry = ledger.entries[i]
    if (entry.amount <= 0) continue
    if (!latest || entry.date > latest.date) latest = entry
    if (entry.date >= cutoff && entry.date <= today) recent.push(entry)
  }
  function addEntry(entry: Entry) {
    for (const person of entry.people) if (contacts.has(person.name)) names.add(person.name)
  }
  if (latest) addEntry(latest)
  // Stable sort retains reverse source order for expenses on the same day.
  for (const entry of recent.sort((a, b) => b.date.localeCompare(a.date))) addEntry(entry)
  const remaining = [...contacts.keys()].filter(name => !names.has(name))
  for (const name of remaining.sort(compareNames)) names.add(name)
  for (const name of historical) names.add(name)
  return { names: [...names], latest }
}
