<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { api, ask, notify, useLedger } from './app.ts'
import type { SessionInfo, State } from '../shared/types.ts'
import { OWNER } from '../shared/domain.ts'

const app = useLedger()
const sections = ['访问与安全', '界面与记账', '自动备份']
const section = ref(0)
const policy = reactive({ ...app.state.policy })
const ownerName = ref(app.owner.name)
const newName = computed(() => ownerName.value.trim() || OWNER)
async function renameOwner() {
  const name = newName.value, revision = app.state.revision
  if (saving.value || name === app.owner.name) return
  saving.value = true
  try {
    const count = app.state.entries.reduce((n, entry) => n + Number(entry.people.some(p => p.name === OWNER)), 0)
    if (!await ask('修改本人名称？', `将“${app.owner.name}”改为“${name}”，同步更新原始 CSV 中 ${count} 笔账目的参与人。系统会先备份，不修改说明、金额和分摊顺序。`, '确认改名')) return
    if (revision !== app.state.revision) throw new Error('账本已更新，请重新确认改名。')
    await app.change({ kind: 'owner', name })
    ownerName.value = app.owner.name
    notify('本人名称和原始 CSV 已更新')
  } catch (error) { notify(error) } finally { saving.value = false }
}
const saving = ref(false)
const sessions = ref<SessionInfo[]>([])
const current = ref('')
const candidate = ref('')
const acknowledged = ref(false)
const rotating = ref(false)
const visible = ref(false)
const zones = [...new Set([app.state.policy.timezone, 'UTC', ...Intl.supportedValuesOf('timeZone')])]
const autoAddContacts = ref(app.autoAddContacts)
const policyChanged = computed(() => JSON.stringify(policy) !== JSON.stringify(app.state.policy))
const contactsChanged = computed(() => autoAddContacts.value !== app.autoAddContacts)
const days = [1, 7, 30] as const
const themes = [{ id:'auto', name:'跟随系统' }, { id:'light', name:'浅色' }, { id:'dark', name:'深色' }] as const
const layouts = [{ id:'auto', name:'自动' }, { id:'2', name:'双栏' }, { id:'3', name:'三栏' }] as const
function device(agent: string) {
  const platform = agent.match(/Windows|Android|iPhone|iPad|Macintosh|Linux/)?.[0] || '其他设备'
  const browser = agent.match(/Edg|Firefox|Chrome|Safari/)?.[0] || '浏览器'
  return `${browser} · ${platform}`
}
async function save() {
  saving.value = true
  try {
    if (contactsChanged.value) await app.change({ kind: 'autoAddContacts', enabled: autoAddContacts.value })
    if (policyChanged.value) {
      const fresh = await api<State>('/api/policy', { policy })
      app.setState(fresh)
      Object.assign(policy, fresh.policy)
    }
    notify('设置已保存')
  } catch (error) { notify(error) } finally { saving.value = false }
}
async function loadSessions(revokeId?: string) {
  const devices = await (revokeId ? api<SessionInfo[]>('/api/revoke', { id: revokeId }) : api<SessionInfo[]>('/api/sessions'))
  sessions.value = devices.sort((a, b) => b.last - a.last)
}
async function revoke(id: string) {
  if (!await ask('退出登录', id === 'others' ? '其他所有设备将需要重新登录。' : '该会话将失效，设备需要重新登录。','退出')) return
  try { await loadSessions(id) } catch (error) { notify(error) }
}
async function rotation(step: 'start' | 'cancel' | 'confirm') {
  if (saving.value) return
  saving.value = true
  try {
    if (step === 'start') {
      const result = await api<{candidate:string}>('/api/rotation/start', { token: current.value.trim() })
      candidate.value = result.candidate
      current.value = ''
      return
    }
    await api(`/api/rotation/${step}`, step === 'confirm' ? { token: candidate.value } : {})
    current.value = candidate.value = ''
    visible.value = acknowledged.value = rotating.value = false
    if (step === 'confirm') app.clear()
  } catch (error) { notify(error) } finally { saving.value = false }
}
async function copy() {
  try { await navigator.clipboard.writeText(candidate.value); notify('已复制，请保存到密码管理器') }
  catch { notify('请点显示后手动复制', 'error') }
}
onMounted(() => loadSessions().catch(notify))
</script>

<template>
  <div class="stack">
    <h1>系统设置</h1>
    <div class="settings">
      <aside class="tabs"><button v-for="(label, i) in sections" :key="label" :class="{active:section===i}" :disabled="rotating" @click="section=i">{{ label }}</button></aside>
      <div class="panel stack">
        <template v-if="section===0">
          <div class="between"><h2>访问 Token</h2><button v-if="!rotating" @click="rotating=true">更换 Token</button></div>
          <form v-if="rotating" class="stack" @submit.prevent="rotation(candidate ? 'confirm' : 'start')">
            <template v-if="!candidate">
              <label>验证当前 Token<input v-model="current" type="password" autocomplete="current-password" required /></label>
              <p class="muted">验证通过后生成新的 Token。确认启用前，原 Token 仍然有效。</p>
            </template>
            <template v-else>
              <h3>先保存新 Token</h3><p>仅本次显示，五分钟内有效。确认后包括本机在内的所有设备都需要重新登录。</p>
              <input :value="candidate" :type="visible?'text':'password'" readonly autocomplete="off" aria-label="新 Token" />
              <div class="row"><button type="button" @click="visible=!visible">{{visible?'隐藏':'显示'}}</button><button type="button" @click="copy">复制</button></div>
              <label class="row"><input type="checkbox" v-model="acknowledged" required />我已保存新 Token</label>
            </template>
            <div class="row"><button type="button" @click="rotation('cancel')">取消</button><button class="primary" :disabled="saving || (!!candidate && !acknowledged)">{{candidate?'启用并退出所有设备':'验证并生成'}}</button></div>
          </form>
          <template v-else>
            <label class="between line">会话有效期<select v-model="policy.days"><option v-for="day in days" :key="day" :value="day">{{day}} 天</option></select></label>
            <p class="muted">新登录的有效期。服务重启后需要重新登录。</p>
            <h2>登录设备</h2>
            <div v-for="s in sessions" :key="s.id" class="between line">
              <div><strong>{{device(s.agent)}}</strong> {{s.temporary?'· 临时':''}}<div class="muted">最近活动 {{new Date(s.last).toLocaleString()}}<br>到期 {{new Date(s.expires).toLocaleString()}}</div></div>
              <strong v-if="s.current">本机</strong><button v-else class="danger" @click="revoke(s.id)">退出</button>
            </div>
            <div class="row"><button v-if="sessions.length>1" @click="revoke('others')">退出其他所有设备</button><button class="danger" @click="app.logout().catch(notify)">退出当前登录</button></div>
          </template>
        </template>
        <template v-if="section===1">
          <h2>界面与记账</h2>
          <form class="rename" @submit.prevent="renameOwner">
            <label>本人名称<input v-model="ownerName" maxlength="32" :placeholder="OWNER" autocomplete="off" :disabled="saving" /></label>
            <button class="primary" :disabled="saving || app.busy || app.stale || !!app.state.warning || newName === app.owner.name">保存名称</button>
          </form>
          <p class="muted">改名会先备份，再更新所有历史账目和原始 CSV。不能与联系人或别名重名。清空后保存可恢复为“本人”。</p>
          <label class="row line"><input v-model="autoAddContacts" type="checkbox" :disabled="saving || app.busy || app.stale || !!app.state.warning" />自动将新参与人加入联系人</label>
          <p class="muted">所有设备共用。只影响记账和导入时首次出现的姓名，不补录历史参与人。关闭后仍可查账和结算，也可在个人往来中手动加入联系人。</p>
          <div class="between line"><strong>外观</strong><div class="tabs"><button v-for="t in themes" :key="t.id" :class="{active:app.theme===t.id}" @click="app.theme=t.id">{{t.name}}</button></div></div>
          <div class="between line"><strong>选人列表</strong><div class="tabs"><button v-for="c in layouts" :key="c.id" :class="{active:app.columns===c.id}" @click="app.columns=c.id">{{c.name}}</button></div></div>
          <div class="preview" :class="{two:app.columns==='2',three:app.columns==='3'}"><span>{{ newName }}</span><span>参与</span><span>(free)</span></div>
          <p class="muted">外观和选人栏数在当前浏览器即时生效，不影响分摊顺序。</p>
          <label class="between line">账本时区<select v-model="policy.timezone"><option v-for="z in zones" :key="z">{{z}}</option></select></label>
          <p class="muted">时区由所有设备共用，决定今天和备份日期。不会修改历史账目日期。</p>
        </template>
        <template v-if="section===2">
          <h2>自动备份</h2>
          <label class="row line"><input type="checkbox" v-model="policy.daily" />每日首次变更前自动备份</label>
          <label class="between">每日备份保留天数<input type="number" min="1" max="3650" v-model.number="policy.retention" /></label>
          <p class="muted">无修改时不生成快照。导入、本人或联系人改名和恢复等操作会单独备份，不受每日开关影响。</p>
          <div class="between line"><span>最近备份：{{app.state.backups.length?new Date(app.state.backups[0].created).toLocaleString():'暂无'}}</span><button class="link" @click="app.go({page:'data'})">历史备份 ›</button></div>
        </template>
        <button v-if="(policyChanged || contactsChanged) && !rotating" class="primary" @click="save" :disabled="saving || (contactsChanged && (app.busy || app.stale || !!app.state.warning))">保存设置</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings{display:grid;grid-template-columns:200px minmax(0,1fr);gap:24px;align-items:start}.line{border-top:1px solid var(--line);padding-top:16px}.between select,.between input{width:auto;max-width:100%}.preview{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;max-width:380px}.preview.two{grid-template-columns:repeat(2,1fr)}.preview span{text-align:center;border-radius:9px;padding:14px 0;color:var(--warn);background:var(--warm)}.preview span:last-child{color:var(--accent);background:var(--soft)}
.rename { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 10px; }
.preview span { overflow-wrap: anywhere; }
@media(min-width:800px){.settings aside{flex-direction:column;align-items:stretch}.settings aside button{text-align:left}}
@media(max-width:799px){.settings{grid-template-columns:minmax(0,1fr);gap:14px}}
@media(max-width:375px){.preview:not(.three){grid-template-columns:repeat(2,1fr)}}
</style>
