<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { Entry, Share, Target } from '../shared/types.ts'
import { money, OWNER, split } from '../shared/domain.ts'
import { writeLedger } from '../shared/csv.ts'
import { ask, notify, useLedger } from './app.ts'
import { matches, saveText } from './utils.ts'
import { expenseFlows, inputMoney, peopleLabel } from './entryView.ts'
import { compactView } from './peopleView.ts'
import ContactChoice from './ContactChoice.vue'
import DateRange from './DateRange.vue'
import ExpenseEditor from './ExpenseEditor.vue'
import Receipt from './Receipt.vue'

const props = defineProps<{ target: Target }>()
const app = useLedger()
const tabs = [{ key: 'all', text: '全部' }, { key: 'expense', text: '支出' }, { key: 'receipt', text: '收款' }, { key: 'free', text: '含免费参与人' }] as const
const tab = ref<typeof tabs[number]['key']>('all'), keyword = ref(''), contact = ref(props.target.name ?? '')
const roleFree = ref(false), range = ref({ start: '', end: '' }), rangeKey = ref(0)
const minText = ref(''), maxText = ref(''), filtersOpen = ref(!!contact.value)
const lower = computed(() => inputMoney(minText.value, true)), upper = computed(() => inputMoney(maxText.value, true))
const filterError = computed(() => {
  if (range.value.start && range.value.end && range.value.end < range.value.start) return '结束日期不能早于开始日期。'
  if (lower.value.error) return `最低金额：${lower.value.error}`
  if (upper.value.error) return `最高金额：${upper.value.error}`
  if (lower.value.amount !== null && upper.value.amount !== null && lower.value.amount > upper.value.amount) return '最高金额不能小于最低金额。'
  return ''
})
const filtered = computed(() => !!(tab.value !== 'all' || keyword.value.trim() || contact.value || range.value.start || range.value.end || minText.value.trim() || maxText.value.trim()))
watch(contact, name => { if (!name) roleFree.value = false })
function resetFilters() {
  tab.value = 'all'; keyword.value = ''; contact.value = ''; roleFree.value = false
  range.value = { start: '', end: '' }; rangeKey.value++; minText.value = ''; maxText.value = ''
}

interface Row {
  index: number; entry: Entry; shares: Share[]; charged: number; free: number; hasGuest: boolean; people: string
}
interface Month {
  key: string; count: number; charged: number; received: number; free: number; days: Map<string, Row[]>
}
const rows = computed<Row[]>(() => app.state.entries.map((entry, index) => {
  const shares = entry.amount > 0 ? split(entry) : []
  const { charged, free } = expenseFlows(shares)
  return { index, entry, shares, charged, free, hasGuest: entry.people.some(p => p.free), people: peopleLabel(entry.people, app.owner.label) }
}))
const searchNames = computed(() => {
  const q = keyword.value.trim()
  const names = new Set(q ? app.participants.filter(c => matches(c, q)).map(c => c.name) : [])
  if (q && matches(app.owner, q)) names.add(OWNER)
  return names
})
const report = computed(() => {
  const entries: Entry[] = [], groups = new Map<string, Month>()
  const { start, end } = range.value, who = contact.value, text = keyword.value.trim().toLowerCase()
  const min = lower.value.amount, max = upper.value.amount
  if (!filterError.value) for (const row of rows.value) {
    const e = row.entry, receipt = e.amount < 0
    if ((tab.value === 'expense' && receipt) || (tab.value === 'receipt' && !receipt) || (tab.value === 'free' && !row.hasGuest)) continue
    if ((start && e.date < start) || (end && e.date > end)) continue
    const absolute = Math.abs(e.amount)
    if ((min !== null && absolute < min) || (max !== null && absolute > max)) continue
    let scoped: Share | undefined
    if (who) {
      if (receipt) { if (who !== e.people[0].name || roleFree.value) continue }
      else {
        scoped = row.shares.find(s => s.name === who)
        if (!scoped || (roleFree.value && !scoped.free)) continue
      }
    }
    if (text && !e.date.includes(text) && !e.description.toLowerCase().includes(text) && !row.people.toLowerCase().includes(text) && !e.people.some(p => searchNames.value.has(p.name))) continue
    // Iterate in untouched source order, even though the list is later grouped by date.
    entries.push(e)
    const key = e.date.slice(0, 7)
    let month = groups.get(key)
    if (!month) { month = { key, count: 0, charged: 0, received: 0, free: 0, days: new Map() }; groups.set(key, month) }
    month.count++
    if (receipt) month.received += absolute
    else if (!scoped) { month.charged += row.charged; month.free += row.free }
    else if (scoped.free) month.free += scoped.amount
    else if (scoped.name !== OWNER) month.charged += scoped.amount
    let day = month.days.get(e.date)
    if (!day) { day = []; month.days.set(e.date, day) }
    day.push(row)
  }
  const months = [...groups.values()].sort((a, b) => b.key.localeCompare(a.key)).map(({ days, ...month }) => {
    // Dates have no time component. Show later entries first without reordering the raw export.
    for (const records of days.values()) if (records.length > 1) records.reverse()
    return { ...month, days: [...days].sort(([a], [b]) => b.localeCompare(a)) }
  })
  return { entries, months }
})
const expanded = ref(new Set<string>())
watch([tab, keyword, contact, roleFree, () => range.value.start, () => range.value.end, minText, maxText], () => {
  const latest = report.value.months[0]
  expanded.value = new Set(latest ? [latest.key] : [])
}, { immediate: true })
function toggle(key: string) { if (expanded.value.has(key)) expanded.value.delete(key); else expanded.value.add(key) }
function expandAll(open: boolean) { expanded.value = new Set(open ? report.value.months.map(m => m.key) : []) }
function splitLabel(shares: Share[]) {
  const high = shares[0].amount, low = shares[shares.length - 1].amount
  return low === high ? `每人 ¥${money(low)}` : `每人 ¥${money(low)}～¥${money(high)}（余分按顺序）`
}

const selected = shallowRef<{ index: number; entry: Entry; revision: string; count: number } | null>(null)
const lastIndex = ref<number | null>(null), list = ref<HTMLElement>(), editor = ref<HTMLElement>()
let scrollY = 0, active = true
onScopeDispose(() => { active = false })
async function openRow(row: Row) {
  if (app.state.entries[row.index] !== row.entry) { notify('账目已刷新，请重新选择。', 'info'); return }
  scrollY = window.scrollY
  selected.value = { index: row.index, entry: row.entry, revision: app.state.revision, count: app.state.entries.length }
  lastIndex.value = row.index
  await nextTick()
  if (compactView()) window.scrollTo(0, 0)
  editor.value?.focus({ preventScroll: true })
}
async function closeEditor() {
  if (!selected.value) return
  if (app.state.entries.length < selected.value.count) lastIndex.value = null
  selected.value = null
  await nextTick()
  window.scrollTo(0, scrollY)
  const trigger = lastIndex.value === null ? undefined : list.value?.querySelector<HTMLButtonElement>(`[data-entry="${lastIndex.value}"]`)
  if (trigger) trigger.focus({ preventScroll: true }); else list.value?.focus({ preventScroll: true })
}
const exporting = ref(false)
async function exportMatches() {
  if (exporting.value || filterError.value || !report.value.entries.length) return
  const entries = report.value.entries, revision = app.state.revision
  exporting.value = true
  try {
    if (contact.value && !await ask('导出参与人完整记录', `将导出 ${contact.value} 的 ${entries.length} 条匹配账目。完整原始记录也包含同笔账目其他人的姓名，仅供账本本人使用。`, '导出 CSV')) return
    if (!active) return
    if (app.locked) return
    if (app.stale || app.state.revision !== revision) throw new Error('导出前账本已更新，请重新核对筛选结果。')
    saveText(`CCAA-账目-${app.state.today}.csv`, writeLedger(entries, app.owner.name))
    notify(`已导出 ${entries.length} 条完整账目。`, 'success')
  } catch (error) { if (active) notify(error, 'error') }
  finally { exporting.value = false }
}
</script>

<template>
  <div class="ledger-layout" :class="{ editing: selected }">
    <section ref="list" class="panel ledger-browser" tabindex="-1" aria-label="账目列表">
      <header class="between"><div><h2>账目</h2><p class="muted hint">{{ filtered ? '筛选结果' : '全部历史' }} · {{ report.entries.length }} 条</p></div>
        <div class="row"><button type="button" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">{{ filtersOpen ? '收起筛选' : '筛选条件' }}</button>
          <button type="button" :disabled="!report.entries.length || !!filterError || exporting || app.stale" @click="exportMatches">导出原始 CSV</button></div></header>
      <div class="tabs quick" role="group" aria-label="账目类型">
        <button v-for="item in tabs" :key="item.key" :class="{ active: tab === item.key }" :aria-pressed="tab === item.key" type="button" @click="tab = item.key">{{ item.text }}</button>
      </div>
      <div v-show="filtersOpen" class="filters stack">
        <DateRange :key="rangeKey" v-model="range" :today="app.state.today" />
        <label>记录关键词<input v-model="keyword" type="search" placeholder="项目、日期、姓名、别名或拼音首字母"></label>
        <ContactChoice v-model="contact" :contacts="app.participants" :groups="app.state.groups" label="参与人" empty="所有参与人" clearable />
        <label v-if="contact" class="check"><input v-model="roleFree" type="checkbox">仅看 {{ contact }} 以免费身份参与的支出</label>
        <div class="bounds"><label>最低金额（元）<input v-model="minText" type="text" inputmode="decimal" placeholder="不限" :aria-invalid="!!lower.error"></label>
          <label>最高金额（元）<input v-model="maxText" type="text" inputmode="decimal" placeholder="不限" :aria-invalid="!!upper.error"></label></div>
        <p class="muted hint">金额按整笔支出或实收金额筛选，而非个人份额。导出保留原始字段与全部参与人，适合重新导入，不是完整备份或电子表格报表。</p>
      </div>
      <div v-if="filtered" class="between filter-state"><span>已筛选{{ contact ? ` · ${contact}${roleFree ? '(free)' : ''}` : '' }}{{ keyword.trim() ? ` · 关键词：${keyword.trim()}` : '' }}{{ range.start || range.end ? ` · ${range.start || '不限'} 至 ${range.end || '不限'}` : '' }}{{ lower.amount !== null ? ` · ≥ ¥${money(lower.amount)}` : '' }}{{ upper.amount !== null ? ` · ≤ ¥${money(upper.amount)}` : '' }}</span>
        <button type="button" class="link" @click="resetFilters">清空筛选</button></div>
      <p v-if="contact" class="muted hint">小计只统计 {{ contact }} 的份额与收款；列表和导出保留整笔记录，包含其他参与人姓名。</p>
      <p v-if="filterError" class="danger" role="alert">{{ filterError }}</p>
      <div v-if="report.months.length" class="between month-tools"><span class="muted hint">按日期倒序 · 点选账目即可编辑</span>
        <div class="row"><button type="button" class="link" @click="expandAll(true)">全部展开</button><button type="button" class="link" @click="expandAll(false)">全部折叠</button></div></div>
      <div v-else-if="!filterError" class="empty"><strong>{{ filtered ? '没有符合条件的账目' : '还没有账目' }}</strong>
        <button v-if="filtered" type="button" class="link" @click="resetFilters">查看全部历史</button>
        <button v-else type="button" class="link" @click="app.go({ page: 'record' })">去记第一笔</button></div>
      <section v-for="month in report.months" :key="month.key" class="month">
        <h3><button type="button" class="month-header" :aria-expanded="expanded.has(month.key)" @click="toggle(month.key)">
          <span class="month-title fold-title">{{ month.key.slice(0, 4) }}年{{ Number(month.key.slice(5)) }}月 · {{ month.count }} 条</span>
          <span class="subtotals"><b>{{ filtered ? '筛选小计' : '月小计' }}</b><span>应收 ¥{{ money(month.charged) }}</span><span>已收 ¥{{ money(month.received) }}</span><span>免费 ¥{{ money(month.free) }}</span></span>
        </button></h3>
        <div v-if="expanded.has(month.key)">
          <div v-for="[day, records] in month.days" :key="day" class="day">
            <h4><time :datetime="day">{{ day }}</time></h4>
            <button v-for="row in records" :key="row.index" type="button" class="entry-row" :class="{ chosen: lastIndex === row.index }" :data-entry="row.index" :disabled="app.busy" @click="openRow(row)">
              <span class="entry-line"><strong class="description">{{ row.entry.description }}</strong><b class="amount" :class="{ incoming: row.entry.amount < 0 }">{{ row.entry.amount < 0 ? '收' : '支出' }} ¥{{ money(Math.abs(row.entry.amount)) }}</b></span>
              <span class="participants">{{ row.entry.amount < 0 ? '付款人：' : '参与：' }}{{ row.people }}</span>
              <small v-if="row.shares.length" class="muted">{{ splitLabel(row.shares) }}</small>
            </button>
          </div>
        </div>
      </section>
    </section>
    <aside v-if="selected" :key="`${selected.revision}:${selected.index}`" ref="editor" class="ledger-editor" tabindex="-1" aria-label="编辑选中账目">
      <button type="button" class="link back" :disabled="app.busy" @click="closeEditor">← 返回账目列表</button>
      <ExpenseEditor v-if="selected.entry.amount > 0" :index="selected.index" @saved="closeEditor" @cancel="closeEditor" />
      <Receipt v-else :index="selected.index" @saved="closeEditor" @cancel="closeEditor" />
    </aside>
  </div>
</template>

<style scoped>
.ledger-layout { display: grid; align-items: start; gap: 1rem; }
.ledger-browser, .ledger-editor { min-width: 0; }
h2, h3, h4, .hint { margin: 0; }
.hint, small { font-size: .875rem; line-height: 1.5; }
.quick { margin-block: 1rem .6rem; }
.filters { padding: .85rem; background: var(--bg); border: 1px solid var(--line); border-radius: .65rem; }
.filters label:not(.check) { display: grid; gap: .3rem; min-width: 0; }
.filters input:not([type=checkbox]) { min-width: 0; width: 100%; box-sizing: border-box; }
.check { display: flex; align-items: center; gap: .45rem; overflow-wrap: anywhere; }
.bounds { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6rem; }
.filter-state { color: var(--accent); font-size: .9rem; overflow-wrap: anywhere; }
.month-tools { margin-block: .5rem; }
.month { margin-top: .6rem; }
.month-header { display: grid; gap: .4rem; text-align: start; padding: .8rem; width: 100%; background: var(--soft); }
.month-title { font-size: 1.05rem; font-weight: 700; }
.subtotals { display: flex; flex-wrap: wrap; gap: .2rem .8rem; font-size: .82rem; font-variant-numeric: tabular-nums; }
.day h4 { padding: .65rem .4rem .3rem; font-size: .85rem; color: var(--muted); }
.entry-row { width: 100%; display: grid; gap: .25rem; text-align: start; background: transparent; color: var(--text); padding: .65rem .45rem; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; }
.entry-row.chosen { box-shadow: inset .2rem 0 var(--accent); background: var(--soft); padding-inline-start: .7rem; }
.entry-line { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem .7rem; }
.entry-line .amount { margin-inline-start: auto; }
.description { white-space: pre-wrap; }
.description, .participants { overflow-wrap: anywhere; }
.participants { font-size: .88rem; }
.incoming { color: var(--good); }
.empty { display: grid; justify-items: start; gap: .35rem; padding: 1.25rem .1rem; }
.back { margin-bottom: .45rem; }
@media (min-width: 800px) {
  .ledger-layout.editing { grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr); }
  .ledger-editor { position: sticky; top: .6rem; max-height: calc(100dvh - 1.2rem); overflow-y: auto; overscroll-behavior: contain; }
}
@media (min-width: 800px) and (max-width: 900px) {
  .ledger-editor { max-height: calc(100dvh - 90px - env(safe-area-inset-bottom)); }
}
@media (max-width: 799px) { .editing .ledger-browser { display: none; } }
</style>
