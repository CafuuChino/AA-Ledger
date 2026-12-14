import { pinyin } from 'pinyin-pro'
import type { Contact } from '../shared/types.ts'
import { saveBlob } from './app.ts'

type Searchable = Pick<Contact, 'name' | 'aliases'>
const index = new WeakMap<Searchable, string[]>()
export function matches(contact: Searchable, query: string): boolean {
  const term = query.trim().toLowerCase()
  if (!term) return true
  let terms = index.get(contact)
  if (!terms) {
    terms = [contact.name, ...contact.aliases].flatMap(value => [value.toLowerCase(),
      pinyin(value, { pattern: 'first', toneType: 'none', separator: '' }).toLowerCase()])
    index.set(contact, terms)
  }
  return terms.some(value => value.includes(term))
}
export function saveText(filename: string, content: string): void {
  saveBlob(filename, new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
}
