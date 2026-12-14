<script setup lang="ts">
import type { Contact } from '../shared/types.ts'

defineProps<{ contact: Contact; selected: boolean; disabled: boolean }>()
const emit = defineEmits<{ open: []; pin: [] }>()
</script>

<template>
  <div class="directory-row" :class="{ selected }">
    <button type="button" class="person" :aria-current="selected ? 'true' : undefined" @click="emit('open')">
      <strong>{{ contact.name }}</strong><small v-if="contact.longTerm" class="long-term">长期</small>
    </button>
    <button type="button" class="pin" :disabled="disabled" :aria-pressed="contact.pin !== null"
      :aria-label="`${contact.pin === null ? '置顶' : '取消置顶'} ${contact.name}`" :title="contact.pin === null ? '置顶' : '取消置顶'" @click="emit('pin')">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path transform="rotate(35 12 12)" d="M7 3h10v2l-1.5 1v5l3 3v1H5.5v-1l3-3V6L7 5ZM12 15v7" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.directory-row { display: flex; align-items: center; min-width: 0; border-radius: .5rem; }
.selected { background: var(--soft); }
.person, .pin { background: transparent; border: 0; min-height: 2.75rem; }
.person { flex: 1; min-width: 0; text-align: start; display: flex; align-items: center; flex-wrap: wrap; gap: .45rem; }
.person strong { overflow-wrap: anywhere; }
.pin { display: grid; place-items: center; color: var(--muted); min-width: 2.75rem; padding: .25rem; }
.pin svg { width: 1.35rem; height: 1.35rem; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linejoin: round; stroke-linecap: round; }
.pin[aria-pressed=true], .long-term { color: var(--warn); }
.pin[aria-pressed=true] svg { fill: currentColor; }
.long-term { background: var(--warm); border-radius: 1em; padding: .1em .55em; }
</style>
