<script setup lang="ts">
import { computed, watch } from 'vue'
const props = defineProps<{ count: number; size: number; label: string }>()
const page = defineModel<number>({ required: true })
const pages = computed(() => Math.max(1, Math.ceil(props.count / props.size)))
watch(pages, n => { if (page.value > n) page.value = n }, { immediate: true })
</script>

<template>
  <nav v-if="pages > 1" class="row pager" :aria-label="label">
    <button type="button" :disabled="page <= 1" @click="page--">上一页</button>
    <span>{{ page }} / {{ pages }} 页 · 共 {{ count }} 项</span>
    <button type="button" :disabled="page >= pages" @click="page++">下一页</button>
  </nav>
</template>

<style scoped>
.pager { justify-content: flex-end; font-size: .9rem; }
</style>
