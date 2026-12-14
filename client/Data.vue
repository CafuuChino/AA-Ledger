<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import type { Ledger, State, Target } from '../shared/types.ts'
import { OWNER } from '../shared/domain.ts'
import { api, ask, download, notify, useLedger } from './app.ts'
import ExchangeBalances from './ExchangeBalances.vue'
import ExchangePager from './ExchangePager.vue'
import Import from './Import.vue'

const props = defineProps<{ target: Target }>()
const app = useLedger()
const importing = ref(false), working = ref(false), acknowledged = ref(false), diagnostic = ref('')
const disabled = computed(() => working.value || app.busy)
const backupPage = ref(1), pageSize = 15
const backupRows = computed(() => app.state.backups.slice((backupPage.value - 1) * pageSize, backupPage.value * pageSize))
type Source = { source: string; base64?: string; rebuildOwner?: string }
const rebuildOwner = ref('')
const preview = shallowRef<{ request: Source; label: string; revision: string; digest: string; ledger: Ledger } | null>(null)
const ownerEntries = computed(() => preview.value?.ledger.entries.reduce((count, entry) =>
  count + Number(entry.people.some(person => person.name === OWNER)), 0) ?? 0)
const stale = computed(() => !!preview.value && app.state.revision !== preview.value.revision)
const restorePaused = computed(() => preview.value?.request.source !== 'reload' && !!app.state.warning && !app.state.canRestore)
const clock = computed(() => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: app.state.policy.timezone }))
function date(iso?: string) { return iso ? clock.value.format(new Date(iso)) : '暂无' }
function fail(error: unknown) { diagnostic.value = error instanceof Error ? error.message : String(error); notify(diagnostic.value, 'error') }
async function run(fn: () => Promise<void>) {
  if (disabled.value) return
  working.value = true; diagnostic.value = ''
  try { await fn() } catch (e) { fail(e) } finally { working.value = false }
}
function clearPreview() { preview.value = null; acknowledged.value = false }
function fetchFile(file: string) {
  return run(() => download('/api/download/' + encodeURIComponent(file), file))
}
function backup() {
  return run(async () => {
    app.setState(await api<State>('/api/backup', {})); backupPage.value = 1
    notify('已在服务器创建手动备份。', 'success')
  })
}
async function getPreview(request: Source, label: string) {
  clearPreview()
  await app.refresh()
  const revision = app.state.revision
  let inspected: { ledger: Ledger; digest: string }
  try {
    inspected = await api<typeof inspected>('/api/inspect', request)
  } catch (error) {
    try { await app.refresh() } catch (refreshError) { notify(refreshError, 'error') }
    throw error
  }
  await app.refresh()
  preview.value = { request, label, revision, ...inspected }
}
function inspect(source: string) {
  const request: Source = { source }
  if (source === 'reload' && app.state.needsOwner) request.rebuildOwner = rebuildOwner.value.trim()
  return run(() => getPreview(request, source === 'reload' ? '服务器磁盘上的两份 CSV' : source))
}
function upload(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]
  input.value = ''
  if (!file) return
  return run(async () => {
    clearPreview()
    if (!file.size || file.size > 12 * 1024 * 1024) throw new Error('请选择非空、大小不超过 12 MiB 的完整 ZIP。')
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)) }
      reader.onerror = reader.onabort = () => reject(new Error('无法读取所选文件，请重新选择。'))
      reader.readAsDataURL(file)
    })
    await getPreview({ source: 'upload', base64 }, file.name)
  })
}
function replace() {
  const p = preview.value
  if (!p || !acknowledged.value || stale.value || restorePaused.value) return
  const reload = p.request.source === 'reload'
  return run(async () => {
    if (!await ask(reload ? '重新载入磁盘文件？' : '用完整备份替换当前数据？',
      `来源：${p.label}\n${p.ledger.entries.length} 笔账目、${p.ledger.contacts.length} 位联系人、${p.ledger.groups.length} 个分组。\n${reload ? '将采用刚刚校验的磁盘文件。' : '恢复前将备份当前数据；账本与通讯录将一并替换。'}`, reload ? '确认重新载入' : '确认完整恢复')) return
    if (p !== preview.value || p.revision !== app.state.revision || !acknowledged.value) throw new Error('账本版本已变化，请重新校验并比较。')
    if (restorePaused.value) throw new Error('磁盘数据未同步，不能用备份覆盖磁盘文件。请先校验并重新载入。')
    try {
      app.setState(await api<State>('/api/replace', { ...p.request, digest: p.digest, revision: p.revision }))
    } catch (error) { clearPreview(); throw error }
    clearPreview(); notify(reload ? '已重新载入两份 CSV。' : '已恢复完整备份。', 'success')
  })
}
</script>

<template>
  <main class="stack exchange">
    <header class="between"><div><h1>数据管理</h1><p class="muted">账本文件、数据交换与恢复</p></div>
      <button v-if="!importing" type="button" class="primary" :disabled="disabled || !!app.state.warning" @click="clearPreview(); importing = true">导入账目</button>
    </header>
    <aside v-if="app.state.warning" class="warning" role="alert"><strong>未同步 · 写入已暂停</strong><p>{{ app.state.warning }}</p><span>{{ app.state.canRestore ? '启动校验失败。请修正源文件并载入，或恢复有效的完整备份。' : '下方显示最后一次载入的数据。请校验磁盘文件并比较，确认无误后再重新载入。' }}</span></aside>
    <Import v-if="importing" :target="props.target" @back="importing = false" />
    <template v-else>
      <section class="panel stack">
        <div class="between"><h2>同步状态</h2><strong :class="app.state.warning ? 'danger' : 'good'">{{ app.state.warning ? '当前快照可能已过时' : '已同步' }}</strong></div>
        <div class="row counts"><span><b>{{ app.state.entries.length }}</b> 笔账目</span><span><b>{{ app.state.contacts.length }}</b> 位联系人</span><span><b>{{ app.state.groups.length }}</b> 个分组</span></div>
          <div class="muted">最后保存：{{ date(app.state.updated) }}　最近成功备份：{{ date(app.state.backups[0]?.created) }}（{{ app.state.policy.timezone }}）</div>
          <div class="muted">每份 CSV 上限 5 MiB。完整备份包含账目、通讯录、本人名称和自动添加联系人选项，不含登录凭证。</div>
      </section>
      <div class="split">
        <section class="panel stack"><h2>导出文件</h2><p class="muted">原始 CSV 不受筛选影响。账本可重新导入，通讯录只能随完整 ZIP 恢复。用表格软件打开原始文件时请按文本读取。</p>
          <div class="row"><button :disabled="disabled" @click="fetchFile('ledger.csv')">下载 ledger.csv</button><button :disabled="disabled" @click="fetchFile('contacts.csv')">下载 contacts.csv</button></div>
          <div><button :disabled="disabled" @click="fetchFile('full.zip')">下载完整备份 ZIP</button></div>
        </section>
        <section class="panel stack"><h2>校验与恢复</h2><p class="muted">先校验、比较，再决定是否采用。完整 ZIP 根目录只能含 ledger.csv 与 contacts.csv，不含访问令牌和会话。</p>
          <template v-if="app.state.needsOwner">
            <label>原账本中的本人名称<input v-model="rebuildOwner" maxlength="32" autocomplete="off" :disabled="disabled" @input="clearPreview" /></label>
            <p class="muted">请按 ledger.csv 的参与人字段填写，未改名请填“本人”。填错可能把自己算作欠款人。不确定时请恢复完整 ZIP。</p>
          </template>
          <div><button :disabled="disabled || (app.state.needsOwner && !rebuildOwner.trim())" @click="inspect('reload')">校验磁盘文件 / 预览重新载入</button></div>
          <label>从本地 ZIP 预览恢复（最多 12 MiB）<input type="file" accept=".zip,application/zip" :disabled="disabled" @change="upload"></label>
        </section>
      </div>
      <p v-if="working" class="muted" role="status">正在处理，请稍候…</p>
      <aside v-if="diagnostic" class="warning" role="alert"><strong>操作未完成</strong><p>{{ diagnostic }}</p></aside>
      <section v-if="preview" class="panel stack" aria-live="polite">
        <div class="between"><h2>{{ preview.request.source === 'reload' ? '重新载入比较' : '完整恢复比较' }}</h2><button :disabled="disabled" @click="clearPreview">取消预览</button></div>
        <p>校验通过 · 来源：<strong>{{ preview.label }}</strong></p>
        <p v-if="preview.request.rebuildOwner" class="warning">将按“{{ preview.ledger.ownerName ?? OWNER }}”重建通讯录，匹配到 {{ ownerEntries }} 笔本人参与的账目。缺失的通讯录无法区分临时参与人，重建将收录除本人外的所有姓名并开启自动添加。要保留原设置，请改用完整备份恢复。</p>
        <div class="scroll"><table><caption>当前快照与拟采用的数据</caption><thead><tr><th>数据项</th><th>当前</th><th>拟采用</th></tr></thead><tbody>
          <tr><th>本人名称</th><td>{{ app.owner.name }}</td><td>{{ preview.ledger.ownerName ?? OWNER }}</td></tr>
          <tr><th>自动添加联系人</th><td>{{ app.autoAddContacts ? '开启' : '关闭' }}</td><td>{{ preview.ledger.autoAddContacts === false ? '关闭' : '开启' }}</td></tr>
          <tr><th>账目</th><td>{{ app.state.entries.length }}</td><td>{{ preview.ledger.entries.length }}</td></tr>
          <tr><th>联系人</th><td>{{ app.state.contacts.length }}</td><td>{{ preview.ledger.contacts.length }}</td></tr>
          <tr><th>分组</th><td>{{ app.state.groups.length }}</td><td>{{ preview.ledger.groups.length }}</td></tr>
        </tbody></table></div>
        <ExchangeBalances :proposed="preview.ledger" />
        <p v-if="stale" role="alert" class="danger">当前账本版本已变化，此预览不可提交。请重新预览。</p>
        <p v-if="restorePaused" class="danger">磁盘数据未同步：可以比较备份，但不能覆盖磁盘文件。请先校验并重新载入。</p>
        <label class="ack"><input v-model="acknowledged" type="checkbox" :disabled="disabled || stale || restorePaused"> 我已核对差异，确认采用以上账本和通讯录，替换当前快照。</label>
        <div><button class="primary" :disabled="disabled || stale || restorePaused || !acknowledged" @click="replace">{{ preview.request.source === 'reload' ? '重新载入' : '恢复完整备份' }}</button></div>
      </section>
      <section class="panel stack"><div class="between"><h2>服务器备份历史</h2><button :disabled="disabled || !!app.state.warning" @click="backup">立即备份</button></div>
        <p class="muted">手动备份保存在服务器；下载并另存一份可防止服务器磁盘丢失。</p>
        <p v-if="!backupRows.length" class="muted">尚无服务器备份。</p>
        <div v-else class="scroll"><table><thead><tr><th>备份时间 / 文件</th><th>原因</th><th>账目 / 联系人 / 分组</th><th>操作</th></tr></thead><tbody><tr v-for="b in backupRows" :key="b.name">
          <td>{{ date(b.created) }}<small>{{ b.name }}</small></td><td>{{ b.reason }}</td><td>{{ b.entries }} / {{ b.contacts }} / {{ b.groups }}</td>
          <td><div class="row"><button :disabled="disabled" @click="fetchFile(b.name)">下载</button><button :disabled="disabled" @click="inspect(b.name)">预览恢复</button></div></td>
        </tr></tbody></table></div>
        <ExchangePager v-model="backupPage" :count="app.state.backups.length" :size="pageSize" label="服务器备份历史分页" />
      </section>
    </template>
  </main>
</template>

<style scoped>
.exchange, .exchange section { min-width: 0; }
.exchange :is(h1,h2,h3,p) { margin: 0; }
.warning { border-left: 4px solid var(--warn); background: var(--warm); border-radius: .4rem; padding: 1rem; overflow-wrap: anywhere; }
.warning p { white-space: pre-wrap; margin-block: .4rem; }
.good { color: var(--good); }
.counts b { font-size: 1.25rem; }
input[type=file] { display: block; max-width: 100%; margin-top: .4rem; }
.ack { display: flex; align-items: flex-start; gap: .5rem; }
small { display: block; color: var(--muted); }
caption { text-align: left; color: var(--muted); }
</style>
