import { computed, onScopeDispose, ref, shallowRef, toRaw } from 'vue'
import type { Balance, Change, Entry, Ledger } from '../shared/types.ts'
import { applyChange, balances, money, OWNER } from '../shared/domain.ts'
import { ask, notify, useLedger } from './app.ts'
import { peopleLabel, zeroBalance } from './entryView.ts'
import { netLabel } from './peopleView.ts'

type EntryChange = Extract<Change, { kind: 'entry' | 'delete' }>

function summary(entry: Entry, ownerLabel: string): string {
  const amount = entry.amount < 0 ? `收 ¥${money(-entry.amount)}` : `支出 ¥${money(entry.amount)}`
  return `${entry.date}　${entry.description}\n${amount}　${peopleLabel(entry.people, ownerLabel)}`
}

function impact(before: Map<string, Balance>, next: Ledger, original: Entry | undefined, entry: Entry | undefined, current: Ledger) {
  const after = balances(next)
  const affected = new Set<string>()
  for (const source of [original, entry]) {
    for (const person of source?.people ?? []) if (person.name !== OWNER) affected.add(person.name)
  }
  const flags = new Set(next.contacts.filter(c => c.longTerm).map(c => c.name))
  const cleared = current.contacts.filter(c => c.longTerm && !flags.has(c.name)).map(c => c.name)
  const lines: string[] = []
  let creditGrows = false
  const metrics = [['charged', '应收'], ['received', '已收'], ['settled', '已结'], ['free', '免费']] as const
  for (const name of affected) {
    const old = before.get(name) ?? zeroBalance, fresh = after.get(name) ?? zeroBalance
    creditGrows ||= fresh.credit > old.credit
    const changes = metrics.filter(([key]) => old[key] !== fresh[key]).map(([key, label]) =>
      `${label} ${money(old[key])} → ${money(fresh[key])}`,
    )
    lines.push(`${name}：${netLabel(old.due - old.credit)} → ${netLabel(fresh.due - fresh.credit)}${changes.length ? `\n　${changes.join('；')}` : ''}`)
  }
  if (cleared.length) lines.push(`长期账目标记将清除，移回日常：${cleared.join('、')}。`)
  return { text: lines.join('\n') || '本笔只有本人，不影响任何联系人余额。', creditGrows, clearsFlag: !!cleared.length }
}

/** Source indices and confirmations are usable only against the revision that opened this form. */
export function useEntryWriter(kind: 'expense' | 'receipt', initialIndex?: number) {
  const app = useLedger()
  const pending = ref(false), errorText = ref('')
  let active = true
  onScopeDispose(() => { active = false })
  function capture(index?: number) {
    const entry = index === undefined ? undefined : app.state.entries[index]
    const original = entry && (kind === 'expense' ? entry.amount > 0 : entry.amount < 0) ? entry : undefined
    return { index, original, revision: app.state.revision }
  }
  const binding = shallowRef(capture(initialIndex))
  function bind(index?: number) {
    binding.value = capture(index)
    errorText.value = ''
  }
  const original = computed(() => binding.value.original)
  const conflict = computed(() => {
    if (app.stale) return '账本有更新，请先刷新账本，核对最新数据后重新操作。'
    if (binding.value.revision !== app.state.revision) return '账本已更新。请取消这份草稿，按最新数据重新打开；本次更改尚未写入。'
    if (binding.value.index !== undefined && !original.value) return '原账目不存在或类型已变更，请返回账目列表。'
    return app.state.warning || ''
  })
  const blocked = computed(() => pending.value || app.busy || !!conflict.value)
  const problem = computed(() => conflict.value || errorText.value)
  function report(error: unknown) {
    errorText.value = error instanceof Error ? error.message : String(error)
    notify(error, 'error')
  }
  async function refresh() {
    if (pending.value || app.busy) return
    pending.value = true
    try { await app.refresh(); errorText.value = '' } catch (error) { report(error) }
    finally { pending.value = false }
  }
  async function write(change: EntryChange): Promise<boolean> {
    if (blocked.value) return false
    const opened = binding.value
    pending.value = true
    errorText.value = ''
    try {
      const deleting = change.kind === 'delete'
      const entry = change.kind === 'entry' ? change.entry : undefined
      // Ordinary new expenses cannot create credit or clear a long-term flag.
      if (opened.original || kind === 'receipt') {
        const current = toRaw(app.state)
        const next = applyChange(current, change)
        const delta = impact(app.stats, next, opened.original, entry, current)
        const prepay = kind === 'receipt' && !deleting && delta.creditGrows
        if (opened.original || prepay || delta.clearsFlag) {
          const verb = deleting ? '删除这笔账目' : prepay ? '确认产生或增加预存' : opened.original ? '保存账目修改' : '确认收款'
          const parts: string[] = []
          if (opened.original) parts.push(`原账目（已保存）\n${summary(opened.original, app.owner.label)}`)
          if (entry) parts.push(`${opened.original ? '修改后' : '本次收款'}\n${summary(entry, app.owner.label)}`)
          parts.push(`当前全账本余额：操作前 → 操作后\n${delta.text}`)
          if (prepay) parts.push('多收部分将作为该参与人的预存，用于抵扣以后应收。')
          if (deleting) parts.push('仅删除上述已保存的账目，忽略表单中尚未保存的内容。')
          const ok = deleting ? '确认删除' : prepay ? '确认并预存' : '确认保存'
          if (!await ask(verb, parts.join('\n\n'), ok)) return false
        }
      }
      if (!active || binding.value !== opened || app.locked) return false
      if (conflict.value) throw new Error(conflict.value)
      await app.change(change)
      return active && binding.value === opened
    } catch (error) {
      if (active) report(error)
      return false
    } finally { pending.value = false }
  }
  function save(entry: Entry) {
    const { index } = binding.value
    return write(index === undefined ? { kind: 'entry', entry } : { kind: 'entry', index, entry })
  }
  function remove() {
    const { index } = binding.value
    return index === undefined ? Promise.resolve(false) : write({ kind: 'delete', index })
  }
  return { original, bind, blocked, pending, problem, save, remove, refresh }
}
