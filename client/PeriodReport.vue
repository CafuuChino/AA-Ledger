<script setup lang="ts">
import { computed } from 'vue'
import { money } from '../shared/domain.ts'
import { notify, useLedger } from './app.ts'
import { saveText } from './utils.ts'
import { invalidSpan, reconcile, reconciliationCsv, spanLabel, type DateSpan } from './reporting.ts'
import DateRange from './DateRange.vue'
import ReportCharts from './ReportCharts.vue'

const range = defineModel<DateSpan>('range', { required: true })
const emit = defineEmits<{ close: [] }>()
const app = useLedger()
const report = computed(() => invalidSpan(range.value) ? null : reconcile(app.state.entries, range.value))
function exportCsv() {
  if (!report.value) return
  try { saveText(`全员对账报表-${range.value.start || '不限'}_${range.value.end || '不限'}.csv`, reconciliationCsv(report.value, range.value, app.owner.name)) }
  catch (error) { notify(error) }
}
</script>

<template>
  <div class="stack">
    <section class="panel stack">
      <div class="between"><div><small class="muted">全员对账 · 日常与长期</small><h2>期间报表</h2></div><button type="button" @click="emit('close')">返回结算</button></div>
      <DateRange v-model="range" :today="app.state.today" />
      <div class="between"><small class="muted">按账本时区 {{ app.state.policy.timezone }} 确定相对日期。包含已归档联系人的往来。</small>
        <button type="button" class="primary" :disabled="!report" @click="exportCsv">导出对账报表 CSV</button></div>
    </section>
    <template v-if="report">
      <section class="panel stack">
        <div class="between"><h3>全员收支</h3><small class="muted">{{ spanLabel(range) }} · 人民币（元）</small></div>
        <dl class="metrics">
          <div class="featured"><dt>期末待收 · {{ report.debtors }} 人</dt><dd>{{ money(report.total.due) }}</dd></div>
          <div class="featured"><dt>期末预存</dt><dd>{{ money(report.total.credit) }}</dd></div>
          <div><dt>截至期末已结</dt><dd>{{ money(report.total.settled) }}</dd></div>
          <div><dt>本期已收（现金）</dt><dd>{{ money(report.total.received) }}</dd></div>
          <div><dt>本期总支出</dt><dd>{{ money(report.gross) }}</dd></div>
          <div><dt>本期应收（普通份额）</dt><dd>{{ money(report.total.charged) }}</dd></div>
          <div><dt>本期免费</dt><dd>{{ money(report.total.free) }}</dd></div>
          <div><dt>本期{{ app.owner.name }}自用</dt><dd>{{ money(report.owner) }}</dd></div>
          <div><dt>本期{{ app.owner.name }}承担（含免费）</dt><dd>{{ money(report.owner + report.total.free) }}</dd></div>
        </dl>
        <div class="identity"><p>期初净额 <b>{{ money(report.total.opening) }}</b> ＋ 本期应收 <b>{{ money(report.total.charged) }}</b> − 本期已收 <b>{{ money(report.total.received) }}</b> ＝ 期末净额 <b>{{ money(report.total.closing) }}</b></p>
          <p>期末待收 <b>{{ money(report.total.due) }}</b> − 期末预存 <b>{{ money(report.total.credit) }}</b> ＝ 期末净额 <b>{{ money(report.total.closing) }}</b></p></div>
      </section>
      <section class="panel stack">
        <h3>逐人对账</h3>
        <small class="muted">负净额表示预存。已结按每人截至期末的累计应收与已收取较小值，不等同于本期现金到账。</small>
        <div class="scroll" tabindex="0" aria-label="逐人对账金额，窄屏可横向滚动"><table>
          <thead><tr><th scope="col">参与人</th><th scope="col">期初净额</th><th scope="col">本期应收</th><th scope="col">本期已收</th><th scope="col">本期免费</th><th scope="col">截至期末已结</th><th scope="col">期末净额</th><th scope="col">期末待收</th><th scope="col">期末预存</th></tr></thead>
          <tbody><tr v-for="r in report.rows" :key="r.name"><th scope="row">{{ r.name }}</th><td>{{ money(r.opening) }}</td><td>{{ money(r.charged) }}</td><td>{{ money(r.received) }}</td><td>{{ money(r.free) }}</td><td>{{ money(r.settled) }}</td><td>{{ money(r.closing) }}</td><td>{{ money(r.due) }}</td><td>{{ money(r.credit) }}</td></tr></tbody>
          <tfoot><tr><th scope="row">合计</th><td>{{ money(report.total.opening) }}</td><td>{{ money(report.total.charged) }}</td><td>{{ money(report.total.received) }}</td><td>{{ money(report.total.free) }}</td><td>{{ money(report.total.settled) }}</td><td>{{ money(report.total.closing) }}</td><td>{{ money(report.total.due) }}</td><td>{{ money(report.total.credit) }}</td></tr></tfoot>
        </table></div>
        <small class="muted">截至期末有往来 {{ report.rows.length }} 人；无往来 {{ app.stats.size - report.rows.length }} 人，不产生金额行。导出文件为表格报表，不能用作账本导入。</small>
      </section>
      <ReportCharts :report="report" :owner-name="app.owner.name" />
    </template>
  </div>
</template>

<style scoped>
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr)); gap: .6rem; margin: 0; }
.metrics div { background: var(--bg); border-radius: .55rem; padding: .7rem; }
.metrics div.featured { background: var(--soft); }
dt { font-size: .82rem; color: var(--muted); overflow-wrap: anywhere; }
dd { margin: .2rem 0 0; font-weight: 700; font-size: 1.15rem; overflow-wrap: anywhere; }
dd, td, .identity b { font-variant-numeric: tabular-nums; }
.identity { border-inline-start: 3px solid var(--accent); padding-inline-start: .7rem; }
.identity p { margin: .2rem 0; }
table { width: 100%; white-space: nowrap; }
td, th { text-align: end; }
th:first-child { text-align: start; max-width: 16rem; white-space: normal; overflow-wrap: anywhere; }
tfoot { font-weight: 700; }
</style>
