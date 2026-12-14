<script setup lang="ts">
import { computed, ref } from 'vue'
import { emptyContact, money } from '../shared/domain.ts'
import { ask, notify, useLedger } from './app.ts'
import { saveText } from './utils.ts'
import { balanceStatus, netLabel } from './peopleView.ts'
import { invalidSpan, spanLabel, statement, statementCsv, type DateSpan } from './reporting.ts'
import DateRange from './DateRange.vue'

const props = defineProps<{ name: string }>()
const range = defineModel<DateSpan>('range', { required: true })
const emit = defineEmits<{ close: []; receive: []; settle: []; moved: [longTerm: boolean] }>()
const app = useLedger(), pending = ref(false)
const contact = computed(() => app.state.contacts.find(c => c.name === props.name))
const current = computed(() => app.stats.get(props.name))
const history = computed(() => invalidSpan(range.value) ? null : statement(app.state.entries, props.name, range.value))
const blocked = computed(() => pending.value || app.busy || app.stale || Boolean(app.state.warning))
async function addContact() {
  if (blocked.value || contact.value || !current.value) return
  pending.value = true
  try {
    await app.change({ kind: 'contact', contact: emptyContact(props.name) })
    notify('已加入联系人。', 'success')
  } catch (error) { notify(error) } finally { pending.value = false }
}
async function toggleLongTerm() {
  const c = contact.value, b = current.value, revision = app.state.revision
  if (!c || !b || blocked.value || (!c.longTerm && !b.due)) return
  pending.value = true
  try {
    const destination = c.longTerm ? '日常' : '长期'
    if (!await ask('调整结算分组', `将「${c.name}」移至${destination}。只改变联系人标记，不会变更任何金额或历史。`, `移至${destination}`)) return
    if (revision !== app.state.revision) throw new Error('账本已变化，请重新核对当前余额。')
    await app.change({ kind: 'contact', original: c.name, contact: { ...c, longTerm: !c.longTerm } })
    notify(`已移至${destination}。`, 'success'); emit('moved', !c.longTerm)
  } catch (error) { notify(error) } finally { pending.value = false }
}
function exportStatement() {
  if (!history.value) return
  try { saveText(`个人往来报表-${range.value.start || '不限'}_${range.value.end || '不限'}.csv`, statementCsv(props.name, history.value, range.value)) }
  catch (error) { notify(error) }
}
</script>

<template>
  <section class="panel stack">
    <div class="between"><div><small class="muted">个人往来</small><h2>{{ name }}</h2></div><button type="button" @click="emit('close')">返回列表</button></div>
    <template v-if="current">
      <div class="current stack">
        <div class="between"><strong>当前全账本余额</strong><span>{{ contact?.longTerm ? '长期' : '日常' }}{{ !contact ? ' · 未加入通讯录' : contact.archived ? ' · 已归档' : '' }}</span></div>
        <strong class="balance" :data-balance="balanceStatus(current)">{{ current.last ? netLabel(current.due - current.credit) : '无往来 · ¥0.00' }}</strong>
        <small>消费 ¥{{ money(current.charged + current.free) }} · 应收 ¥{{ money(current.charged) }} · 已收 ¥{{ money(current.received) }} · 已结 ¥{{ money(current.settled) }} · 免费 ¥{{ money(current.free) }}</small>
        <small>参与 {{ current.count }} 次 · 最近往来 {{ current.last || '无' }}</small>
        <div class="row"><button type="button" class="primary" :disabled="blocked" @click="emit('receive')">收款</button>
          <button v-if="current.due > 0" type="button" :disabled="blocked" @click="emit('settle')">结清</button>
          <button v-if="contact" type="button" :disabled="blocked || (!contact.longTerm && !current.due)" :aria-pressed="contact.longTerm" @click="toggleLongTerm">长期账目：{{ contact.longTerm ? '已标记' : '未标记' }}</button>
          <button v-else type="button" :disabled="blocked" @click="addContact">加入联系人</button></div>
      </div>
      <div class="between"><h3>按日期对账</h3><button type="button" class="link" @click="app.go({ page: 'ledger', name })">查看原始账目</button></div>
      <DateRange v-model="range" :today="app.state.today" />
      <small class="muted">日期筛选只影响下方报表。收款、结清与长期账目标记始终依据当前全账本。</small>
      <template v-if="history">
        <dl class="figures">
          <div><dt>期初净额</dt><dd>{{ money(history.figures.opening) }}</dd></div><div><dt>本期应收</dt><dd>{{ money(history.figures.charged) }}</dd></div>
          <div><dt>本期已收</dt><dd>{{ money(history.figures.received) }}</dd></div><div><dt>本期免费</dt><dd>{{ money(history.figures.free) }}</dd></div>
          <div><dt>截至期末已结</dt><dd>{{ money(history.figures.settled) }}</dd></div><div><dt>期末净额</dt><dd>{{ money(history.figures.closing) }}</dd></div>
        </dl>
        <div class="between"><strong>{{ spanLabel(range) }} · 期末待收 ¥{{ money(history.figures.due) }} · 预存 ¥{{ money(history.figures.credit) }}</strong><button type="button" @click="exportStatement">导出个人报表 CSV</button></div>
        <small class="muted">单位：元。净额为负表示预存。已收指实际到账，已结不是逐笔核销。</small>
        <ol v-if="history.rows.length" class="activity">
          <li v-for="r in history.rows" :key="r.index">
            <div class="between"><time :datetime="r.date">{{ r.date }}</time><span class="badge">{{ r.role === 'receipt' ? '收' : r.role === 'free' ? `${name}(free)` : 'AA' }}</span></div>
            <strong class="description">{{ r.description }}</strong>
            <div class="line-amounts"><span>应收 {{ money(r.charged) }}</span><span>已收 {{ money(r.received) }}</span><span>免费 {{ money(r.free) }}</span></div>
            <div class="after">本笔后：<strong>{{ netLabel(r.balance) }}</strong></div>
          </li>
        </ol>
        <p v-else class="muted">期间内没有往来；期初金额仍计入期末余额。</p>
      </template>
    </template>
    <p v-else class="muted">这位参与人的资料已变化，请返回列表重新选择。</p>
  </section>
</template>

<style scoped>
h2, .description, .badge { overflow-wrap: anywhere; }
.current { background: var(--soft); padding: .9rem; border-radius: .7rem; gap: .55rem; }
.balance { font-size: clamp(1.25rem, 3vw, 1.7rem); font-variant-numeric: tabular-nums; }
.figures { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr)); gap: .5rem; }
.figures div { background: var(--bg); border-radius: .45rem; padding: .5rem; }
dt, time, .line-amounts { color: var(--muted); font-size: .83rem; }
dd { margin: .2rem 0 0; font-variant-numeric: tabular-nums; font-weight: 650; overflow-wrap: anywhere; }
.activity { padding: 0; margin: 0; list-style: none; }
.activity li { border-top: 1px solid var(--line); display: grid; gap: .35rem; padding: .65rem 0; }
.badge { color: var(--accent); background: var(--soft); border-radius: 1rem; padding: .1rem .55rem; font-size: .8rem; }
.line-amounts { display: flex; flex-wrap: wrap; gap: .25rem .9rem; font-variant-numeric: tabular-nums; }
.after { font-size: .88rem; }
</style>
