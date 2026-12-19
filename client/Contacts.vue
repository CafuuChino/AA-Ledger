<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Contact, Target } from '../shared/types.ts'
import { notify, useLedger } from './app.ts'
import { matches } from './utils.ts'
import { byDirectory, compactView, directoryGroups, useDetailNavigation, useGroupFolds } from './peopleView.ts'
import { useListDrag } from './useListDrag.ts'
import ContactEditor from './ContactEditor.vue'
import DirectoryRow from './DirectoryRow.vue'
import GroupFoldButton from './GroupFoldButton.vue'
import ManageGroups from './ManageGroups.vue'
import OrderList from './OrderList.vue'

const props = defineProps<{ target: Target }>()
const app = useLedger()
const tabs = [['all', '全部'], ['pins', '置顶'], ['long', '长期'], ['archived', '已归档']] as const
type Tab = typeof tabs[number][0]
const tab = ref<Tab>('all'), query = ref(''), selected = ref<string | null>(null)
const view = ref<'list' | 'edit' | 'groups'>('list'), panel = ref<HTMLElement | null>(null)
const nav = useDetailNavigation(panel)
const { collapsed, toggleGroup } = useGroupFolds()
const pending = ref(false)
const blocked = computed(() => pending.value || app.busy || app.stale || Boolean(app.state.warning))
const contacts = computed(() => new Map(app.state.contacts.map(c => [c.name, c])))
const pins = computed(() => app.state.contacts.filter(c => c.pin !== null).sort((a, b) => a.pin! - b.pin!).map(c => c.name))
const visible = computed(() => app.state.contacts.filter(c => {
  if (c.archived !== (tab.value === 'archived')) return false
  if (tab.value === 'pins' && c.pin === null || tab.value === 'long' && !c.longTerm) return false
  return matches(c, query.value.trim())
}).sort(byDirectory))
const visibleNames = computed(() => visible.value.map(c => c.name))
const sections = computed(() => {
  // Keep every destination reachable when the user searches for a single contact.
  return query.value.trim() && !visible.value.length ? [] : directoryGroups(app.state.groups, visible.value)
})
const foldableGroups = computed(() => sections.value.map(([group]) => group))
const { host, from, over, begin, stop } = useListDrag(moveContact)
const destination = computed(() => {
  if (from.value === null || over.value < 0) return
  const group = sections.value[over.value]?.[0]
  return group !== contacts.value.get(from.value)?.group ? group : undefined
})
watch([sections, blocked, () => app.locked], stop)
function startMove(event: PointerEvent, name: string) {
  if (blocked.value || !app.state.groups.length) return
  const button = (event.target as Element).closest('button')
  if (button?.classList.contains('drag-grip') || (event.pointerType === 'mouse' && button?.classList.contains('person'))) begin(event, name)
}
async function moveContact(name: string, index: number) {
  const c = contacts.value.get(name), group = sections.value[index]?.[0]
  if (blocked.value || !c || group === undefined || c.group === group) return
  pending.value = true
  try {
    await app.change({ kind: 'contact', original: name, contact: { ...c, group } })
    collapsed.value.delete(group)
    notify(`已将「${name}」移至「${group || '未分组'}」。`, 'success')
  } catch (error) { notify(error) } finally { pending.value = false }
}
function openEditor(name: string | null) {
  nav.enter(view.value === 'list'); selected.value = name; view.value = 'edit'
}
function openGroups() {
  nav.enter(view.value === 'list'); view.value = 'groups'
}
function back() {
  view.value = 'list'; nav.back()
}
function reveal(name: string) {
  const c = contacts.value.get(name)
  if (!c) { notify('未找到这位联系人。', 'info'); return }
  tab.value = c.archived ? 'archived' : 'all'; query.value = ''; collapsed.value.delete(c.group)
  openEditor(c.name)
}
watch(() => props.target.name, name => { if (name) reveal(name) }, { immediate: true })
function saved(name: string) {
  const c = contacts.value.get(name)
  if (!c) return
  selected.value = name
  if (c.archived) tab.value = 'archived'
  else if (tab.value === 'archived') tab.value = 'all'
  if (compactView()) back()
}
async function setPins(names: string[]) {
  if (blocked.value) return
  pending.value = true
  try { await app.change({ kind: 'pins', names }); notify('已更新置顶顺序。', 'success') }
  catch (error) { notify(error) } finally { pending.value = false }
}
function togglePin(c: Contact) {
  void setPins(c.pin === null ? [...pins.value, c.name] : pins.value.filter(n => n !== c.name))
}
function reorder(orderedVisible: string[]) {
  const slots = new Set(orderedVisible)
  let i = 0
  void setPins(pins.value.map(name => slots.has(name) ? orderedVisible[i++] : name))
}
</script>

<template>
  <div class="stack">
    <div class="between page-heading"><div><h1>联系人</h1><p class="muted">管理正式姓名、分组和跨分组的置顶顺序。</p></div></div>
    <div class="directory-panes" :class="{ 'detail-open': view !== 'list' }">
      <section class="panel stack directory">
        <div class="between"><h2>通讯录</h2><div class="row"><button type="button" @click="openGroups">管理分组</button><button type="button" class="primary" @click="openEditor(null)">新建联系人</button></div></div>
        <div class="tabs" aria-label="联系人分类"><button v-for="[key, text] in tabs" :key="key" type="button" :class="{ active: key === tab }" :aria-pressed="key === tab" @click="tab = key">{{ text }}</button></div>
        <label class="search"><span>查找联系人</span><input v-model="query" type="search" placeholder="姓名、别名或拼音首字母"></label>
        <template v-if="tab === 'all'">
          <div v-if="app.state.groups.length || visible.length" class="fold-actions">
            <small v-if="app.state.groups.length && visible.length" class="muted">拖动姓名旁的手柄到目标分组，即可调整分组。</small>
            <GroupFoldButton v-if="!query.trim()" v-model="collapsed" :groups="foldableGroups" />
          </div>
          <div v-if="sections.length" ref="host" class="stack">
            <div v-for="([group, people], index) in sections" :key="group" class="section" :data-drop-index="index" :class="{ 'drop-target': destination === group }">
              <button type="button" class="group-heading" :aria-expanded="Boolean(query.trim()) || !collapsed.has(group)" :disabled="Boolean(query.trim())" @click="toggleGroup(group)">
                <strong class="fold-title">{{ group || '未分组' }}</strong>
                <span v-if="destination === group">松开移入</span>
                <span v-else>{{ query.trim() ? '匹配 ' : '' }}{{ people.length }} 人</span>
              </button>
              <template v-if="query.trim() || !collapsed.has(group)">
                <div v-for="c in people" :key="c.name" class="member" :class="{ moving: from === c.name }" @pointerdown="startMove($event, c.name)">
                  <button v-if="app.state.groups.length" type="button" class="drag-grip" :disabled="blocked" :aria-label="`调整 ${c.name} 的分组`"
                    title="拖动到其他分组，或点击编辑" @click="openEditor(c.name)">⠿</button>
                  <DirectoryRow :contact="c" :selected="selected === c.name" :disabled="blocked" @open="openEditor(c.name)" @pin="togglePin(c)" />
                </div>
                <small v-if="!people.length && !query.trim()" class="muted empty-group">该组暂无联系人</small>
              </template>
            </div>
          </div>
        </template>
        <template v-else-if="tab === 'pins' && visible.length">
          <small class="muted">拖动手柄或使用上下箭头，保存后将用于记账选择器。搜索隐藏的置顶位置保持不变。</small>
          <OrderList :items="visibleNames" :disabled="blocked" label="全局置顶顺序" @reorder="reorder">
            <template #default="{ item }"><DirectoryRow :contact="contacts.get(item)!" :selected="selected === item" :disabled="blocked" @open="openEditor(item)" @pin="togglePin(contacts.get(item)!)" /></template>
          </OrderList>
        </template>
        <div v-else-if="visible.length" class="section"><DirectoryRow v-for="c in visible" :key="c.name" :contact="c" :selected="selected === c.name" :disabled="blocked" @open="openEditor(c.name)" @pin="togglePin(c)" /></div>
        <p v-if="!visible.length && (tab !== 'all' || query.trim())" class="muted" role="status">{{ query.trim() ? '当前分类没有匹配的联系人。' : '当前分类暂无联系人。' }}</p>
      </section>
      <div ref="panel" tabindex="-1" class="detail">
        <ManageGroups v-if="view === 'groups'" @close="back" />
        <ContactEditor v-else-if="view === 'edit'" :name="selected" @open="reveal" @saved="saved" @removed="selected = null; back()" @close="back" />
        <div v-else class="panel placeholder"><h2>联系人资料</h2><p class="muted">选择姓名可编辑资料或查看个人账目。仅通过别名或拼音找到的人不会自动合并。</p></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.directory-panes { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: 16px; align-items: start; }
.directory, .detail { min-width: 0; }
.detail:focus { outline: none; }
@media (min-width: 800px) {
  .detail { position: sticky; top: 1rem; max-height: calc(100dvh - 2rem); overflow: auto; }
}
@media (min-width: 800px) and (max-width: 900px) {
  .detail { max-height: calc(100dvh - 7rem - env(safe-area-inset-bottom)); }
}
.page-heading p, .directory p { margin: .25rem 0 0; }
.search { display: grid; gap: .3rem; }
.fold-actions { display: flex; align-items: center; gap: .5rem; }
.fold-actions button { flex: none; margin-left: auto; }
.member { display: flex; align-items: center; border-radius: .5rem; user-select: none; }
.member .directory-row { flex: 1; }
.member.moving { background: var(--soft); cursor: grabbing; }
.member .drag-grip { border: 0; }
.drop-target { border-radius: .6rem; outline: 2px solid var(--accent); background: var(--soft); }
.drop-target .group-heading { background: var(--accent); color: var(--surface); }
.drop-target .group-heading span { color: inherit; }
.empty-group { display: block; padding: .65rem; }
@media (max-width: 799px) {
  .directory-panes { display: block; }
  .directory-panes:not(.detail-open) .detail, .detail-open .directory { display: none; }
}
</style>
