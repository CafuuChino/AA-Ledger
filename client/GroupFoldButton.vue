<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ groups: string[] }>()
const collapsed = defineModel<Set<string>>({ required: true })
const allCollapsed = computed(() => props.groups.every(group => collapsed.value.has(group)))
function toggleAll() {
  if (allCollapsed.value) collapsed.value.clear()
  else collapsed.value = new Set(props.groups)
}
</script>

<template>
  <button type="button" class="link" @click="toggleAll">{{ allCollapsed ? '全部展开' : '全部折叠' }}</button>
</template>
