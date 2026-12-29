<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { History } from '../board/history'
import Icon from './Icon.vue'

const props = defineProps<{ history: History; canRestore: boolean }>()
const emit = defineEmits<{ show: [number | null]; restore: [number] }>()

const at = ref(props.history.length)
const playing = ref(false)
const time = new Intl.DateTimeFormat('uk', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const last = computed(() => props.history.changes[at.value - 1])
const caption = computed(() => (last.value ? `${time.format(new Date(last.value.at!))}, ${last.value.author}` : 'Чиста дошка'))
watch(at, (n) => emit('show', n))

let frame = 0
function play() {
  if (playing.value) return stop()
  if (at.value >= props.history.length) at.value = 0
  playing.value = true
  // Any board is replayed in 4 to 20 seconds.
  const perSecond = props.history.length / Math.min(20, Math.max(4, props.history.length / 25))
  const from = at.value
  const started = performance.now()
  const tick = (now: number) => {
    at.value = Math.min(props.history.length, from + Math.floor(((now - started) / 1000) * perSecond))
    if (at.value < props.history.length) frame = requestAnimationFrame(tick)
    else playing.value = false
  }
  frame = requestAnimationFrame(tick)
}
function stop() {
  cancelAnimationFrame(frame)
  playing.value = false
}
onMounted(() => emit('show', at.value))
onBeforeUnmount(stop)
</script>

<template>
  <section class="time" aria-label="Історія дошки">
    <button type="button" class="play" :aria-label="playing ? 'Пауза' : 'Відтворити'" @click="play"><Icon :name="playing ? 'pause' : 'play'" /></button>
    <div class="track">
      <p>{{ caption }}</p>
      <input v-model.number="at" type="range" min="0" :max="history.length" :aria-valuetext="caption" aria-label="Момент" @pointerdown="stop" @keydown="stop" />
    </div>
    <button v-if="canRestore" type="button" class="primary" :disabled="at === history.length" @click="$emit('restore', at)">Повернути цю</button>
    <button type="button" class="close" @click="$emit('show', null)">Закрити</button>
  </section>
</template>

<style scoped>
.time { position: absolute; left: 50%; bottom: 18px; translate: -50% 0; width: min(820px, calc(100vw - 16px)); display: flex; align-items: center; gap: 14px; padding: 12px 16px; border-radius: 12px; background: var(--tray); box-shadow: 0 0 0 1px var(--line), 0 5px 0 light-dark(#c3d0d6, #b98a55); }
.play { flex: none; display: grid; place-items: center; width: 46px; height: 46px; border-radius: 50%; background: var(--ink); color: var(--tray); }
.track { flex: 1; min-width: 0; }
.track p { font-size: 14px; color: var(--soft); font-variant-numeric: tabular-nums; }
input { width: 100%; height: 26px; margin: 0; accent-color: var(--accent); }
.close { padding: 10px; border-radius: 8px; }
.close:hover { background: var(--hover); }
@media (max-width: 640px) { .time { flex-wrap: wrap; } .track { flex-basis: 60%; } }
</style>
