export interface Person { name: string; free: boolean }
export interface Entry { date: string; description: string; amount: number; people: Person[] }
export interface Contact {
  name: string; group: string; aliases: string[]; pin: number | null; longTerm: boolean; archived: boolean
}
export interface Ledger { ownerName?: string; autoAddContacts?: boolean; entries: Entry[]; contacts: Contact[]; groups: string[] }
export interface Balance { charged: number; received: number; settled: number; due: number; credit: number; free: number; count: number; last: string }
export interface Share extends Person { amount: number }
export interface Policy { timezone: string; daily: boolean; retention: number; days: 1 | 7 | 30 }
export interface Backup { name: string; created: string; reason: string; entries: number; contacts: number; groups: number }
export interface Snapshot extends Ledger { revision: string; updated: string; warning: string; backups: Backup[]; canRestore?: boolean; needsOwner?: boolean }
export type State = Snapshot & { policy: Policy; today: string }
export type Change =
  | { kind: 'owner'; name: string }
  | { kind: 'autoAddContacts'; enabled: boolean }
  | { kind: 'entry'; index?: number; entry: Entry }
  | { kind: 'delete'; index: number }
  | { kind: 'contact'; original?: string; contact: Contact }
  | { kind: 'removeContact'; name: string }
  | { kind: 'pins'; names: string[] }
  | { kind: 'groups'; names: string[]; rename?: { from: string; to: string } }
  | { kind: 'append'; entries: Entry[] }
export type Page = 'record' | 'ledger' | 'contacts' | 'settle' | 'data' | 'settings'
export type Target = { page: Page; name?: string; receipt?: boolean; copy?: Entry }
export interface ImportRow { line: number; raw: string; entry?: Entry; error?: string; duplicate?: string }
export interface SessionInfo { id: string; current: boolean; agent: string; last: number; expires: number; temporary: boolean }
