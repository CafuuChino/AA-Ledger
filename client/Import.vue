<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { previewCsv, writeLedger } from '../shared/csv.ts'
import { applyChange, money, OWNER } from '../shared/domain.ts'
import type { Entry, ImportRow, Ledger, Target } from '../shared/types.ts'
import { ask, notify, useLedger } from './app.ts'
import { saveText } from './utils.ts'
import { peopleLabel } from './entryView.ts'
import ExchangeBalances from './ExchangeBalances.vue'
import ExchangePager from './ExchangePager.vue'

defineProps<{ target: Target }>()
const emit = defineEmits<{ back: [] }>()
const app = useLedger()
const maxBytes = 5 * 1024 * 1024, maxRows = 50_000, pageSize = 35
const example = computed(() => {
  const date = app.state.today
  const [payer, guest] = ['联系人甲', '联系人乙', '联系人丙'].filter(name => name !== app.owner.name)
  return writeLedger([
    { date, description: '聚餐，含饮品', amount: 9000, people: [{ name: OWNER, free: false }, { name: payer, free: false }, { name: guest, free: true }] },
    { date, description: '转账收款', amount: -3000, people: [{ name: payer, free: false }] },
  ], app.owner.name).trimEnd()
})
const source = ref(''), revision = ref<string | null>(null), rows = shallowRef<ImportRow[]>([])
const working = ref(false), problem = ref(''), filter = ref(false), page = ref(1), namePage = ref(1)
const editIndex = ref<number | null>(null), editText = ref(''), editError = ref('')
const aliases = reactive(new Map<string, string>()), confirmed = reactive(new Set<string>())
const decisions = reactive(new Map<number, 'keep' | 'skip'>())
const needsRecheck = ref(false)
const stale = computed(() => needsRecheck.value || (revision.value !== null && revision.value !== app.state.revision))
const disabled = computed(() => working.value || app.busy)
function message(e: unknown) { return e instanceof Error ? e.message : String(e) }
function checkSize(text: string) {
  if (text.length > maxBytes || new Blob([text]).size > maxBytes) throw new Error('CSV 不可超过 5 MiB（按 UTF-8 字节计算）。')
}
function paste(event: ClipboardEvent) {
  const input = event.target as HTMLTextAreaElement, inserted = event.clipboardData?.getData('text/plain')
  if (inserted === undefined) return
  try {
    checkSize(input.value.slice(0, input.selectionStart) + inserted + input.value.slice(input.selectionEnd))
    problem.value = ''
  } catch (e) { event.preventDefault(); problem.value = message(e) }
}
function parseDraft(text: string) {
  checkSize(text)
  const parsed = previewCsv(text, [], app.owner.name)
  if (!parsed.length) throw new Error('CSV 没有可预览的账目记录。')
  if (parsed.length > maxRows) throw new Error('每批最多导入 50,000 条记录。')
  return parsed
}
function resetChoices() { aliases.clear(); confirmed.clear(); decisions.clear(); editIndex.value = null; filter.value = false; page.value = 1; namePage.value = 1 }
function reset() { resetChoices(); rows.value = []; revision.value = null; needsRecheck.value = false; problem.value = '' }
async function start(file?: File) {
  if (disabled.value) return
  working.value = true; problem.value = ''
  try {
    if (file) {
      if (file.size > maxBytes) throw new Error('CSV 文件不可超过 5 MiB。')
      const data = await file.arrayBuffer()
      try { source.value = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { throw new Error('文件不是有效的 UTF-8 文本，请转换编码后重试。') }
    }
    await app.refresh()
    if (app.state.warning) throw new Error('磁盘数据未同步，请先返回数据管理校验并重新载入。')
    const parsed = parseDraft(source.value)
    rows.value = parsed; revision.value = app.state.revision; needsRecheck.value = false; resetChoices()
  } catch (e) { reset(); problem.value = message(e) } finally { working.value = false }
}
function selectFile(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = ''
  if (file) void start(file)
}
const names = computed(() => {
  const byAlias = new Map<string, string[]>()
  for (const c of app.state.contacts) for (const alias of c.aliases) {
    const matches = byAlias.get(alias)
    if (matches) matches.push(c.name); else byAlias.set(alias, [c.name])
  }
  const result = new Map<string, string[]>()
  for (const row of rows.value) for (const p of row.entry?.people ?? []) {
    if (p.name !== OWNER && !app.stats.has(p.name) && !result.has(p.name)) result.set(p.name, byAlias.get(p.name) ?? [])
  }
  return result
})
const nameList = computed(() => Array.from(names.value, ([name, matches]) => ({ name, matches })))
const visibleNames = computed(() => nameList.value.slice((namePage.value - 1) * pageSize, namePage.value * pageSize))
const unresolved = computed(() => nameList.value.reduce((n, row) => n + Number(row.matches.length ? !aliases.has(row.name) : !confirmed.has(row.name)), 0))
function setAlias(name: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (value) aliases.set(name, value); else aliases.delete(name)
  decisions.clear()
}
function setNew(name: string, event: Event) {
  if ((event.target as HTMLInputElement).checked) confirmed.add(name); else confirmed.delete(name)
}
function key(e: Entry) { return JSON.stringify([e.date, e.description, e.amount, e.people.map(p => [p.name, p.free])]) }
const existing = computed(() => new Set(app.state.entries.map(key)))
interface Mapped { index: number; line: number; raw: string; entry?: Entry; error?: string; duplicate?: string; pendingAlias?: boolean }
const mapped = computed(() => {
  const prior = new Map<string, number>()
  return rows.value.map((row, index): Mapped => {
    const base = { index, line: row.line, raw: row.raw }
    if (!row.entry || row.error) return { ...base, error: row.error || '此行无法解析。' }
    let entry = row.entry
    if (entry.people.some(p => (names.value.get(p.name)?.length ?? 0) > 0)) {
      if (entry.people.some(p => names.value.get(p.name)?.length && !aliases.has(p.name))) return { ...base, entry, pendingAlias: true }
      const people = entry.people.map(p => ({ ...p, name: aliases.get(p.name) ?? p.name }))
      if (new Set(people.map(p => p.name)).size !== people.length) return { ...base, error: '映射别名后同一参与人出现多次。请修改映射或编辑本行。' }
      entry = { ...entry, people }
    }
    const id = key(entry), earlier = prior.get(id)
    const duplicate = existing.value.has(id) ? '与已保存的账目相同' : earlier !== undefined ? `与本批第 ${earlier} 行相同` : undefined
    if (earlier === undefined) prior.set(id, row.line)
    return { ...base, entry, duplicate }
  })
})
const summary = computed(() => {
  const entries: Entry[] = []
  let errors = 0, duplicates = 0, undecided = 0, skipped = 0, expenses = 0, receipts = 0, spent = 0, received = 0
  const creating = new Set<string>()
  for (const row of mapped.value) {
    if (row.error || !row.entry) { errors++; continue }
    if (row.pendingAlias) continue
    if (row.duplicate) {
      duplicates++
      const action = decisions.get(row.index)
      if (!action) { undecided++; continue }
      if (action === 'skip') { skipped++; continue }
    }
    entries.push(row.entry)
    if (row.entry.amount > 0) { expenses++; spent += row.entry.amount } else { receipts++; received -= row.entry.amount }
    if (app.autoAddContacts) for (const p of row.entry.people) if (p.name !== OWNER && !app.stats.has(p.name)) creating.add(p.name)
  }
  return { entries, errors, duplicates, undecided, skipped, expenses, receipts, spent, received, creating }
})
const projected = computed<{ ledger?: Ledger; error?: string }>(() => {
  if (!summary.value.entries.length || stale.value || revision.value === null) return {}
  try {
    if (!Number.isSafeInteger(summary.value.spent) || !Number.isSafeInteger(summary.value.received)) throw new Error('本批合计金额超出支持范围。')
    return { ledger: applyChange(app.state, { kind: 'append', entries: summary.value.entries }) }
  } catch (e) { return { error: message(e) } }
})
const canAppend = computed(() => !stale.value && !app.state.warning && !!projected.value.ledger && !unresolved.value && !summary.value.undecided && !summary.value.errors && editIndex.value === null)
function needsReview(row: Mapped) { return row.error || row.pendingAlias || (row.duplicate && !decisions.has(row.index)) }
const filtered = computed(() => filter.value ? mapped.value.filter(needsReview) : mapped.value)
const visibleRows = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(filter, () => { page.value = 1 })
function edit(row: Mapped) { editIndex.value = row.index; editText.value = row.raw; editError.value = '' }
function fixRow() {
  const index = editIndex.value
  if (index === null) return
  try {
    const replacement = parseDraft(editText.value)
    if (replacement.length !== 1) throw new Error('请填写一条完整的 CSV 记录；不要留空或增加记录。')
    if (replacement[0].error || !replacement[0].entry) throw new Error(replacement[0].error || '该行仍有错误。')
    const text = rows.value.map((r, i) => i === index ? replacement[0].raw : r.raw).join('\n')
    const parsed = parseDraft(text)
    if (parsed.length !== rows.value.length) throw new Error('修改后记录边界发生变化，请返回编辑完整 CSV 原文。')
    source.value = text; rows.value = parsed; decisions.clear(); editIndex.value = null; problem.value = ''
  } catch (e) { editError.value = message(e) }
}
async function append() {
  if (!canAppend.value || disabled.value) return
  const expected = revision.value, batch = summary.value
  working.value = true; problem.value = ''
  try {
    if (!await ask('确认追加账目？', `将按原顺序追加 ${batch.entries.length} 笔，跳过 ${batch.skipped} 笔，新增 ${batch.creating.size} 位联系人。\n支出 ${money(batch.spent)} 元，实际已收 ${money(batch.received)} 元。\n系统将先备份，不会替换原账目。`, '确认追加')) return
    if (expected !== app.state.revision || batch !== summary.value || !canAppend.value) throw new Error('数据或预览已变化，请重新生成预览。')
    try { await app.change({ kind: 'append', entries: batch.entries }) }
    catch (e) { needsRecheck.value = true; throw e }
    source.value = ''; reset(); notify(`已追加 ${batch.entries.length} 笔账目。`, 'success'); emit('back')
  } catch (e) { problem.value = message(e); notify(problem.value, 'error') } finally { working.value = false }
}
</script>

<template>
  <section class="stack importer">
    <div class="between"><div><h2>导入账目</h2><p class="muted">只追加 ledger.csv；不会覆盖历史，也不会单独导入通讯录。</p></div><button :disabled="disabled" @click="emit('back')">取消并返回</button></div>
    <aside v-if="problem" class="notice" role="alert">{{ problem }}</aside>
    <section v-if="revision === null" class="panel stack">
      <h3>选择文件或粘贴 CSV</h3><p>UTF-8，无表头。每批最多 5 MiB、50,000 条。每位参与人独占一个字段，收款金额为负数。</p>
      <p v-if="app.owner.name !== OWNER" class="muted">“{{ app.owner.name }}”和“本人”都代表你。导入旧文件时，请把其他曾用名改为当前名称。</p>
      <label>上传后预览<input type="file" accept=".csv,text/csv,text/plain" :disabled="disabled" @change="selectFile"></label>
      <details><summary>查看格式示例并下载模板</summary><pre>{{ example }}</pre><p class="muted">模板含一笔支出、一笔收款示例。请替换示例内容后再导入。</p><button @click="saveText('账目导入模板.csv', example + '\n')">下载示例模板</button></details>
      <label>或粘贴 CSV 原文<textarea v-model="source" rows="7" spellcheck="false" :disabled="disabled" placeholder="日期,说明,金额,参与人…（请勿填写表头）" @paste="paste"></textarea></label>
      <div><button class="primary" :disabled="disabled || !source.trim() || !!app.state.warning" @click="start()">生成追加预览</button></div>
    </section>
    <template v-else>
      <div class="panel stack"><div class="between"><h3>追加预览</h3><button :disabled="disabled" @click="reset">返回编辑完整原文</button></div>
        <p>共 {{ rows.length }} 条 · 有效 {{ rows.length - summary.errors }} 条（含 {{ summary.duplicates }} 条可能重复）· 错误 {{ summary.errors }} 条</p>
        <aside v-if="stale" class="notice" role="alert">需要重新核对当前版本，原预览不可提交。<button :disabled="disabled" @click="start()">重新生成预览</button></aside>
      </div>
      <section v-if="nameList.length" class="panel stack"><div class="between"><h3>核对参与人</h3><span>待确认 {{ unresolved }} / {{ nameList.length }}</span></div>
        <p class="muted">已存在的姓名自动匹配。别名必须选择正式姓名，新姓名必须确认。{{ app.autoAddContacts ? '只为实际追加的新参与人创建联系人。' : '已关闭自动添加联系人，新姓名仅用于记账和结算。' }}</p>
        <div v-for="n in visibleNames" :key="n.name" class="identity between"><strong>{{ n.name }}</strong>
          <label v-if="n.matches.length">别名对应 <select :value="aliases.get(n.name) ?? ''" :disabled="disabled || stale" @change="setAlias(n.name, $event)"><option value="">请选择正式姓名</option><option v-for="m in n.matches" :key="m" :value="m">{{ m }}</option></select></label>
          <label v-else class="inline"><input type="checkbox" :checked="confirmed.has(n.name)" :disabled="disabled || stale" @change="setNew(n.name, $event)"> {{ app.autoAddContacts ? '确认新增此联系人' : '确认此参与人姓名' }}</label>
        </div>
        <ExchangePager v-model="namePage" :count="nameList.length" :size="pageSize" label="待核对联系人分页" />
      </section>
      <section class="panel stack"><div class="between"><h3>逐行核对</h3><label class="inline"><input v-model="filter" type="checkbox"> 只看待处理记录</label></div>
        <p class="muted">重复提示不是判定结果。请逐条保留或跳过；修改记录或别名后需重新核对重复项。</p>
        <article v-for="r in visibleRows" :key="r.index" class="record stack">
          <div class="between"><strong>第 {{ r.line }} 行</strong><button class="link" :disabled="disabled || stale || editIndex !== null" @click="edit(r)">编辑草稿行</button></div>
          <template v-if="r.entry"><div><b>{{ r.entry.date }}</b> · {{ r.entry.description }} · <span class="amount">{{ r.entry.amount < 0 ? '收' : '支出' }} {{ money(Math.abs(r.entry.amount)) }}</span></div>
            <div class="muted">{{ peopleLabel(r.entry.people, app.owner.label) }}</div></template>
          <template v-if="r.error"><code>{{ r.raw }}</code><strong class="danger">错误：{{ r.error }}</strong></template>
          <span v-if="r.pendingAlias">待选择正式姓名</span>
          <div v-if="r.duplicate" class="row"><strong>可能重复：{{ r.duplicate }}</strong>
            <label class="inline"><input type="radio" :name="'duplicate-' + r.index" :checked="decisions.get(r.index) === 'keep'" :disabled="disabled || stale" @change="decisions.set(r.index, 'keep')"> 保留</label>
            <label class="inline"><input type="radio" :name="'duplicate-' + r.index" :checked="decisions.get(r.index) === 'skip'" :disabled="disabled || stale" @change="decisions.set(r.index, 'skip')"> 跳过</label>
          </div>
        </article>
        <p v-if="!visibleRows.length" class="muted">此筛选下没有记录。</p>
        <ExchangePager v-model="page" :count="filtered.length" :size="pageSize" label="账目预览分页" />
        <div v-if="editIndex !== null" class="editor stack"><label>修改第 {{ rows[editIndex]?.line }} 行的完整 CSV 记录<textarea v-model="editText" spellcheck="false" rows="3" :disabled="disabled"></textarea></label>
          <p v-if="editError" class="danger" role="alert">{{ editError }}</p><div class="row"><button :disabled="disabled || stale" @click="fixRow">应用修改并重新计算</button><button :disabled="disabled" @click="editIndex = null">取消行编辑</button></div></div>
      </section>
      <section class="panel stack"><h3>拟追加结果</h3><p>按已纳入的记录预估；尚未决定的重复记录、待映射及错误记录不计入。提交前仍需确认所有新姓名。</p>
        <div class="totals"><div><span>支出 · {{ summary.expenses }} 笔</span><strong>{{ Number.isSafeInteger(summary.spent) ? money(summary.spent) : '超出范围' }} 元</strong></div>
          <div><span>实际已收 · {{ summary.receipts }} 笔</span><strong>{{ Number.isSafeInteger(summary.received) ? money(summary.received) : '超出范围' }} 元</strong></div>
          <div><span>拟新增联系人</span><strong>{{ summary.creating.size }} 位</strong></div></div>
        <p>拟追加 {{ summary.entries.length }} 笔，已跳过 {{ summary.skipped }} 笔。</p>
        <p v-if="!summary.entries.length" class="muted">没有可追加的记录，不会写入空批次。</p>
        <aside v-if="projected.error" class="notice" role="alert">{{ projected.error }}</aside><ExchangeBalances v-if="projected.ledger" :proposed="projected.ledger" />
        <p v-if="summary.errors || summary.undecided || unresolved || editIndex !== null" class="muted">提交前请解决 {{ summary.errors }} 条错误、{{ summary.undecided }} 条重复选择、{{ unresolved }} 项身份确认，并结束行编辑。</p>
        <div><button class="primary" :disabled="disabled || !canAppend" @click="append">确认追加 {{ summary.entries.length }} 笔</button></div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.importer, .importer section { min-width: 0; }
.importer :is(h2,h3,p) { margin: 0; }
textarea, input[type=file] { display: block; width: 100%; margin-top: .45rem; }
textarea, pre, code { font-family: ui-monospace, monospace; }
pre, code { white-space: pre-wrap; overflow-wrap: anywhere; }
.identity, .record { border-top: 1px solid var(--line); padding-top: .65rem; overflow-wrap: anywhere; }
.record { gap: .35rem; }
.inline { display: inline-flex; align-items: center; gap: .3rem; }
.notice, .editor { padding: 1rem; border-radius: .5rem; background: var(--warm); white-space: pre-wrap; overflow-wrap: anywhere; }
.totals { display: flex; flex-wrap: wrap; gap: 1.5rem; }
.totals strong { display: block; font-size: 1.2rem; }
</style>
