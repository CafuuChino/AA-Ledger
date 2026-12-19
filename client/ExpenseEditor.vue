<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Entry, Person, Share } from '../shared/types.ts'
import { emptyContact, money, OWNER, personName, split } from '../shared/domain.ts'
import { notify, useLedger } from './app.ts'
import { matches } from './utils.ts'
import { expenseFlows, inputMoney, makePicker, personLabel } from './entryView.ts'
import { byDirectory, directoryGroups, useGroupFolds } from './peopleView.ts'
import { useEntryWriter } from './useEntryWriter.ts'
import GroupFoldButton from './GroupFoldButton.vue'

const props = defineProps<{ index?: number; copy?: Entry }>()
const emit = defineEmits<{ saved: []; another: []; cancel: [] }>()
const app = useLedger()
const { original, blocked, pending, problem, save, remove, refresh } = useEntryWriter('expense', props.index)
const seed = original.value ?? (props.copy && props.copy.amount > 0 ? props.copy : undefined)
const amountText = ref(seed ? money(seed.amount) : ''), description = ref(seed?.description ?? '')
const date = ref(original.value?.date ?? app.state.today)
const people = ref<Person[]>(seed ? seed.people.map(p => ({ ...p })) : [{ name: OWNER, free: false }])
const picker = makePicker(app.state, app.state.today, new Set(people.value.map(p => p.name)))
const cards = ref(picker.names)
const positions = new Map(cards.value.map((name, i) => [name, i]))
const directory = new Map(app.participants.map(c => [c.name, c]))
const groupOrder = app.state.groups
const { collapsed, toggleGroup } = useGroupFolds()
const draftNames = new Set<string>()
const pendingNames = computed(() => people.value.filter(p => draftNames.has(p.name)))
function ranks(group: Person[]) { return new Map(group.map((p, i) => [p.name, i])) }
// Keep a seat when cycling free → off → participating, so a role change never moves a remainder.
let recordedOrder = seed && ranks(seed.people)

const search = ref(''), lineError = ref('')
const choice = ref<{ names: string[]; query: string; allowNew: boolean } | null>(null)
watch(search, () => { choice.value = null; lineError.value = '' }, { flush: 'sync' })
// Group only the displayed cards. The frozen picker still determines the order of fractional shares.
const sections = computed(() => {
  const contacts = []
  for (const name of cards.value) if (name !== OWNER) contacts.push(directory.get(name)!)
  const result: { group: string | null; names: string[] }[] = [{ group: null, names: [OWNER] }]
  for (const [group, members] of directoryGroups(groupOrder, contacts)) {
    if (members.length) result.push({ group, names: members.sort(byDirectory).map(c => c.name) })
  }
  return result
})
const foldableGroups = computed(() => sections.value.flatMap(({ group }) => group === null ? [] : group))
const term = computed(() => search.value.trim())
const visible = computed(() => {
  if (!term.value) return sections.value
  return sections.value.map(({ group, names }) => ({
    group, names: names.filter(name => matches(name === OWNER ? app.owner : directory.get(name)!, term.value)),
  })).filter(section => section.names.length)
})
const selectedCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const { name } of people.value) {
    if (name === OWNER) continue
    const group = directory.get(name)!.group
    counts.set(group, (counts.get(group) ?? 0) + 1)
  }
  return counts
})
const roles = computed(() => new Map(people.value.map(p => [p.name, p.free ? 'free' : 'aa'])))
const freeCount = computed(() => people.value.reduce((n, p) => n + Number(p.free), 0))
const amount = computed(() => inputMoney(amountText.value))
const preview = computed<{ shares: Share[]; error: string }>(() => {
  if (amount.value.amount === null || !people.value.length) return { shares: [], error: '' }
  try {
    return { shares: split({ date: date.value, description: description.value, amount: amount.value.amount, people: people.value }), error: '' }
  } catch (error) { return { shares: [], error: error instanceof Error ? error.message : '分摊信息无效。' } }
})
const byPerson = computed(() => new Map(preview.value.shares.map(s => [s.name, s.amount])))
const flows = computed(() => expenseFlows(preview.value.shares))
const ready = computed(() => !blocked.value && !!description.value.trim() && !!date.value && !!preview.value.shares.length)

function includeCard(name: string) {
  if (positions.has(name)) return
  positions.set(name, cards.value.length)
  cards.value.push(name)
}
function participate(name: string) {
  includeCard(name)
  const chosen = people.value.find(p => p.name === name)
  if (chosen) { chosen.free = false; return }
  // New drafts use the frozen picker; recorded drafts append people who never had a seat.
  const order = recordedOrder ?? positions
  if (!order.has(name)) order.set(name, order.size)
  const rank = order.get(name)!
  const insert = people.value.findIndex(p => order.get(p.name)! > rank)
  people.value.splice(insert < 0 ? people.value.length : insert, 0, { name, free: false })
}
function cycle(name: string) {
  const index = people.value.findIndex(p => p.name === name)
  if (index < 0) participate(name)
  else if (name !== OWNER && !people.value[index].free) people.value[index].free = true
  else people.value.splice(index, 1)
}
function acceptName(name: string) {
  try {
    if (name !== OWNER && !directory.has(name)) {
      directory.set(name, emptyContact(personName(name, '新参与人')))
      draftNames.add(name)
    }
    participate(name)
    if (name !== OWNER) collapsed.value.delete(directory.get(name)!.group)
    search.value = ''
    choice.value = null
    lineError.value = ''
  } catch (error) { lineError.value = error instanceof Error ? error.message : '参与人姓名无效。' }
}
function directAdd() {
  const text = search.value.trim()
  if (!text) return
  choice.value = null; lineError.value = ''
  const folded = text.toLowerCase()
  if (text === OWNER || folded === app.owner.name.toLowerCase()) { acceptName(OWNER); return }
  if (text.endsWith('(free)')) { lineError.value = '请只输入姓名；添加后再点一次卡片即可设为免费。'; return }
  const exact = directory.get(text)
  if (exact?.archived && !positions.has(text)) { lineError.value = '这个联系人已归档，如需参与新支出，请先在联系人中恢复。'; return }
  const identities = new Set<string>()
  let archivedAlias = false
  if (exact) identities.add(exact.name)
  for (const c of directory.values()) {
    if (!c.aliases.some(alias => alias.toLowerCase() === folded)) continue
    if (positions.has(c.name)) identities.add(c.name)
    else if (c.archived) archivedAlias = true
  }
  if (exact && identities.size === 1) { acceptName(exact.name); return }
  if (identities.size) { choice.value = { names: [...identities], query: text, allowNew: false }; return }
  if (archivedAlias) { lineError.value = '这是已归档联系人的别名，请先在联系人中恢复。'; return }
  const candidates = visible.value.flatMap(section => section.group === null ? [] : section.names)
  if (candidates.length) { choice.value = { names: candidates, query: text, allowNew: true }; return }
  acceptName(text)
}
function searchKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); directAdd() }
}
function reuse() {
  if (!picker.latest) return
  people.value = picker.latest.people.map(p => ({ ...p }))
  for (const { name } of people.value) {
    includeCard(name)
    if (name !== OWNER) collapsed.value.delete(directory.get(name)!.group)
  }
  recordedOrder = ranks(people.value)
  search.value = ''
}
function move(index: number, direction: -1 | 1) {
  const to = index + direction
  if (to < 0 || to >= people.value.length) return
  const order = recordedOrder ??= ranks(people.value)
  const person = people.value[index], other = people.value[to]
  const first = order.get(person.name)!, second = order.get(other.name)!
  order.set(person.name, second)
  order.set(other.name, first)
  people.value[index] = other
  people.value[to] = person
}
async function submit(another: boolean) {
  if (!ready.value || amount.value.amount === null) return
  const entry: Entry = { date: date.value, description: description.value, amount: amount.value.amount, people: people.value.map(p => ({ ...p })) }
  if (!await save(entry)) return
  notify(props.index === undefined ? '支出已记录。' : '支出修改已保存。', 'success')
  if (another) emit('another')
  else emit('saved')
}
async function deleteSaved() {
  if (await remove()) { notify('原支出已删除。', 'success'); emit('saved') }
}
</script>

<template>
  <section class="panel expense-shell">
    <header class="between">
      <div><h2>{{ index !== undefined ? '编辑支出' : seed ? '复制支出' : '记支出' }}</h2>
        <p v-if="index !== undefined" class="muted hint">正在编辑原账目，不会新增记录。</p>
        <p v-else-if="seed" class="muted hint">新草稿 · 已沿用原分摊顺序，日期为今天。</p>
      </div>
      <slot name="action" />
    </header>
    <div v-if="problem" class="notice" role="alert">{{ problem }} <button type="button" class="link" :disabled="pending || app.busy" @click="refresh">刷新账本</button></div>
    <form @submit.prevent="submit(false)">
      <fieldset class="expense-layout" :class="{ recording: index === undefined }" :disabled="pending || app.busy">
        <section class="fields stack" aria-label="支出信息">
          <label>支出总额（元）<input v-model="amountText" type="text" inputmode="decimal" class="major-amount" placeholder="0.00" required :aria-invalid="!!amount.error"></label>
          <small v-if="amount.error" class="danger">{{ amount.error }}</small>
          <label>项目说明<textarea v-model="description" rows="2" required placeholder="填写账目名称"></textarea></label>
          <label>支出日期<input v-model="date" type="date" min="0001-01-01" max="9999-12-31" required></label>
        </section>
        <section class="picker" aria-label="参与人选择">
          <div class="between"><h3>参与人 · {{ people.length }}</h3>
            <button v-if="picker.latest && index === undefined" type="button" class="link" @click="reuse">沿用上笔参与人</button></div>
          <div class="add-line"><input v-model="search" type="search" aria-label="搜索或添加参与人" placeholder="搜索姓名、别名、拼音首字母，或直接输入新姓名" @keydown="searchKey">
            <button type="button" :disabled="!search.trim()" @click="directAdd">＋ 添加</button></div>
          <p v-if="lineError" role="alert" class="danger hint">{{ lineError }}</p>
          <div v-if="choice" class="resolve">
            <strong>{{ choice.allowNew ? '请选择匹配的人，或明确使用新姓名：' : '匹配到姓名或别名，请确认联系人：' }}</strong>
            <div class="row"><button v-for="name in choice.names" :key="name" type="button" @click="acceptName(name)">{{ name }}</button>
              <button v-if="choice.allowNew" type="button" @click="acceptName(choice.query)">新建「{{ choice.query }}」</button>
              <button type="button" class="link" @click="choice = null">取消选择</button></div>
          </div>
          <template v-for="{ group, names } in visible" :key="group ?? 0">
            <button v-if="group !== null" type="button" class="group-heading" :aria-expanded="Boolean(term) || !collapsed.has(group)" :disabled="Boolean(term)" @click="toggleGroup(group)">
              <strong class="fold-title">{{ group || '未分组' }}</strong>
              <span v-if="term">匹配 {{ names.length }} 人</span>
              <span v-else>已选 {{ selectedCounts.get(group) ?? 0 }} / {{ names.length }} 人</span>
            </button>
            <div v-if="group === null || term || !collapsed.has(group)" class="person-grid" :data-columns="app.columns" role="group" :aria-label="group === null ? app.owner.label : group || '未分组'">
              <button v-for="name in names" :key="name" type="button" class="person" :data-role="roles.get(name) || 'off'" :aria-pressed="roles.has(name)" @click="cycle(name)">
                <strong>{{ name === OWNER ? app.owner.label : name }}{{ roles.get(name) === 'free' ? '(free)' : '' }}</strong>
                <span>{{ roles.get(name) === 'free' ? '免费' : roles.has(name) ? '参与' : '未选' }}<template v-if="byPerson.has(name)"> · ¥{{ money(byPerson.get(name)!) }}</template></span>
                <small v-if="directory.get(name)?.archived">已归档</small>
                <small v-else-if="directory.get(name)?.unlisted">未加入通讯录</small>
              </button>
              <GroupFoldButton v-if="group === null && !term && foldableGroups.length" v-model="collapsed" :groups="foldableGroups" class="fold-all" />
            </div>
          </template>
          <p v-if="!visible.length" class="muted hint">没有匹配项。可直接输入完整姓名，添加到本次支出。</p>
        </section>
        <section class="review stack" aria-label="分摊与保存">
          <div class="count">共 {{ people.length }} 人 · 付费份额（含参与的本人）{{ people.length - freeCount }} · 免费 {{ freeCount }}</div>
          <p v-if="!people.length" class="danger hint">请至少选择一位参与人。</p>
          <p v-if="preview.error" class="danger hint">{{ preview.error }}</p>
          <p v-if="pendingNames.length" class="muted hint">{{ app.autoAddContacts ? '保存时将新增联系人' : '仅记账，不加入联系人' }}：{{ pendingNames.map(p => p.name).join('、') }}。</p>
          <dl class="totals">
            <div><dt>应收</dt><dd>{{ preview.shares.length ? `¥${money(flows.charged)}` : '—' }}</dd></div>
            <div><dt>{{ app.owner.name }}承担</dt><dd>{{ preview.shares.length ? `¥${money(flows.personal + flows.free)}` : '—' }}</dd></div>
            <div><dt>其中免费</dt><dd>{{ preview.shares.length ? `¥${money(flows.free)}` : '—' }}</dd></div>
          </dl>
          <details class="exact" open>
            <summary>逐人分摊与顺序</summary>
            <p class="muted hint">不能整除的分，按顺序分给前面的人。本次顺序随账目保存。</p>
            <ol><li v-for="(person, i) in people" :key="person.name">
              <span class="person-name">{{ i + 1 }}. {{ personLabel(person, app.owner.label) }}</span>
              <b class="amount">{{ byPerson.has(person.name) ? `¥${money(byPerson.get(person.name)!)}` : '—' }}</b>
              <button type="button" class="step" :disabled="!i" :aria-label="`上移${personLabel(person, app.owner.label)}`" title="上移" @click="move(i, -1)">↑</button>
              <button type="button" class="step" :disabled="i === people.length - 1" :aria-label="`下移${personLabel(person, app.owner.label)}`" title="下移" @click="move(i, 1)">↓</button>
            </li></ol>
          </details>
          <div class="row actions">
            <button type="submit" class="primary" :disabled="!ready">{{ pending ? '处理中…' : index !== undefined ? '保存修改' : '保存支出' }}</button>
            <button v-if="index === undefined" type="button" :disabled="!ready" @click="submit(true)">保存并再记一笔</button>
            <button v-if="original" type="button" :disabled="blocked" @click="app.go({ page: 'record', copy: original })">复制为新支出</button>
            <button v-if="index !== undefined" type="button" class="danger" :disabled="blocked" @click="deleteSaved">删除</button>
            <button type="button" @click="emit('cancel')">取消</button>
          </div>
        </section>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.expense-shell { container: expense / inline-size; min-width: 0; }
h2, h3, .hint, dl, dd { margin: 0; }
.hint { font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
.expense-layout { display: grid; grid-template-areas: 'fields' 'picker' 'review'; align-items: start; gap: 1.25rem; border: 0; padding: 0; margin: 1.15rem 0 0; min-width: 0; }
.fields { grid-area: fields; min-width: 0; }
.fields label { display: grid; grid-template-columns: minmax(0, 1fr); gap: .35rem; min-width: 0; }
.fields input, .fields textarea, .add-line input { width: 100%; min-width: 0; box-sizing: border-box; }
.major-amount { font-size: 1.65rem; font-variant-numeric: tabular-nums; font-weight: 650; }
.picker { grid-area: picker; container: picker / inline-size; display: grid; gap: .65rem; min-width: 0; align-content: start; }
.add-line { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: stretch; gap: .45rem; }
.person-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; }
.fold-all { grid-column: 2 / -1; justify-self: end; align-self: center; }
.person-grid[data-columns='3'] { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.person { display: grid; align-content: center; gap: .25rem; min-height: 3.7rem; padding: .4rem; overflow-wrap: anywhere; line-height: 1.25; }
.person span, .person small { font-size: .8rem; }
.person[data-role='off'] span { color: var(--muted); }
.person[data-role='aa'] { background: var(--warm); border-color: var(--warn); }
.person[data-role='free'] { background: var(--soft); border-color: var(--accent); }
.review { grid-area: review; min-width: 0; }
.count { color: var(--muted); font-size: .875rem; }
.totals { display: flex; flex-wrap: wrap; gap: .65rem 1.25rem; padding: .85rem; background: var(--soft); border-radius: .65rem; }
.totals dt { color: var(--muted); font-size: .8rem; overflow-wrap: anywhere; }
.totals dd { font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.exact summary { cursor: pointer; font-weight: 600; }
.exact .hint { margin-block: .4rem; }
.exact ol { margin: 0; padding: 0; list-style: none; }
.exact li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; align-items: center; gap: .35rem; padding-block: .25rem; border-bottom: 1px solid var(--line); }
.person-name, .resolve button, .notice { overflow-wrap: anywhere; }
.step { padding: .2rem .45rem; min-width: 2rem; min-height: 2rem; }
.resolve, .notice { display: grid; gap: .4rem; padding: .65rem; background: var(--warm); border-radius: .5rem; }
.notice { display: block; margin-top: .7rem; }
@container expense (min-width: 47rem) {
  .expense-layout { grid-template-columns: minmax(0, .85fr) minmax(0, 1.3fr); grid-template-areas: 'fields picker' 'review picker'; grid-template-rows: auto 1fr; column-gap: 1.6rem; }
}
@container picker (min-width: 26rem) { .person-grid[data-columns='auto'] { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 799px) {
  .expense-layout { grid-template-columns: minmax(0, 1fr); }
  .fields input[type=date] { -webkit-appearance: none; appearance: none; min-inline-size: 0; font-size: 16px; }
  .fields input[type=date]::-webkit-date-and-time-value { text-align: left; }
  .expense-layout.recording { grid-template-areas: 'review' 'fields' 'picker'; }
  .recording .exact { order: 1; }
  .recording .actions button { padding-inline: .5rem; }
}
</style>
