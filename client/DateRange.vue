<script setup lang="ts">
import { ref, watch } from 'vue'

interface Range { start: string; end: string }
const props = defineProps<{ today: string }>()
const range = defineModel<Range>({ required: true })
const presets = [
  ['all', '全部日期'], ['today', '今天'], ['week', '本周'], ['month', '本月'],
  ['lastMonth', '上月'], ['quarter', '本季度'], ['year', '今年'], ['custom', '自定义'],
] as const

type Preset = typeof presets[number][0]
const preset = ref<Preset>(range.value.start || range.value.end ? 'custom' : 'all')

// The server supplies the ledger's calendar day. UTC is only used for calendar arithmetic.
function bounds(key: Exclude<Preset, 'custom'>): Range {
  if (key === 'all') return { start: '', end: '' }
  if (key === 'today') return { start: props.today, end: props.today }
  const first = new Date(`${props.today}T00:00:00Z`)
  if (key === 'week') first.setUTCDate(first.getUTCDate() - (first.getUTCDay() + 6) % 7)
  else {
    first.setUTCDate(1)
    if (key === 'lastMonth') first.setUTCMonth(first.getUTCMonth() - 1)
    if (key === 'quarter') first.setUTCMonth(Math.floor(first.getUTCMonth() / 3) * 3)
    if (key === 'year') first.setUTCMonth(0)
  }
  const last = new Date(first)
  if (key === 'week') last.setUTCDate(first.getUTCDate() + 6)
  else last.setUTCMonth(first.getUTCMonth() + (key === 'year' ? 12 : key === 'quarter' ? 3 : 1), 0)
  return { start: first.toISOString().slice(0, 10), end: last.toISOString().slice(0, 10) }
}

function choose(key: Preset) {
  preset.value = key
  if (key !== 'custom') range.value = bounds(key)
}

watch(() => props.today, () => choose(preset.value))
watch(range, (value) => {
  if (preset.value === 'custom') return
  const expected = bounds(preset.value)
  if (expected.start !== value.start || expected.end !== value.end) {
    preset.value = value.start || value.end ? 'custom' : 'all'
  }
})

function setDate(field: keyof Range, event: Event) {
  range.value = { ...range.value, [field]: (event.target as HTMLInputElement).value }
}
</script>

<template>
  <div class="date-filter">
    <div class="row">
      <label>日期范围 <select :value="preset" @change="choose(($event.target as HTMLSelectElement).value as Preset)">
        <option v-for="[key, label] of presets" :key="key" :value="key">{{ label }}</option>
      </select></label>
      <template v-if="preset === 'custom'">
        <label>开始 <input type="date" min="0001-01-01" max="9999-12-31" :value="range.start" @input="setDate('start', $event)"></label>
        <label>结束 <input type="date" min="0001-01-01" max="9999-12-31" :value="range.end" @input="setDate('end', $event)"></label>
      </template>
      <small v-else-if="range.start" class="muted">{{ range.start }}<template v-if="range.end !== range.start"> 至 {{ range.end }}</template></small>
    </div>
    <small v-if="range.start && range.end && range.end < range.start" role="alert" class="danger">结束日期不能早于开始日期。</small>
    <small v-else-if="preset === 'custom'" class="muted">含起止当日；留空表示不限。</small>
  </div>
</template>

<style scoped>
.date-filter { display: grid; gap: .35rem; }
label { display: inline-flex; align-items: center; flex-wrap: wrap; gap: .4rem; }
input, select { max-width: 100%; }
</style>
