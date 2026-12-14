<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Change } from '../shared/types.ts'
import { ask, notify, useLedger } from './app.ts'
import OrderList from './OrderList.vue'

const emit = defineEmits<{ close: [] }>()
const app = useLedger()
const added = ref(''), editing = ref<string | null>(null), replacement = ref('')
const editingRevision = ref(''), pending = ref(false)
const busy = computed(() => pending.value || app.busy || app.stale || Boolean(app.state.warning))

async function run(action: () => Promise<void>) {
  if (busy.value) return
  pending.value = true
  try { await action() } catch (error) { notify(error) } finally { pending.value = false }
}
async function change(change: Extract<Change, { kind: 'groups' }>, revision: string) {
  if (app.state.revision !== revision) throw new Error('数据已变化，请按最新分组重新操作。')
  await app.change(change)
}
function add() {
  void run(async () => {
    const name = added.value.trim()
    if (!name) throw new Error('请输入分组名称。')
    if (app.state.groups.includes(name)) throw new Error('该分组名称已存在。')
    await change({ kind: 'groups', names: [...app.state.groups, name] }, app.state.revision)
    added.value = ''
    notify('已添加分组。', 'success')
  })
}
function startRename(name: string) {
  editing.value = replacement.value = name
  editingRevision.value = app.state.revision
}
function rename() {
  void run(async () => {
    const from = editing.value, to = replacement.value.trim()
    if (from === null) return
    if (!to) throw new Error('请输入分组名称。')
    if (from !== to) {
      if (app.state.groups.includes(to)) throw new Error('该分组名称已存在。')
      await change({ kind: 'groups', names: app.state.groups.map(g => g === from ? to : g), rename: { from, to } }, editingRevision.value)
      notify('已更新分组名称。', 'success')
    }
    editing.value = null
  })
}
function remove(name: string) {
  void run(async () => {
    const revision = app.state.revision
    const count = app.state.contacts.filter(c => c.group === name).length
    if (!await ask('移除分组', `移除「${name}」后，其中 ${count} 位联系人将移至未分组。不会删除联系人或账目。`, '移除分组')) return
    await change({ kind: 'groups', names: app.state.groups.filter(g => g !== name) }, revision)
    notify('已移除分组。', 'success')
  })
}
function order(names: string[]) {
  void run(async () => {
    await change({ kind: 'groups', names }, app.state.revision)
    notify('已保存分组顺序。', 'success')
  })
}
</script>

<template>
  <section class="panel stack">
    <div class="between"><h2>管理分组</h2><button type="button" @click="emit('close')">返回联系人</button></div>
    <form class="row" @submit.prevent="add">
      <label>新分组 <input v-model="added" placeholder="输入分组名称" :disabled="busy || editing !== null" required></label>
      <button class="primary" :disabled="busy || !added.trim() || editing !== null">添加分组</button>
    </form>
    <p class="muted">拖动手柄或用上下箭头排序。未分组固定在最后；分组顺序与置顶顺序独立。</p>
    <OrderList v-if="app.state.groups.length" :items="app.state.groups" label="分组显示顺序" :disabled="busy || editing !== null" @reorder="order">
      <template #default="{ item }">
        <form v-if="editing === item" class="row" @submit.prevent="rename">
          <input v-model="replacement" :aria-label="`分组 ${item} 的新名称`" :disabled="busy" required @keydown.esc="editing = null">
          <button :disabled="busy || !replacement.trim()">保存</button><button type="button" :disabled="busy" @click="editing = null">取消</button>
        </form>
        <div v-else class="between group-item">
          <strong>{{ item }}</strong>
          <span><button type="button" class="link" :disabled="busy || editing !== null" :aria-label="`重命名分组 ${item}`" @click="startRename(item)">重命名</button>
          <button type="button" class="link danger" :disabled="busy || editing !== null" :aria-label="`移除分组 ${item}`" @click="remove(item)">移除</button></span>
        </div>
      </template>
    </OrderList>
    <p v-else class="muted">尚未创建分组，联系人均显示在未分组中。</p>
  </section>
</template>

<style scoped>
p { margin: 0; }
input { min-width: 0; max-width: 100%; }
.group-item { overflow-wrap: anywhere; gap: .2rem; }
.group-item button { padding-inline: .4rem; }
</style>
