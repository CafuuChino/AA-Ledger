<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { ask, notify, useLedger } from './app.ts'
import Login from './Login.vue'
import Brand from './Brand.vue'
import type { Page } from '../shared/types.ts'

const app = useLedger()
const loaded = ref(false)
const loadError = ref('')
const more = ref(false)
const showTop = ref(false)
function updateTopButton() {
  showTop.value = window.scrollY > window.innerHeight
}
function scrollToTop() {
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
}
const panels = {
  record: defineAsyncComponent(() => import('./Record.vue')),
  ledger: defineAsyncComponent(() => import('./Ledger.vue')),
  contacts: defineAsyncComponent(() => import('./Contacts.vue')),
  settle: defineAsyncComponent(() => import('./Settlement.vue')),
  data: defineAsyncComponent(() => import('./Data.vue')),
  settings: defineAsyncComponent(() => import('./Settings.vue')),
}
const nav: { page: Page; label: string; icon: string }[] = [
  { page: 'record', label: '记账', icon: 'M5 20h14M4 15l1 4 4-1L20 7l-4-4L4 15zm9-9 4 4' },
  { page: 'ledger', label: '账目', icon: 'M5 3h14v18l-3-2-4 2-4-2-3 2V3zm4 5h6m-6 5h4' },
  { page: 'contacts', label: '联系人', icon: 'M16 20v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M13 7a3.5 3.5 0 1 0-7 0 3.5 3.5 0 0 0 7 0M17 4q6 3 0 7m1 3q4 1 3 6' },
  { page: 'settle', label: '结算', icon: 'M3 8h17l-5-5m6 13H4l5 5' },
  { page: 'data', label: '数据管理', icon: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6m-16 6a8 3 0 0 0 16 0' },
  { page: 'settings', label: '设置', icon: 'M3 7h8m4 0h6M3 17h3m5 0h10M15 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M10 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0' },
]
const secondary = computed(() => ['settings', 'data'].includes(app.target.page))
function select(page: Page) {
  more.value = false
  if (page !== app.target.page) app.go({ page })
}
async function logout() {
  if (!await ask('退出当前登录？', '未保存的草稿会被清除。', '退出')) return
  try { await app.logout() } catch (error) { notify(error) }
}
onMounted(async () => {
  updateTopButton()
  window.addEventListener('scroll', updateTopButton, { passive: true })
  window.addEventListener('resize', updateTopButton)
  try { await app.resume() } catch (error) {
    if (error instanceof Error && error.message !== '会话已过期，请重新登录') loadError.value = error.message
  } finally { loaded.value = true }
})
onUnmounted(() => {
  window.removeEventListener('scroll', updateTopButton)
  window.removeEventListener('resize', updateTopButton)
})
watch(() => app.locked, value => {
  document.body.classList.toggle('locked', value)
  if (value) more.value = false
}, { immediate: true })
</script>

<template>
  <div v-if="!loaded" class="loading">正在打开账本…</div>
  <Login v-if="loaded && app.locked" :error="loadError" />
  <div v-if="app.ready" v-show="!app.locked" class="workspace">
    <header class="appbar">
      <div class="bar-content">
        <Brand />
        <nav aria-label="主导航">
          <button v-for="item in nav" :key="item.page" :class="{ active: item.page === app.target.page, secondary: ['data','settings'].includes(item.page) }" @click="select(item.page)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon" /></svg>{{ item.label }}
          </button>
          <button class="more-btn" :class="{active:secondary || more}" @click="more = !more">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.2m6.8 0h.2m6.8 0h.2" stroke-width="3.5" /></svg>更多
          </button>
        </nav>
        <button class="exit-btn link" @click="logout">退出登录</button>
      </div>
    </header>
    <button v-if="showTop && !more" type="button" class="back-top" aria-label="一键返回顶部" title="一键返回顶部" @click="scrollToTop">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14M5 14l7-7 7 7M12 7v14" /></svg>
    </button>
    <div v-if="more" class="more-overlay" @click.self="more = false">
      <div class="panel stack more-sheet"><strong>更多</strong>
        <button @click="select('data')">数据管理</button><button @click="select('settings')">系统设置</button>
        <button class="danger" @click="more = false; logout()">退出登录</button>
      </div>
    </div>
    <main class="content">
      <div v-if="app.stale || app.state.warning" class="between alert" role="alert">
        {{ app.stale ? '账本已变化，请保留需要的草稿内容后刷新。' : app.state.warning }}
        <button v-if="app.stale" @click="app.refresh().then(() => app.go({page:app.target.page})).catch(notify)">刷新并丢弃草稿</button>
        <button v-else-if="app.target.page !== 'data'" @click="select('data')">检查数据</button>
      </div>
      <component :is="panels[app.target.page]" :key="app.navId" :target="app.target" />
    </main>
  </div>
</template>
