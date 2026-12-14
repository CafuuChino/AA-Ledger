import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { Dialog, Notify } from 'quasar'
import { balances, emptyContact, OWNER } from '../shared/domain.ts'
import type { Change, Contact, State, Target } from '../shared/types.ts'

export function notify(message: unknown, kind?: 'success' | 'error' | 'info') {
  if (message instanceof Expired) return
  const color = kind || (message instanceof Error ? 'error' : 'success')
  Notify.create({ message: message instanceof Error ? message.message : String(message), position: 'top',
    color: color === 'error' ? 'negative' : color === 'info' ? 'primary' : 'positive', timeout: 3300 })
}
export function ask(title: string, message: string, ok = '确认'): Promise<boolean> {
  return new Promise(resolve => {
    Dialog.create({ title, message, ok: { label: ok, unelevated: true }, cancel: { label: '取消', flat: true },
      dark: document.documentElement.dataset.mode === 'dark', persistent: true })
      .onOk(() => resolve(true)).onDismiss(() => resolve(false))
  })
}
class Expired extends Error {}
export class RequestError extends Error { retry = 0 }
const locked = ref(true)
let expiry = 0
let timer: number | undefined
function scheduleLock(end: number) {
  expiry = end
  window.clearTimeout(timer)
  const remaining = end - Date.now()
  if (remaining <= 0) {
    locked.value = true
    document.activeElement instanceof HTMLElement && document.activeElement.blur()
  } else timer = window.setTimeout(() => scheduleLock(end), Math.min(remaining, 2_000_000_000))
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && expiry && Date.now() >= expiry) scheduleLock(0)
})
async function request(path: string, body?: unknown) {
  let response: Response
  try {
    response = await fetch(path, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AA-Request': '1' }, body: JSON.stringify(body),
    })
  } catch { throw new Error('无法连接服务器，请检查网络后再试') }
  if (response.status === 401) { scheduleLock(0); throw new Expired('会话已过期，请重新登录') }
  if (!response.ok) {
    const data = response.headers.get('content-type')?.includes('json') ? await response.json() : null
    const error = new RequestError(data?.error || `请求失败 (${response.status})`)
    error.retry = data?.retry || 0
    throw error
  }
  const end = Number(response.headers.get('x-session-expiry'))
  if (end && end !== expiry) scheduleLock(end)
  return response
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  return (await request(path, body)).json()
}
export function saveBlob(name: string, blob: Blob) {
  const anchor = document.createElement('a')
  anchor.download = name
  anchor.href = URL.createObjectURL(blob)
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30000)
}
export async function download(path: string, filename: string) {
  saveBlob(filename, await (await request(path)).blob())
}

export const useLedger = defineStore('ledger', () => {
  const snapshot = shallowRef<State>()
  const state = computed(() => snapshot.value!)
  const owner = computed(() => {
    const name = state.value.ownerName ?? OWNER
    return { name, aliases: [OWNER], label: name === OWNER ? OWNER : `${name}（本人）` }
  })
  const ready = computed(() => !!snapshot.value)
  const stats = computed(() => balances(state.value))
  const autoAddContacts = computed(() => state.value.autoAddContacts !== false)
  // Settlement and history include everyone, even when the directory is deliberately smaller.
  const participants = computed<(Contact & { unlisted?: true })[]>(() => {
    const contacts = state.value.contacts
    if (stats.value.size === contacts.length) return contacts
    const listed = new Set(contacts.map(c => c.name))
    const people: (Contact & { unlisted?: true })[] = contacts.slice()
    for (const name of stats.value.keys()) if (!listed.has(name)) people.push({ ...emptyContact(name), unlisted: true })
    return people
  })
  const target = shallowRef<Target>({ page: 'record' })
  const navId = ref(0)
  const busy = ref(false)
  const stale = ref(false)
  const columns = ref<'auto'|'2'|'3'>(localStorage.columns || 'auto')
  const theme = ref<'auto'|'light'|'dark'>(localStorage.theme || 'auto')
  const dark = matchMedia('(prefers-color-scheme: dark)')
  function applyTheme() {
    document.documentElement.dataset.mode = theme.value === 'auto' ? dark.matches ? 'dark' : 'light' : theme.value
  }
  dark.addEventListener('change', applyTheme)
  watch(theme, value => { localStorage.theme = value; applyTheme() }, { immediate: true })
  watch(columns, value => { localStorage.columns = value })
  function go(next: Target) {
    target.value = next
    navId.value++
    window.scrollTo(0, 0)
  }
  function setState(value: State) {
    snapshot.value = value
    stale.value = false
  }
  async function refresh() { setState(await api<State>('/api/state')) }
  async function resume(token?: string, temporary?: boolean) {
    const fresh = token ? await api<State>('/api/login', { token, temporary }) : await api<State>('/api/state')
    if (snapshot.value && snapshot.value.revision !== fresh.revision) stale.value = true
    else setState(fresh)
    locked.value = false
  }
  async function change(change: Change) {
    if (busy.value || stale.value) throw new Error('数据已变化或正在保存，请刷新后再操作')
    busy.value = true
    try {
      setState(await api<State>('/api/change', { revision: state.value.revision, change }))
    } catch (error) {
      if (!locked.value) {
        const fresh = await api<State>('/api/state')
        if (fresh.revision !== state.value.revision || fresh.warning) stale.value = true
      }
      throw error
    } finally { busy.value = false }
  }
  function clear() {
    scheduleLock(0)
    snapshot.value = undefined
    stale.value = false
    go({ page: 'record' })
  }
  async function logout() {
    await api('/api/logout', {})
    clear()
  }
  return { state, owner, ready, stats, autoAddContacts, participants, target, navId, busy, columns, theme, stale, locked, setState, change, refresh, resume, go, clear, logout }
})
