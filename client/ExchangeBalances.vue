<script setup lang="ts">
import { computed, ref } from 'vue'
import { balances, money } from '../shared/domain.ts'
import type { Balance, Ledger } from '../shared/types.ts'
import { useLedger } from './app.ts'
import ExchangePager from './ExchangePager.vue'

const props = defineProps<{ proposed: Ledger }>()
const app = useLedger()
const page = ref(1)
const size = 30
const comparison = computed(() => {
  const old = app.stats, next = balances(props.proposed)
  const listed = new Map(app.state.contacts.map(c => [c.name, c.longTerm]))
  const nextListed = new Map(props.proposed.contacts.map(c => [c.name, c.longTerm]))
  const changed: { name: string; before?: Balance; after?: Balance; notes: string }[] = []
  let oldDue = 0, oldCredit = 0, nextDue = 0, nextCredit = 0
  for (const name of new Set([...old.keys(), ...next.keys()])) {
    const before = old.get(name), after = next.get(name)
    oldDue += before?.due ?? 0; oldCredit += before?.credit ?? 0
    nextDue += after?.due ?? 0; nextCredit += after?.credit ?? 0
    const notes: string[] = []
    if (listed.has(name) !== nextListed.has(name)) notes.push(nextListed.has(name) ? '新增联系人' : '移除联系人')
    else if (!before) notes.push('新增参与人，不加入联系人')
    else if (!after) notes.push('移除参与人')
    if (!!listed.get(name) !== !!nextListed.get(name)) notes.push(nextListed.get(name) ? '加入长期账目' : '清除长期账目标记')
    if (notes.length || before?.charged !== after?.charged || before?.received !== after?.received || before?.free !== after?.free) {
      changed.push({ name, before, after, notes: notes.join('；') })
    }
  }
  return { changed, oldDue, oldCredit, nextDue, nextCredit }
})
const visible = computed(() => comparison.value.changed.slice((page.value - 1) * size, page.value * size))
function net(b?: Balance) { return b?.credit ? `预存 ${money(b.credit)}` : `待收 ${money(b?.due ?? 0)}` }
function change(before: number | undefined, after: number | undefined) {
  const delta = (after ?? 0) - (before ?? 0)
  return delta === 0 ? '—' : `${delta > 0 ? '+' : ''}${money(delta)}`
}
</script>

<template>
  <section class="stack balances">
    <h3>余额变化</h3>
    <div class="row">
      <span>待收：{{ money(comparison.oldDue) }} → <strong>{{ money(comparison.nextDue) }}</strong></span>
      <span>预存：{{ money(comparison.oldCredit) }} → <strong>{{ money(comparison.nextCredit) }}</strong></span>
    </div>
    <div v-if="visible.length" class="scroll">
      <table>
        <caption>按人比较（元）；应摊、已收、免费列显示增减额</caption>
        <thead><tr><th>参与人</th><th>当前</th><th>预计</th><th>应摊</th><th>已收</th><th>免费</th><th>标记</th></tr></thead>
        <tbody><tr v-for="r in visible" :key="r.name">
          <th scope="row">{{ r.name }}</th><td>{{ net(r.before) }}</td><td>{{ net(r.after) }}</td>
          <td>{{ change(r.before?.charged, r.after?.charged) }}</td><td>{{ change(r.before?.received, r.after?.received) }}</td><td>{{ change(r.before?.free, r.after?.free) }}</td><td>{{ r.notes || '—' }}</td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="muted">参与人余额及长期账目标记均无变化。</p>
    <ExchangePager v-model="page" :count="comparison.changed.length" :size="size" label="参与人余额变化分页" />
  </section>
</template>

<style scoped>
.balances { min-width: 0; }
caption { text-align: left; color: var(--muted); padding-bottom: .5rem; }
td, th { white-space: nowrap; }
</style>
