<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { money } from '../shared/domain.ts'
import { notify, useLedger } from './app.ts'
import { inputMoney, zeroBalance } from './entryView.ts'
import { netLabel } from './peopleView.ts'
import { useEntryWriter } from './useEntryWriter.ts'
import ContactChoice from './ContactChoice.vue'

const props = defineProps<{ name?: string; index?: number }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()
const app = useLedger()
const { original, bind, blocked, pending, problem, save, remove, refresh } = useEntryWriter('receipt', props.index)
const payer = ref(''), amountText = ref(''), date = ref(''), description = ref('')
watch([() => props.name, () => props.index], () => {
  bind(props.index)
  const row = original.value
  payer.value = props.name ?? row?.people[0].name ?? ''
  date.value = row?.date ?? app.state.today
  description.value = row?.description ?? '收款'
  const value = row ? -row.amount : app.stats.get(payer.value)?.due ?? 0
  amountText.value = value > 0 ? money(value) : ''
}, { immediate: true })

const candidates = computed(() => app.participants.filter(c => !c.archived || c.name === original.value?.people[0].name))
const contact = computed(() => app.participants.find(c => c.name === payer.value))
const current = computed(() => app.stats.get(payer.value) ?? zeroBalance)
const amount = computed(() => inputMoney(amountText.value))
// An edit replaces the old receipt; only undo it in the original payer's account.
const receivedWithoutOriginal = computed(() => current.value.received + (original.value?.people[0].name === payer.value ? original.value.amount : 0))
const fullAmount = computed(() => Math.max(0, current.value.charged - receivedWithoutOriginal.value))
const projected = computed(() => {
  if (!contact.value || amount.value.amount === null) return null
  const received = receivedWithoutOriginal.value + amount.value.amount
  return Number.isSafeInteger(received) ? current.value.charged - received : null
})
const overflow = computed(() => !!contact.value && amount.value.amount !== null && projected.value === null)
const prepay = computed(() => projected.value !== null && -projected.value > current.value.credit)
const oldPayer = computed(() => {
  const row = original.value
  if (!row || row.people[0].name === payer.value) return null
  const name = row.people[0].name, balance = app.stats.get(name) ?? zeroBalance
  return { name, before: balance.due - balance.credit, after: balance.charged - (balance.received + row.amount) }
})
const ready = computed(() => !blocked.value && !!date.value && !!description.value.trim() && projected.value !== null)
function choosePayer(name: string) {
  if (payer.value === name) return
  payer.value = name
  if (!original.value) amountText.value = fullAmount.value > 0 ? money(fullAmount.value) : ''
}
async function submit() {
  if (!ready.value || amount.value.amount === null) return
  if (await save({ date: date.value, description: description.value, amount: -amount.value.amount, people: [{ name: payer.value, free: false }] })) {
    notify(props.index === undefined ? '收款已记录。' : '收款修改已保存。', 'success')
    emit('saved')
  }
}
async function deleteSaved() {
  if (await remove()) { notify('原收款已删除。', 'success'); emit('saved') }
}
</script>

<template>
  <section class="panel receipt">
    <header><h2>{{ index === undefined ? '记收款' : '编辑收款' }}</h2>
      <p class="muted hint">{{ index === undefined ? '一笔收款只对应一位参与人，不关联某笔支出。' : '正在编辑原收款，不会新增记录或修改支出。' }}</p></header>
    <div v-if="problem" class="note" role="alert">{{ problem }} <button type="button" class="link" :disabled="pending || app.busy" @click="refresh">刷新账本</button></div>
    <form @submit.prevent="submit">
      <fieldset class="stack" :disabled="pending || app.busy">
        <div v-if="name !== undefined" class="payer"><span class="muted">付款人（固定）</span><strong>{{ name }}</strong></div>
        <ContactChoice v-else :model-value="payer" :contacts="candidates" :groups="app.state.groups" label="付款人" empty="请选择一位参与人" @update:model-value="choosePayer" />
        <div v-if="name === undefined && !candidates.length" class="muted hint">暂无可选参与人。<button type="button" class="link" @click="app.go({ page: 'contacts' })">前往联系人</button></div>
        <p v-if="payer && !contact" class="danger hint">所选参与人已不存在，请取消后重新选择。</p>
        <div v-if="contact" class="balance-line">
          <span class="muted">当前全账本余额 · 不受日期筛选影响</span>
          <strong class="amount">{{ netLabel(current.due - current.credit) }}</strong>
          <small>累计应收 ¥{{ money(current.charged) }} · 已收 ¥{{ money(current.received) }}</small>
        </div>
        <label>收款金额（元）<input v-model="amountText" type="text" inputmode="decimal" class="major-amount" placeholder="输入正数" required :aria-invalid="!!amount.error || overflow"></label>
        <small v-if="amount.error || overflow" class="danger">{{ amount.error || '累计收款超出可精确表示的范围。' }}</small>
        <div v-if="contact && fullAmount > 0" class="fill">
          <button type="button" class="link" @click="amountText = money(fullAmount)">填入结清金额 ¥{{ money(fullAmount) }}</button>
          <small v-if="original && original.people[0].name === payer" class="muted">替换原收款后恰好结清的金额。</small>
        </div>
        <label>收款日期<input v-model="date" type="date" min="0001-01-01" max="9999-12-31" required></label>
        <label>收款说明<textarea v-model="description" rows="2" required placeholder="例如：转账收款"></textarea></label>
        <div class="projection" aria-live="polite">
          <span>保存后 · {{ payer || '尚未选择付款人' }}</span>
          <strong class="amount">{{ projected === null ? '—' : netLabel(projected) }}</strong>
          <small v-if="prepay">本次收款将产生或增加预存，需要再次确认。</small>
          <small v-if="contact?.longTerm && projected !== null && projected <= 0">将清除长期账目标记，移回日常。</small>
          <small v-if="oldPayer">原付款人 {{ oldPayer.name }}：{{ netLabel(oldPayer.before) }} → {{ netLabel(oldPayer.after) }}</small>
        </div>
        <div class="row">
          <button type="submit" class="primary" :disabled="!ready">{{ pending ? '处理中…' : index !== undefined ? '保存修改' : amount.amount !== null ? `确认收款 ¥${money(amount.amount)}` : '确认收款' }}</button>
          <button v-if="index !== undefined" type="button" class="danger" :disabled="blocked" @click="deleteSaved">删除</button>
          <button type="button" @click="emit('cancel')">取消</button>
        </div>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.receipt { min-width: 0; overflow-wrap: anywhere; }
h2, .hint { margin: 0; }
.hint, small { font-size: .875rem; line-height: 1.5; }
fieldset { min-width: 0; margin: 1.1rem 0 0; padding: 0; border: 0; }
label, .payer, .balance-line, .projection, .fill { display: grid; gap: .35rem; min-width: 0; }
input, textarea { box-sizing: border-box; width: 100%; min-width: 0; }
.major-amount { font-size: 1.65rem; font-weight: 650; font-variant-numeric: tabular-nums; }
.balance-line, .projection, .note { padding: .8rem; border-radius: .6rem; }
.balance-line { border: 1px solid var(--line); }
.projection { background: var(--soft); }
.projection strong { font-size: 1.3rem; }
.fill button { justify-self: start; }
.note { margin-top: .8rem; background: var(--warm); }
</style>
