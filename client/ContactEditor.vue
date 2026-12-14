<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { Contact } from '../shared/types.ts'
import { money } from '../shared/domain.ts'
import { ask, notify, useLedger } from './app.ts'
import { balanceStatus, netLabel } from './peopleView.ts'

const props = defineProps<{ name: string | null }>()
const emit = defineEmits<{ close: []; open: [name: string]; saved: [name: string]; removed: [] }>()
const app = useLedger()
const original = shallowRef<Contact | null>(null)
const revision = ref(''), name = ref(''), group = ref(''), alias = ref('')
const aliases = ref<string[]>([]), pinned = ref(false), longTerm = ref(false), pending = ref(false)
const busy = computed(() => pending.value || app.busy)
const stale = computed(() => app.stale || revision.value !== app.state.revision)
const blocked = computed(() => busy.value || stale.value || Boolean(app.state.warning))
const balance = computed(() => props.name ? app.stats.get(props.name) : undefined)
const aliasMatches = computed(() => {
  const proposed = name.value.trim()
  if (!proposed || proposed === props.name) return []
  return app.state.contacts.filter(c => c.name !== props.name && c.aliases.includes(proposed))
})
const historyCount = computed(() => props.name === null ? 0 : app.state.entries.reduce((n, e) => n + Number(e.people.some(p => p.name === props.name)), 0))
const dirty = computed(() => {
  const c = original.value
  return name.value !== (c?.name ?? '') || group.value !== (c?.group ?? '') || pinned.value !== (c?.pin != null) ||
    longTerm.value !== (c?.longTerm ?? false) || Boolean(alias.value.trim()) || aliases.value.length !== (c?.aliases.length ?? 0) ||
    aliases.value.some((a, i) => a !== c?.aliases[i])
})

function load() {
  const c = props.name === null ? undefined : app.state.contacts.find(c => c.name === props.name)
  if (props.name !== null && !c) {
    notify('这位联系人已更名或删除，请重新选择。', 'info'); emit('close'); return
  }
  original.value = c ?? null
  revision.value = app.state.revision
  name.value = c?.name ?? ''; group.value = c?.group ?? ''; aliases.value = c?.aliases.slice() ?? []
  pinned.value = c?.pin != null; longTerm.value = c?.longTerm ?? false; alias.value = ''
}
watch(() => props.name, load, { immediate: true })
watch(() => app.state.revision, () => { if (!dirty.value && !pending.value) load() })

async function run(action: () => Promise<void>) {
  if (busy.value) return
  pending.value = true
  try { await action() } catch (error) { notify(error) } finally { pending.value = false }
}
function requireRevision() {
  if (stale.value) throw new Error('联系人或账目已变化，请重新载入后核对。')
}
function reload() {
  void run(async () => {
    if (dirty.value && !await ask('重新载入联系人', '未保存的修改将被丢弃。要载入最新资料吗？', '重新载入')) return
    await app.refresh(); load()
  })
}
function addAlias(): boolean {
  const value = alias.value.trim()
  if (!value) return true
  if (aliases.value.includes(value)) { notify('这个搜索别名已在列表中。', 'error'); return false }
  aliases.value.push(value); alias.value = ''; return true
}
function pinRank(): number | null {
  if (!pinned.value) return null
  if (original.value?.pin != null) return original.value.pin
  let max = 0
  for (const c of app.state.contacts) max = Math.max(max, c.pin ?? 0)
  if (max < Number.MAX_SAFE_INTEGER) return max + 1
  const used = new Set(app.state.contacts.map(c => c.pin))
  let rank = 1
  while (used.has(rank)) rank++
  return rank
}
function save() {
  void run(async () => {
    requireRevision()
    const value = name.value.trim(), old = original.value
    if (!value) throw new Error('请输入联系人姓名。')
    if (old?.name !== value && app.state.contacts.some(c => c.name === value)) {
      if (await ask('联系人已存在', `「${value}」是现有的正式姓名。不会合并联系人；要放弃本次编辑并打开其资料吗？`, '打开现有联系人')) emit('open', value)
      return
    }
    if (aliasMatches.value.length && !await ask('姓名与搜索别名相同', `「${value}」也是 ${aliasMatches.value.map(c => c.name).join('、')} 的搜索别名。确定这是不同的人，并使用这个正式姓名吗？`, '确认为不同的人')) return
    if (!addAlias()) return
    if (old && value !== old.name && !await ask('确认更改正式姓名', `「${old.name}」将更名为「${value}」。涉及 ${historyCount.value} 条账目，包括收款和免费参与。系统将先备份，并同步更改历史引用；金额与分摊顺序不变。`, '备份并更名')) return
    requireRevision()
    const contact: Contact = { name: value, group: group.value, aliases: [...aliases.value], pin: pinRank(), longTerm: longTerm.value, archived: old?.archived ?? false }
    await app.change({ kind: 'contact', ...(old ? { original: old.name } : {}), contact })
    if (props.name === value) load()
    notify('已保存联系人。', 'success'); emit('saved', value)
  })
}
function archive() {
  void run(async () => {
    const c = original.value
    if (!c) return
    requireRevision()
    const action = c.archived ? '恢复' : '归档'
    const consequence = c.archived ? '将重新出现在普通参与人选择中。' : '将从普通参与人选择中隐藏，历史、余额和结算均保留。'
    if (!await ask(`${action}联系人`, `「${c.name}」${consequence}${dirty.value ? '\n未保存的其他修改不会提交。' : ''}`, `${action}联系人`)) return
    requireRevision()
    await app.change({ kind: 'contact', original: c.name, contact: { ...c, archived: !c.archived } })
    load(); notify(`已${action}联系人。`, 'success'); emit('saved', c.name)
  })
}
function remove() {
  void run(async () => {
    const c = original.value
    if (!c || historyCount.value) return
    requireRevision()
    if (!await ask('删除联系人', `「${c.name}」没有任何历史账目。确认删除其资料和别名？`, '确认删除')) return
    requireRevision()
    await app.change({ kind: 'removeContact', name: c.name })
    notify('已删除没有历史账目的联系人。', 'success'); emit('removed')
  })
}
</script>

<template>
  <section class="panel stack">
    <div class="between"><h2>{{ original ? '编辑联系人' : '新建联系人' }}</h2><button type="button" :disabled="busy" @click="emit('close')">返回列表</button></div>
    <div v-if="stale" role="alert" class="notice">资料或账目已更新，请重新载入后核对。当前草稿未提交。</div>
    <form class="stack" @submit.prevent="save">
      <label>正式姓名 <input v-model="name" required autocomplete="off" :disabled="busy" placeholder="账目中使用的唯一姓名"></label>
      <div v-if="aliasMatches.length" class="notice"><small>该姓名也是以下联系人的别名。若为同一人，请选择已有资料：</small>
        <div class="row"><button v-for="c in aliasMatches" :key="c.name" type="button" :disabled="busy" @click="emit('open', c.name)">{{ c.name }}</button></div>
      </div>
      <label>所属分组 <select v-model="group" :disabled="busy"><option value="">未分组</option><option v-for="g in app.state.groups" :key="g" :value="g">{{ g }}</option></select></label>
      <div class="aliases stack">
        <label>搜索别名 <input v-model="alias" :disabled="busy" placeholder="输入后按回车或添加" @keydown.enter.prevent="addAlias"></label>
        <div class="row"><button type="button" :disabled="busy || !alias.trim()" @click="addAlias">添加别名</button>
          <button v-for="(a, i) in aliases" :key="a" type="button" class="alias-chip" :disabled="busy" :aria-label="`移除别名 ${a}`" @click="aliases.splice(i, 1)">{{ a }} ×</button>
        </div>
      </div>
      <label class="check"><input v-model="pinned" :disabled="busy" type="checkbox"> 置顶联系人</label>
      <div><label class="check"><input v-model="longTerm" :disabled="busy || !(balance && balance.due > 0)" type="checkbox"> 长期账目</label>
        <small class="muted">仅有当前待收时可标记。结清后自动返回日常。</small></div>
      <div class="row"><button class="primary" :disabled="blocked || !name.trim() || !dirty">保存联系人</button>
        <button type="button" :disabled="busy" @click="reload">重新载入</button></div>
    </form>
    <template v-if="original && balance">
      <div class="summary stack"><strong class="amount" :data-balance="balanceStatus(balance)">{{ balance.last ? netLabel(balance.due - balance.credit) : '无往来记录' }}</strong>
        <span>已结 ¥{{ money(balance.settled) }} · 免费 ¥{{ money(balance.free) }}</span>
        <div class="row"><button type="button" @click="app.go({ page: 'ledger', name: original.name })">查看账目</button>
          <button type="button" @click="app.go({ page: 'settle', name: original.name })">前往{{ original.longTerm ? '长期' : '日常' }}结算</button></div>
      </div>
      <div class="between"><span class="muted">{{ original.archived ? '已归档' : '使用中' }} · 涉及 {{ historyCount }} 条账目</span>
        <span class="row"><button type="button" :class="{ danger: !original.archived }" :disabled="blocked" @click="archive">{{ original.archived ? '恢复联系人' : '归档联系人' }}</button>
          <button v-if="!historyCount" type="button" class="danger" :disabled="blocked" @click="remove">删除联系人</button></span></div>
    </template>
  </section>
</template>

<style scoped>
form > label, .aliases label { display: grid; gap: .35rem; }
.check { display: flex; align-items: center; gap: .45rem; }
form > label.check { display: flex; }
.check input { width: auto; }
.aliases, .summary { gap: .55rem; }
.alias-chip { border-radius: 2rem; background: var(--soft); overflow-wrap: anywhere; }
.summary { padding-block: .85rem; border-block: 1px solid var(--line); }
.notice { padding: .7rem; border-radius: .5rem; background: var(--warm); }
input:not([type=checkbox]), select { min-width: 0; width: 100%; }
</style>
