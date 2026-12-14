<script setup lang="ts">
import { watch } from 'vue'
import { useListDrag } from './useListDrag.ts'

const props = defineProps<{ items: string[]; disabled?: boolean; label: string }>()
const emit = defineEmits<{ reorder: [names: string[]] }>()
const { host, from, over, begin, stop } = useListDrag(move)

function move(source: number, destination: number) {
  if (props.disabled || source === destination || source < 0 || destination < 0 || destination >= props.items.length) return
  const result = props.items.slice()
  result.splice(destination, 0, result.splice(source, 1)[0])
  emit('reorder', result)
}
watch(() => [props.items, props.disabled], stop)
</script>

<template>
  <ul ref="host" class="order-list" :aria-label="label">
    <li v-for="(name, index) in items" :key="name" :data-drop-index="index"
        :class="{ moving: index === from, 'insert-before': index === over && from !== null && over < from, 'insert-after': index === over && from !== null && over > from }">
      <button type="button" class="drag-grip" :disabled="disabled || items.length < 2" :aria-label="`调整 ${name} 的顺序，拖动或按上下方向键`" title="拖动排序；也可按上下方向键"
        @pointerdown="!disabled && items.length > 1 && begin($event, index)"
        @keydown.up.prevent="move(index, index - 1)" @keydown.down.prevent="move(index, index + 1)">⠿</button>
      <div class="item"><slot :item="name" :index="index" /></div>
      <div class="steps">
        <button type="button" :disabled="disabled || index === 0" :aria-label="`上移 ${name}`" title="上移" @click="move(index, index - 1)">↑</button>
        <button type="button" :disabled="disabled || index === items.length - 1" :aria-label="`下移 ${name}`" title="下移" @click="move(index, index + 1)">↓</button>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.order-list { margin: 0; padding: 0; list-style: none; }
li { display: flex; align-items: center; gap: .35rem; border-block: 2px solid transparent; border-bottom-color: var(--line); padding: .25rem 0; }
.item { min-width: 0; flex: 1; }
.moving { background: var(--soft); }
.insert-before { border-top-color: var(--accent); }
.insert-after { border-bottom-color: var(--accent); }
.steps { display: inline-flex; gap: .2rem; }
.steps button { min-width: 2rem; min-height: 2.5rem; padding: .2rem; color: var(--muted); background: transparent; }
@media (pointer: coarse) { .steps button { min-width: 2.5rem; min-height: 2.75rem; } }
</style>
