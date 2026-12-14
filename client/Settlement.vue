<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Balance, Contact, Target } from '../shared/types.ts'
import { money } from '../shared/domain.ts'
import { notify, useLedger } from './app.ts'
import { matches } from './utils.ts'
import { balanceStatus, compareNames, netLabel, useDetailNavigation } from './peopleView.ts'
import type { DateSpan } from './reporting.ts'
import FullSettlement from './FullSettlement.vue'
import PeriodReport from './PeriodReport.vue'
import PersonalStatement from './PersonalStatement.vue'
import Receipt from './Receipt.vue'

const props = defineProps<{ target: Target }>()
const app = useLedger()
const scopes = [['daily', '日常'], ['long', '长期']] as const
const filters = [['all', '全部'], ['settled', '已结清'], ['credit', '预存']] as const
type Scope = typeof scopes[number][0]
type Filter = typeof filters[number][0]
type View = 'list' | 'person' | 'receipt' | 'full'
interface Item { contact: Contact & { unlisted?: true }; balance: Balance }
interface Group { items: Item[]; due: number; credit: number; settled: number; received: number; free: number; counts: Record<'due' | Filter, number> }
function group(): Group { return { items: [], due: 0, credit: 0, settled: 0, received: 0, free: 0, counts: { due: 0, credit: 0, settled: 0, all: 0 } } }
const scope = ref<Scope>('daily'), filter = ref<Filter>('all'), query = ref(''), expanded = ref(false)
const search = computed(() => query.value.trim())
const showOthers = computed(() => expanded.value || Boolean(search.value))
const selected = ref(''), view = ref<View>('list'), returnTo = ref<'list' | 'person'>('list')
const panel = ref<HTMLElement | null>(null), reportPanel = ref<HTMLElement | null>(null), reportButton = ref<HTMLButtonElement | null>(null)
const nav = useDetailNavigation(panel), reportOpen = ref(false)
const personRange = ref<DateSpan>({ start: '', end: '' }), reportRange = ref<DateSpan>({ start: '', end: '' })
let reportScroll = 0, historyScroll = 0, historyPanelScroll = 0
const collecting = computed(() => view.value === 'receipt' || view.value === 'full')
const writesBlocked = computed(() => app.busy || app.stale || Boolean(app.state.warning))
const groups = computed(() => {
  const result = { daily: group(), long: group() }
  for (const c of app.participants) {
    const b = app.stats.get(c.name)!
    // Archived history stays collectible; an unused archived identity is not an ordinary payer suggestion.
    if (c.archived && !b.last && c.name !== props.target.name) continue
    const g = result[c.longTerm ? 'long' : 'daily'], kind = balanceStatus(b)
    g.items.push({ contact: c, balance: b }); g.counts.all++
    if (kind) g.counts[kind]++
    g.due += b.due; g.credit += b.credit; g.settled += b.settled; g.received += b.received; g.free += b.free
  }
  return result
})
const current = computed(() => groups.value[scope.value])
const rows = computed(() => {
  const due: Item[] = [], others: Item[] = [], term = search.value
  for (const item of current.value.items) {
    if (term && !matches(item.contact, term)) continue
    if (item.balance.due > 0) due.push(item)
    else if (term || (expanded.value && (filter.value === 'all' || filter.value === balanceStatus(item.balance)))) others.push(item)
  }
  due.sort((a, b) => b.balance.due - a.balance.due || compareNames(a.contact.name, b.contact.name))
  others.sort((a, b) => b.balance.credit - a.balance.credit || compareNames(a.contact.name, b.contact.name))
  return { due, others }
})
const otherCount = computed(() => search.value ? rows.value.others.length : current.value.counts.all - current.value.counts.due)
function setScope(value: Scope, openOthers = false) {
  scope.value = value; query.value = ''; expanded.value = openOthers; filter.value = 'all'
}
function switchScope(value: Scope) {
  if (scope.value === value || collecting.value) return
  setScope(value)
  if (view.value === 'person') view.value = 'list'
}
function person(name: string) {
  nav.enter(view.value === 'list'); selected.value = name; view.value = 'person'
}
function back() { view.value = 'list'; nav.back() }
function collect(name: string, mode: 'receipt' | 'full', source: 'person' | 'list') {
  if (writesBlocked.value || mode === 'full' && !(app.stats.get(name)?.due)) return
  if (source === 'person') {
    historyScroll = window.scrollY
    historyPanelScroll = panel.value?.scrollTop ?? 0
  }
  nav.enter(source === 'list'); selected.value = name; returnTo.value = source; view.value = mode
}
function finishCollection(saved: boolean) {
  if (returnTo.value === 'person') {
    const c = app.participants.find(c => c.name === selected.value)
    if (c) {
      const destination = c.longTerm ? 'long' : 'daily'
      if (saved && scope.value !== destination) setScope(destination)
      view.value = 'person'
      void nextTick(() => {
        if (panel.value) {
          panel.value.focus({ preventScroll: true })
          panel.value.scrollTop = historyPanelScroll
        }
        window.scrollTo(0, historyScroll)
      })
      return
    }
  }
  back()
}
function openReport() {
  reportScroll = window.scrollY; reportOpen.value = true
  void nextTick(() => { reportPanel.value?.focus({ preventScroll: true }); window.scrollTo(0, 0) })
}
function closeReport() {
  reportOpen.value = false
  void nextTick(() => { reportButton.value?.focus({ preventScroll: true }); window.scrollTo(0, reportScroll) })
}
watch(() => props.target.name, name => {
  if (!name) return
  const c = app.participants.find(c => c.name === name), b = app.stats.get(name)
  if (!c || !b) { notify('未找到这位参与人。', 'info'); return }
  setScope(c.longTerm ? 'long' : 'daily', !b.due)
  person(name)
}, { immediate: true })
</script>

<template>
  <div class="stack">
    <div class="between page-heading"><div><h1>结算</h1><p class="muted">按人收款。待收与预存分开，不跨人抵扣。</p></div>
      <button ref="reportButton" v-show="!reportOpen" type="button" :disabled="collecting" @click="openReport">期间报表 · 全员对账</button></div>
    <div v-if="reportOpen" ref="reportPanel" tabindex="-1" class="report-wrap"><PeriodReport v-model:range="reportRange" @close="closeReport" /></div>
    <div v-show="!reportOpen" class="settlement-panes" :class="{ 'detail-open': view !== 'list' }">
      <section class="panel stack directory">
        <div class="tabs" aria-label="结算分组"><button v-for="[key, label] in scopes" :key="key" type="button" :class="{ active: scope === key }" :aria-pressed="scope === key" :disabled="collecting" @click="switchScope(key)">{{ label }} · {{ groups[key].counts.all }}</button></div>
        <div class="scope-total"><small>{{ scope === 'daily' ? '日常' : '长期' }} · 当前全账本待收</small><strong>¥{{ money(current.due) }}</strong>
          <div>已结 ¥{{ money(current.settled) }} · 预存 ¥{{ money(current.credit) }}</div>
          <small>待收 {{ current.counts.due }} 人 · 累计已收 ¥{{ money(current.received) }} · 累计免费 ¥{{ money(current.free) }}</small></div>
        <label class="search">在本组搜索 <input v-model="query" type="search" placeholder="姓名、别名或拼音首字母" :disabled="collecting"></label>
        <p v-if="!rows.due.length && (!search || !otherCount)" class="muted" role="status">{{ search ? '本组没有匹配的参与人。' : '本组没有待收款项。' }}</p>
        <template v-for="(items, section) in rows" :key="section">
          <template v-if="section === 'others' && otherCount">
            <button type="button" class="group-heading" :aria-expanded="showOthers" :disabled="collecting || Boolean(search)" @click="expanded = !expanded">
              <strong class="fold-title">无待收款项</strong><span>{{ search ? '匹配 ' : '' }}{{ otherCount }} 人</span>
            </button>
            <div v-if="expanded && !search" class="tabs status-tabs" aria-label="无待收款项筛选">
              <button v-for="[key, label] in filters" :key="key" type="button" :class="{ active: filter === key }" :aria-pressed="filter === key" :disabled="collecting" @click="filter = key">{{ label }} {{ key === 'all' ? otherCount : current.counts[key] }}</button>
            </div>
            <p v-if="showOthers && !items.length" class="muted" role="status">本组没有符合此状态的参与人。</p>
          </template>
          <ul v-if="items.length" class="accounts" :aria-label="section === 'due' ? '待收' : '无待收款项'">
            <li v-for="{contact, balance} in items" :key="contact.name" :class="{ selected: selected === contact.name && view !== 'list' }">
              <button type="button" class="open-name" :disabled="collecting" :aria-label="`查看 ${contact.name} 的个人往来`" @click="person(contact.name)">
                <strong>{{ contact.name }}</strong><small v-if="contact.archived" class="muted">已归档</small><small v-else-if="contact.unlisted" class="muted">未加入通讯录</small>
              </button>
              <div class="current-balance" :data-balance="balanceStatus(balance)">{{ balance.last ? netLabel(balance.due - balance.credit) : '无往来 · ¥0.00' }}</div>
              <small class="muted">累计已结 ¥{{ money(balance.settled) }} · 免费 ¥{{ money(balance.free) }}</small>
              <div class="row actions"><button type="button" :disabled="collecting || writesBlocked" :aria-label="`记录 ${contact.name} 的收款`" @click="collect(contact.name, 'receipt', 'list')">收款</button>
                <button v-if="balance.due > 0" type="button" :disabled="collecting || writesBlocked" :aria-label="`结清 ${contact.name} 的当前待收`" @click="collect(contact.name, 'full', 'list')">结清</button></div>
            </li>
          </ul>
        </template>
      </section>
      <div ref="panel" tabindex="-1" class="detail">
        <PersonalStatement v-if="view === 'person' || (collecting && returnTo === 'person')" v-show="view === 'person'" :name="selected" v-model:range="personRange" @close="back" @receive="collect(selected, 'receipt', 'person')" @settle="collect(selected, 'full', 'person')" @moved="setScope($event ? 'long' : 'daily')" />
        <Receipt v-if="view === 'receipt'" :name="selected" @saved="finishCollection(true)" @cancel="finishCollection(false)" />
        <FullSettlement v-else-if="view === 'full'" :name="selected" @saved="finishCollection(true)" @cancel="finishCollection(false)" @adjust="view = 'receipt'" />
        <section v-else-if="view === 'list'" class="panel"><h2>个人往来</h2><p class="muted">选择姓名查看逐笔余额，或选择收款、结清。历史筛选不会更改当前应收金额。</p></section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settlement-panes { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: 16px; align-items: start; }
.directory, .detail, .report-wrap { min-width: 0; }
.detail:focus, .report-wrap:focus { outline: none; }
@media (min-width: 800px) {
  .detail { position: sticky; top: 1rem; max-height: calc(100dvh - 2rem); overflow: auto; }
}
@media (min-width: 800px) and (max-width: 900px) {
  .detail { max-height: calc(100dvh - 7rem - env(safe-area-inset-bottom)); }
}
.page-heading p, .directory p { margin: .25rem 0 0; }
.scope-total { display: grid; gap: .35rem; padding: .85rem; border-radius: .65rem; background: var(--soft); font-variant-numeric: tabular-nums; }
.scope-total strong { font-size: 1.7rem; }
.search { display: grid; gap: .35rem; }
.status-tabs { flex-wrap: wrap; }
.status-tabs button { padding-inline: .65rem; }
.accounts { margin: 0; padding: 0; list-style: none; }
.accounts li { display: grid; gap: .35rem .55rem; grid-template-columns: minmax(0, 1fr) auto; align-items: center; border-top: 1px solid var(--line); padding: .6rem .3rem; }
.accounts li.selected { background: var(--soft); }
.open-name { justify-self: start; min-width: 0; text-align: start; padding: .3rem; color: var(--text); border: 0; background: transparent; display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
.open-name strong { overflow-wrap: anywhere; }
.current-balance { font-variant-numeric: tabular-nums; text-align: end; }
.actions { justify-content: flex-end; gap: .3rem; }
.actions button { padding: .3rem .6rem; }
@media (max-width: 799px) {
  .settlement-panes { display: block; }
  .settlement-panes:not(.detail-open) .detail, .detail-open .directory { display: none; }
}
@media (max-width: 370px) {
  .accounts li { grid-template-columns: 1fr; }
  .current-balance, .actions { text-align: start; justify-content: start; }
}
</style>
