<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { Contact } from '../shared/types.ts'
import { matches } from './utils.ts'
import { byDirectory, directoryGroups, useGroupFolds } from './peopleView.ts'

const props = defineProps<{ contacts: Contact[]; groups: string[]; label: string; empty: string; clearable?: boolean }>()
const selected = defineModel<string>({ required: true })
const search = ref(''), menu = ref<HTMLDetailsElement>(), input = ref<HTMLInputElement>(), open = ref(false)
const { collapsed, toggleGroup } = useGroupFolds()
const term = computed(() => search.value.trim())
const sections = computed(() => directoryGroups(props.groups, props.contacts)
  .filter(([, people]) => people.length)
  .map(([group, people]) => ({ group, people: people.sort(byDirectory) })))
const results = computed(() => {
  if (!term.value) return sections.value
  return sections.value.map(({ group, people }) => ({
    group, people: people.filter(c => matches(c, term.value)),
  })).filter(section => section.people.length)
})
function choose(name: string) {
  selected.value = name
  search.value = ''
  if (menu.value) { menu.value.open = false; menu.value.querySelector('summary')?.focus() }
}
async function onToggle() {
  open.value = !!menu.value?.open
  if (open.value) { await nextTick(); input.value?.focus({ preventScroll: true }) }
  else search.value = ''
}
</script>

<template>
  <details ref="menu" class="contact-choice" @toggle="onToggle">
    <summary :class="{ prompt: !selected && !clearable }">{{ label }}：<strong>{{ selected || empty }}</strong></summary>
    <div v-if="open" class="choice-body">
      <input ref="input" v-model="search" type="search" :aria-label="`搜索${label}`" placeholder="姓名、别名或拼音首字母" @keydown.enter.prevent>
      <div class="choices" role="group" :aria-label="label">
        <button v-if="clearable" type="button" :aria-pressed="!selected" @click="choose('')">{{ empty }}</button>
        <template v-for="{ group, people } in results" :key="group">
          <button type="button" class="group-heading" :aria-expanded="Boolean(term) || !collapsed.has(group)" :disabled="Boolean(term)" @click="toggleGroup(group)">
            <strong class="fold-title">{{ group || '未分组' }}</strong><span>{{ term ? '匹配 ' : '' }}{{ people.length }} 人</span>
          </button>
          <div v-if="term || !collapsed.has(group)" class="members" role="group" :aria-label="group || '未分组'">
            <button v-for="contact in people" :key="contact.name" type="button" :aria-pressed="selected === contact.name" @click="choose(contact.name)">{{ contact.name }}</button>
          </div>
        </template>
        <span v-if="!results.length" class="muted">{{ term ? '没有匹配的参与人' : '暂无可选参与人' }}</span>
      </div>
    </div>
  </details>
</template>

<style scoped>
.contact-choice { min-width: 0; }
summary { cursor: pointer; overflow-wrap: anywhere; padding: .35rem 0; }
.prompt { padding: .75rem; color: var(--accent); background: var(--soft); border: 1px solid var(--accent); border-radius: 10px; }
.prompt strong { font-size: 1.1rem; font-weight: 700; }
.choice-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: .55rem; padding-block: .45rem; }
.choices { display: grid; grid-template-columns: minmax(0, 1fr); gap: .55rem; overflow: auto; max-height: min(45dvh, 22rem); padding: .2rem; }
.members { display: flex; gap: .35rem; flex-wrap: wrap; }
.choices button { overflow-wrap: anywhere; max-width: 100%; }
.choices button[aria-pressed=true] { background: var(--soft); border-color: var(--accent); color: var(--accent); }
</style>
