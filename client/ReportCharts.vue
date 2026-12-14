<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { money } from '../shared/domain.ts'
import { compareNames } from './peopleView.ts'
import type { Report } from './reporting.ts'
import type { mountChart, Plot } from './reportChartEngine.ts'

const props = defineProps<{ report: Report; ownerName: string }>()
const tabs = [['monthly', '月度趋势'], ['due', '待收排名'], ['free', '免费排名'], ['count', '参与排名'], ['cost', '本人成本构成']] as const
type Tab = typeof tabs[number][0]
const tab = ref<Tab>('monthly')
const title = computed(() => tabs.find(([key]) => key === tab.value)![1])
const plot = computed<Plot>(() => {
  const report = props.report, key = tab.value
  if (key === 'monthly') return { kind: 'monthly', unit: 'money', labels: report.months.map(m => m.month), series: [
    { name: '总支出', values: report.months.map(m => m.gross) }, { name: '已收', values: report.months.map(m => m.received) }, { name: '免费', values: report.months.map(m => m.free) },
  ] }
  if (key === 'cost') return { kind: 'cost', unit: 'money', labels: [`${props.ownerName}自用`, '免费承担'], series: [{ name: '本期成本', values: [report.owner, report.total.free] }] }
  const rows = report.rows.filter(r => r[key] > 0).sort((a, b) => b[key] - a[key] || compareNames(a.name, b.name))
  return { kind: 'rank', unit: key === 'count' ? 'count' : 'money', labels: rows.map(r => r.name),
    series: [{ name: key === 'due' ? '期末待收' : key === 'free' ? '本期免费' : '本期参与次数', values: rows.map(r => r[key]) }] }
})
const hasData = computed(() => plot.value.kind === 'cost' ? plot.value.series[0].values.some(v => v > 0) : plot.value.labels.length > 0)
const opened = ref(false), frame = ref<HTMLElement | null>(null), failed = ref(false)
let chart: ReturnType<typeof mountChart> | undefined
let engine: Promise<typeof import('./reportChartEngine.ts')> | undefined
let live = false, version = 0
let resize: ResizeObserver | undefined, theme: MutationObserver | undefined
async function draw() {
  const id = ++version, el = frame.value
  if (!live || !hasData.value || !el || !el.clientWidth) return
  try {
    if (!chart) {
      // Load only the registered ECharts series/components, and only for a nonempty report.
      const { mountChart } = await (engine ??= import('./reportChartEngine.ts'))
      if (!live || id !== version || !el.isConnected || !hasData.value) return
      chart = mountChart(el)
    }
    chart.draw(plot.value)
    failed.value = false
  } catch {
    engine = undefined
    if (live) { failed.value = true; opened.value = true }
  }
}
watch(plot, () => { failed.value = false; void draw() }, { flush: 'post' })
onMounted(() => {
  live = true
  resize = new ResizeObserver(() => {
    if (!frame.value?.clientWidth || !hasData.value) return
    if (chart) chart.resize(); else void draw()
  })
  if (frame.value) resize.observe(frame.value)
  theme = new MutationObserver(() => { void draw() })
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] })
  void draw()
})
onBeforeUnmount(() => {
  live = false; resize?.disconnect(); theme?.disconnect(); chart?.dispose()
})
</script>

<template>
  <section class="panel stack">
    <h3>趋势与排名</h3>
    <div class="tabs" aria-label="图表分类"><button v-for="[key, label] in tabs" :key="key" type="button" :class="{ active: key === tab }" :aria-pressed="key === tab" @click="tab = key">{{ label }}</button></div>
    <div class="between"><strong>{{ title }}</strong><small class="muted">{{ plot.unit === 'money' ? '单位：元' : '单位：次' }}</small></div>
    <small class="muted">{{ tab === 'monthly' ? '仅列有往来的月份，按时间从新到旧排列。' : tab === 'due' ? '按每人期末待收排名，不与他人预存相抵。' : tab === 'free' ? '按本期免费份额排名。' : tab === 'count' ? '按本期参与的消费笔数排名，含免费参与。' : '可收回的垫付款不计入本人成本。' }}<template v-if="plot.kind === 'rank' && plot.labels.length > 10"> 图中展示前 10 位，明细表保留完整排名。</template></small>
    <div ref="frame" v-show="hasData && !failed" class="chart" role="img" :aria-label="`${title}。下方可展开完整数据表。`"></div>
    <p v-if="!hasData" class="muted">所选期间没有可绘制的数据。</p>
    <p v-else-if="failed" class="muted" role="status">图表未能载入，可直接查阅下方完整数据表。</p>
    <details v-if="hasData" :open="opened" @toggle="opened = ($event.currentTarget as HTMLDetailsElement).open">
      <summary>{{ title }} · 完整数据表</summary>
      <div class="scroll" tabindex="0" :aria-label="`${title}数据表`"><table>
        <thead><tr><th scope="col">{{ plot.kind === 'monthly' ? '月份' : plot.kind === 'rank' ? '参与人' : '构成' }}</th><th v-for="s in plot.series" :key="s.name" scope="col">{{ s.name }}</th></tr></thead>
        <tbody><tr v-for="(label, i) in plot.labels" :key="label"><th scope="row">{{ label }}</th><td v-for="s in plot.series" :key="s.name">{{ plot.unit === 'money' ? money(s.values[i]) : s.values[i] }}</td></tr></tbody>
      </table></div>
    </details>
  </section>
</template>

<style scoped>
.chart { width: 100%; height: clamp(17rem, 40vw, 24rem); }
p { margin: 0; }
summary { cursor: pointer; color: var(--accent); padding: .45rem 0; }
table { width: 100%; }
th { text-align: start; overflow-wrap: anywhere; }
td { text-align: end; font-variant-numeric: tabular-nums; }
</style>
