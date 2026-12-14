<script setup lang="ts">
import { computed, ref } from 'vue'
import { money } from '../shared/domain.ts'
import { notify, useLedger } from './app.ts'

const props = defineProps<{ name: string }>()
const emit = defineEmits<{ saved: []; cancel: []; adjust: [] }>()
const app = useLedger()
const revision = ref(app.state.revision), due = ref(app.stats.get(props.name)?.due ?? 0)
const date = ref(app.state.today), description = ref('结清收款'), pending = ref(false)
const stale = computed(() => app.stale || revision.value !== app.state.revision || due.value !== (app.stats.get(props.name)?.due ?? 0))
const longTerm = computed(() => app.state.contacts.find(c => c.name === props.name)?.longTerm)
async function recheck() {
  if (pending.value || app.busy) return
  pending.value = true
  try {
    await app.refresh()
    revision.value = app.state.revision; due.value = app.stats.get(props.name)?.due ?? 0
    if (!due.value) { notify('当前没有待收，未记录任何收款。', 'info'); emit('cancel') }
    else notify('已载入最新待收，请核对后再确认。', 'info')
  } catch (error) { notify(error) } finally { pending.value = false }
}
async function confirm() {
  if (pending.value || app.busy) return
  pending.value = true
  try {
    if (stale.value || due.value <= 0) throw new Error('当前余额或版本已变化，请重新核对，不会重复记收。')
    if (!date.value || !description.value.trim()) throw new Error('请填写收款日期和说明。')
    await app.change({ kind: 'entry', entry: { date: date.value, description: description.value.trim(), amount: -due.value, people: [{ name: props.name, free: false }] } })
    notify(`已收到 ¥${money(due.value)}，本次待收已结清。`, 'success'); emit('saved')
  } catch (error) { notify(error) } finally { pending.value = false }
}
</script>

<template>
  <section class="panel stack">
    <div class="between"><h2>确认全额结清</h2><button type="button" :disabled="pending" @click="emit('cancel')">取消</button></div>
    <p>付款人：<strong>{{ name }}</strong></p>
    <div class="quote"><small>全账本当前待收（不受报表日期限制）</small><strong>¥{{ money(due) }}</strong><span>确认后：待收 ¥0.00，预存 ¥0.00</span></div>
    <p v-if="longTerm" class="notice">结清后将自动清除长期账目标记，此联系人返回日常。</p>
    <form class="stack" @submit.prevent="confirm">
      <label>收款日期 <input v-model="date" type="date" min="0001-01-01" max="9999-12-31" required :disabled="pending"></label>
      <label>收款说明 <input v-model="description" required :disabled="pending"></label>
      <small class="muted">仅追加一条收款，不更改原消费或将收款分配到某笔费用。</small>
      <p v-if="stale" class="notice" role="alert">数据已更新。请重新核对余额后再确认。</p>
      <div class="row"><button type="submit" class="primary" :disabled="pending || app.busy || stale || !due || !date || !description.trim() || Boolean(app.state.warning)">确认收款 ¥{{ money(due) }}</button>
        <button type="button" :disabled="pending || app.busy" @click="emit('adjust')">调整金额 / 部分收款</button>
        <button type="button" class="link" :disabled="pending || app.busy" @click="recheck">重新核对余额</button></div>
    </form>
  </section>
</template>

<style scoped>
.quote { display: grid; gap: .35rem; background: var(--soft); padding: 1rem; border-radius: .65rem; }
.quote strong { font-size: 1.85rem; font-variant-numeric: tabular-nums; }
label { display: grid; gap: .35rem; }
p { margin: 0; overflow-wrap: anywhere; }
.notice { padding: .65rem; background: var(--warm); border-radius: .5rem; }
</style>
