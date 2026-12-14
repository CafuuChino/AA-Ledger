import { nextTick, ref, type Ref } from 'vue'
import { money } from '../shared/domain.ts'
import type { Balance, Contact } from '../shared/types.ts'

const nameOrder = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { numeric: true })

export function compareNames(a: string, b: string): number {
  return nameOrder.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
}

export function byDirectory(a: Contact, b: Contact) {
  if (a.pin !== null) return b.pin === null ? -1 : a.pin - b.pin
  if (b.pin !== null) return 1
  return compareNames(a.name, b.name)
}

export function directoryGroups(order: readonly string[], contacts: readonly Contact[]) {
  const groups = new Map<string, Contact[]>()
  for (const group of order) groups.set(group, [])
  groups.set('', [])
  for (const c of contacts) groups.get(c.group)!.push(c)
  return [...groups]
}

export function useGroupFolds() {
  const collapsed = ref(new Set<string>())
  function toggleGroup(group: string) {
    if (!collapsed.value.delete(group)) collapsed.value.add(group)
  }
  return { collapsed, toggleGroup }
}

export function balanceStatus(b: Balance): 'due' | 'credit' | 'settled' | null {
  return !b.last ? null : b.due > 0 ? 'due' : b.credit > 0 ? 'credit' : 'settled'
}

export function netLabel(net: number): string {
  const status = net > 0 ? '待收' : net < 0 ? '预存' : '已结清'
  return `${status} ¥${money(Math.abs(net))}`
}

export const compactView = () => window.matchMedia('(max-width: 799px)').matches

export function useDetailNavigation(panel: Ref<HTMLElement | null>) {
  let scrollY = 0
  let trigger: HTMLElement | null = null
  function enter(fromList: boolean) {
    if (!compactView()) {
      void nextTick(() => {
        if (!panel.value) return
        panel.value.scrollTop = 0
        panel.value.focus({ preventScroll: true })
      })
      return
    }
    if (fromList) {
      scrollY = window.scrollY
      trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
    void nextTick(() => {
      panel.value?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    })
  }
  function back() {
    if (!compactView()) return
    void nextTick(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      window.scrollTo(0, scrollY)
    })
  }
  return { enter, back }
}
