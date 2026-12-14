import { init, use, type ComposeOption } from 'echarts/core'
import { BarChart, LineChart, PieChart, type BarSeriesOption, type LineSeriesOption, type PieSeriesOption } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent, type GridComponentOption, type LegendComponentOption, type TooltipComponentOption } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { money } from '../shared/domain.ts'

use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

type Option = ComposeOption<BarSeriesOption | LineSeriesOption | PieSeriesOption | GridComponentOption | TooltipComponentOption | LegendComponentOption>
export interface Plot {
  kind: 'monthly' | 'rank' | 'cost'; unit: 'money' | 'count'; labels: string[]
  series: { name: string; values: number[] }[]
}
const axisNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })

export function mountChart(el: HTMLElement) {
  const chart = init(el, undefined, { renderer: 'canvas' })
  function draw(plot: Plot) {
    const style = getComputedStyle(el), color = (key: string) => style.getPropertyValue(key).trim()
    const text = color('--text'), muted = color('--muted'), line = color('--line')
    const formatAxis = (value: number) => axisNumber.format(plot.unit === 'money' ? value / 100 : value)
    const valueFormat = (value: unknown) => typeof value === 'number' ? plot.unit === 'money' ? `¥${money(value)}` : `${value} 次` : '—'
    const common: Option = {
      animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      color: [color('--accent'), color('--good'), color('--warn')], textStyle: { color: text },
      tooltip: { trigger: plot.kind === 'monthly' ? 'axis' : 'item', renderMode: 'richText', confine: true, valueFormatter: valueFormat,
        backgroundColor: color('--surface'), borderColor: line, textStyle: { color: text } },
    }
    let option: Option
    if (plot.kind === 'cost') {
      option = { ...common, legend: { bottom: 0, textStyle: { color: muted }, formatter: '{name}' },
        series: [{ type: 'pie', radius: ['34%', '60%'], center: ['50%', '44%'], label: { formatter: '{b}\n{d}%', color: text },
          data: plot.labels.map((name, i) => ({ name, value: plot.series[0].values[i] })) }] }
    } else if (plot.kind === 'rank') {
      option = { ...common, grid: { top: 10, left: 12, right: 34, bottom: 14, containLabel: true },
        xAxis: { type: 'value', minInterval: 1, axisLabel: { color: muted, formatter: formatAxis }, splitLine: { lineStyle: { color: line } } },
        yAxis: { type: 'category', inverse: true, data: plot.labels.slice(0, 10), axisLine: { lineStyle: { color: line } }, axisLabel: { color: text, width: 105, overflow: 'truncate' } },
        series: [{ type: 'bar', name: plot.series[0].name, barMaxWidth: 28, data: plot.series[0].values.slice(0, 10) }] }
    } else {
      option = { ...common, legend: { top: 0, textStyle: { color: muted } }, grid: { top: 44, left: 12, right: 15, bottom: 10, containLabel: true },
        xAxis: { type: 'category', boundaryGap: false, data: plot.labels, axisLabel: { color: muted, hideOverlap: true }, axisLine: { lineStyle: { color: line } } },
        yAxis: { type: 'value', minInterval: 1, axisLabel: { color: muted, formatter: formatAxis }, splitLine: { lineStyle: { color: line } } },
        series: plot.series.map((s, i) => ({ type: 'line' as const, name: s.name, data: s.values, symbol: ['circle', 'rect', 'triangle'][i],
          lineStyle: { type: i === 0 ? 'solid' as const : i === 1 ? 'dashed' as const : 'dotted' as const } })) }
    }
    chart.setOption(option, { notMerge: true })
  }
  return { draw, resize: () => chart.resize(), dispose: () => chart.dispose() }
}
