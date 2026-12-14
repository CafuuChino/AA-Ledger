<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { RequestError, useLedger } from './app.ts'
import Brand from './Brand.vue'

const props = defineProps<{error:string}>()
const app = useLedger()
const message = ref(props.error)
const token = ref('')
const reveal = ref(false)
const temporary = ref(false)
const waiting = ref(false)
const seconds = ref(0)
let countdown: number | undefined
onUnmounted(() => clearInterval(countdown))
async function paste() {
  try { token.value = (await navigator.clipboard.readText()).trim(); message.value = '' }
  catch { message.value = '无法读取剪贴板，请在输入框中手动粘贴。' }
}
async function submit() {
  if (!token.value.trim() || waiting.value || seconds.value) return
  waiting.value = true
  try { await app.resume(token.value.trim(), temporary.value) }
  catch (e) {
    message.value = e instanceof Error ? e.message : '登录失败'
    if (e instanceof RequestError && e.retry) {
      seconds.value = e.retry
      countdown = window.setInterval(() => {
        if (--seconds.value <= 0) { clearInterval(countdown); message.value = '' }
      }, 1000)
    }
  } finally { waiting.value = false }
}
</script>

<template>
  <main class="auth">
    <form class="login-card panel" @submit.prevent="submit">
      <Brand />
      <h1>{{ app.ready ? '重新登录' : '登录账本' }}</h1>
      <p class="muted">{{ app.ready ? '登录已过期。当前草稿仅保留在本页，验证后继续。' : '输入访问 Token，打开你的私人账本。' }}</p>
      <label for="owner-token">访问 Token</label>
      <div class="token-field">
        <input id="owner-token" v-model="token" :type="reveal ? 'text' : 'password'" autocapitalize="off" :spellcheck="false" autocomplete="current-password" placeholder="输入或粘贴 Token" :disabled="!!seconds" required />
        <button type="button" class="link" @click="token ? (reveal = !reveal) : paste()">{{ token ? reveal ? '隐藏' : '显示' : '粘贴' }}</button>
      </div>
      <p v-if="message" role="alert" class="failure">{{ message }}</p>
      <label class="row temporary"><input v-model="temporary" type="checkbox" />仅本次浏览器会话</label>
      <button class="primary enter" :disabled="!token.trim() || waiting || !!seconds">{{ seconds ? `${seconds} 秒后重试` : waiting ? '正在验证…' : app.ready ? '重新登录' : '登录账本' }}</button>
      <details><summary>找不到 Token？</summary><p class="muted">请检查密码管理器或首次安装时的记录。遗失时请联系服务器管理员在服务器上重置。</p></details>
      <footer>仅在自己的设备上登录。可在设置中退出其他设备。</footer>
    </form>
  </main>
</template>

<style scoped>
.auth{min-height:100dvh;display:grid;place-items:center;padding:20px;background:radial-gradient(ellipse at 14% 15%,var(--soft),transparent 53%),var(--bg)}
.login-card{width:min(100%,448px);padding:38px;border-radius:24px;box-shadow:0 15px 60px #17294a0b}
h1{margin:40px 0 10px;font-size:28px}.muted{margin-bottom:30px}.token-field{position:relative;margin-top:9px}.token-field input{padding-right:70px;min-height:52px}.token-field button{position:absolute;right:5px;top:6px}.temporary{margin:22px 0;font-weight:400}.enter{width:100%;min-height:50px;font-size:16px}.failure{color:var(--error);margin:12px 0 0}details{margin:21px 0;text-align:center}summary{cursor:pointer;color:var(--accent)}details p{margin-top:12px}footer{margin-top:32px;padding-top:20px;font-size:12px;border-top:1px solid var(--line);color:var(--muted);text-align:center}
@media(max-width:520px){.auth{padding:0;align-items:start;background:var(--surface)}.login-card{border:0;box-shadow:none;padding:40px 24px}h1{margin-top:60px}}
</style>
