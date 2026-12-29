<script setup lang="ts">
import type { Color, Size } from '../board/doc'
import type { Tool } from '../board/editor'
import { dark, look } from '../theme'
import Icon from './Icon.vue'

defineProps<{ tool: Tool; color: Color; size: Size; selected: number; filled: boolean; canUndo: boolean; canRedo: boolean }>()
defineEmits<{
  tool: [Tool]; color: [Color]; size: [Size]; fill: []; undo: []; redo: []; remove: []; copy: []; raise: [boolean]
}>()

const tools: [Tool, string, string][] = [
  ['select', 'Вибрати й рухати', 'V'], ['hand', 'Рухати дошку', 'H'], ['pen', 'Малювати', 'P'], ['rect', 'Прямокутник', 'R'],
  ['ellipse', 'Овал', 'O'], ['diamond', 'Ромб', 'D'], ['arrow', 'Стрілка', 'A'], ['note', 'Нотатка', 'N'], ['text', 'Текст', 'T'], ['eraser', 'Стерти', 'E'],
]
const colors: [Color, string][] = [['ink', 'Основний'], ['red', 'Червоний'], ['orange', 'Помаранчевий'], ['yellow', 'Жовтий'], ['green', 'Зелений'], ['blue', 'Синій'], ['violet', 'Фіолетовий']]
const sizes: [Size, string, number][] = [['s', 'Тонко', 5], ['m', 'Середньо', 9], ['l', 'Товсто', 14]]
</script>

<template>
  <div class="tray" role="toolbar" aria-label="Інструменти">
    <div v-if="selected" class="extra">
      <button type="button" title="Зафарбувати" aria-label="Зафарбувати" :aria-pressed="filled" @click="$emit('fill')"><Icon name="fill" /></button>
      <button type="button" title="На передній план" aria-label="На передній план" @click="$emit('raise', true)"><Icon name="up" /></button>
      <button type="button" title="На задній план" aria-label="На задній план" @click="$emit('raise', false)"><Icon name="down" /></button>
      <button type="button" title="Дублювати фігуру" aria-label="Дублювати фігуру" @click="$emit('copy')"><Icon name="copy" /></button>
      <button type="button" title="Видалити" aria-label="Видалити" @click="$emit('remove')"><Icon name="trash" /></button>
    </div>
    <div class="row">
      <button v-for="[id, title, key] in tools" :key="id" type="button" :title="`${title} (${key})`" :aria-label="title" :aria-pressed="tool === id" @click="$emit('tool', id)"><Icon :name="id" /></button>
      <span class="gap"></span>
      <button type="button" title="Скасувати (Ctrl+Z)" aria-label="Скасувати" :disabled="!canUndo" @click="$emit('undo')"><Icon name="undo" /></button>
      <button type="button" title="Повернути (Ctrl+Shift+Z)" aria-label="Повернути" :disabled="!canRedo" @click="$emit('redo')"><Icon name="redo" /></button>
      <span class="gap"></span>
      <button v-for="[id, title, r] in sizes" :key="id" type="button" :title="title" :aria-label="title" :aria-pressed="size === id" @click="$emit('size', id)"><i :style="{ width: r + 'px', height: r + 'px' }"></i></button>
      <span class="gap"></span>
      <!-- Markers by day, chalk by night, standing in the tray. -->
      <button v-for="[id, title] in colors" :key="id" class="color" type="button" :title="title" :aria-label="title" :aria-pressed="color === id" @click="$emit('color', id)">
        <svg viewBox="0 0 24 54" width="24" height="54" aria-hidden="true">
          <template v-if="dark"><path d="M5 8c1-3 5-4 7-3s6 0 7 3v46H5z" :fill="look.colors[id]" /><path d="M5 26h14v28H5z" fill="#0005" /></template>
          <template v-else><path d="M9 9l2-7h3l1 7z" :fill="look.colors[id]" /><path d="M7 9h10v8H7z" fill="#aab6bc" /><path d="M5 17h14v37H5z" :fill="look.colors[id]" /><path d="M7.500 20h3v34h-3z" fill="#fff5" /></template>
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.tray { position: absolute; left: 50%; bottom: max(14px, env(safe-area-inset-bottom)); translate: -50% 0; width: max-content; max-width: calc(100vw - 16px); display: grid; justify-items: center; gap: 8px; pointer-events: none; }
.row, .extra { display: flex; align-items: center; max-width: 100%; padding: 5px 8px; border-radius: 12px; background: var(--tray); box-shadow: 0 0 0 1px var(--line), 0 5px 0 light-dark(#c3d0d6, #b98a55); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; pointer-events: auto; }
.extra { box-shadow: 0 0 0 1px var(--line); }
button { flex: none; display: grid; place-items: center; width: 42px; height: 42px; border-radius: 8px; }
button:hover:not(:disabled) { background: var(--hover); }
button[aria-pressed='true'] { background: var(--ink); color: var(--tray); }
.gap { flex: none; width: 1px; height: 26px; margin: 0 6px; background: var(--line); }
i { border-radius: 50%; background: currentColor; }
.color { width: 32px; align-items: start; overflow: hidden; }
.color svg { translate: 0 12px; transition: translate .15s; }
.color:hover svg { translate: 0 7px; }
.color:hover:not(:disabled), .color[aria-pressed='true'] { background: none; }
.color[aria-pressed='true'] svg { translate: 0 1px; }
@media (prefers-reduced-motion: no-preference) {
  .row { animation: slide .55s cubic-bezier(.3, 1.4, .5, 1) backwards; }
  .extra { animation: slide .25s cubic-bezier(.3, 1.4, .5, 1); }
  button:active:not(:disabled) :deep(svg) { scale: .85; }
}
@keyframes slide { from { transform: translateY(110px); } }
@media (max-width: 780px) { .row { justify-content: start; } button { width: 40px; } }
@media (prefers-reduced-motion: reduce) { .color svg { transition: none; } }
</style>
