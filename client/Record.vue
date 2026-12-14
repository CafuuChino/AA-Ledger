<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import type { Target } from '../shared/types.ts'
import { useLedger } from './app.ts'
import ExpenseEditor from './ExpenseEditor.vue'
import Receipt from './Receipt.vue'

const props = defineProps<{ target: Target }>()
const app = useLedger()
const receipt = ref(!!props.target.receipt), openedExpense = ref(!receipt.value), draft = ref(0)
const copy = shallowRef(props.target.copy && props.target.copy.amount > 0 ? props.target.copy : undefined)
function showExpense() {
  openedExpense.value = true; receipt.value = false
  window.scrollTo(0, 0)
}
function fresh() { copy.value = undefined; draft.value++; showExpense() }
function ledger() { app.go({ page: 'ledger' }) }
function cancelExpense() { if (copy.value) ledger(); else fresh() }
</script>

<template>
  <div class="record-page">
    <ExpenseEditor v-if="openedExpense" v-show="!receipt" :key="draft" :copy="copy" @saved="ledger" @another="fresh" @cancel="cancelExpense">
      <template #action><button type="button" :disabled="app.busy" @click="receipt = true">记收款</button></template>
    </ExpenseEditor>
    <Receipt v-if="receipt" class="standalone" :name="target.receipt ? target.name : undefined" @cancel="showExpense" @saved="ledger" />
  </div>
</template>

<style scoped>
.record-page { min-width: 0; }
.standalone { max-width: 36rem; margin-inline: auto; }
</style>
