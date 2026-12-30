<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { drawBoard, drawPointer, drawShape } from '../board/draw'
import { alone, home, link, remember, visited } from '../memory'
import { story, STORY_SECONDS } from '../story'
import { dark, look, toggleTheme } from '../theme'
import Icon from './Icon.vue'

const canvas = useTemplateRef('canvas')
const words = useTemplateRef('words')
const boards = ref(visited())
const busy = ref(false)
const problem = ref('')
const date = new Intl.DateTimeFormat('uk', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

async function create() {
  busy.value = true
  problem.value = ''
  try {
    const answer = await fetch('/api/boards', { method: 'POST' })
    if (!answer.ok) throw new Error()
    const { id, key } = await answer.json()
    remember(id, key)
    location.href = link(id, key)
  } catch {
    busy.value = false
    problem.value = 'Не вдалося створити дошку. Перевірте зв’язок і спробуйте ще раз.'
  }
}

let frame = 0
onMounted(() => {
  const el = canvas.value!
  const ctx = el.getContext('2d')!
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  document.fonts?.load('20px Neucha', 'Дошка')
  const started = performance.now()
  const paint = (now: number) => {
    frame = requestAnimationFrame(paint)
    const ratio = Math.min(devicePixelRatio || 1, 2)
    const { clientWidth: w, clientHeight: h } = el
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
      el.width = Math.round(w * ratio)
      el.height = Math.round(h * ratio)
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    drawBoard(ctx, w, h, { x: 0, y: 0, zoom: 1 }, look.value)
    // On wide screens the picture is to the right of the words, on phones below.
    const wide = w > 900
    const zoom = wide ? Math.min((w * 0.56) / 760, (h - 120) / 600) : Math.min((w - 24) / 760, (h * 0.52) / 600)
    const [dx, dy] = wide ? [w - 760 * zoom - w * 0.03, (h - 600 * zoom) / 2 + 20] : [(w - 760 * zoom) / 2, Math.max(h * 0.52, words.value!.offsetHeight + 12)]
    const t = calm ? STORY_SECONDS - 3 : ((now - started) / 1000) % STORY_SECONDS
    const { shapes, people } = story(t)
    ctx.globalAlpha = Math.min(1, (STORY_SECONDS - t) / 0.8)
    ctx.setTransform(ratio * zoom, 0, 0, ratio * zoom, dx * ratio, dy * ratio)
    const doc = { get: (id: string) => shapes.find((s) => s.id === id) }
    for (const s of shapes) drawShape(ctx, s, doc, look.value)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    for (const p of people) drawPointer(ctx, dx + p.x * zoom, dy + p.y * zoom, p.name, p.hue, look.value)
    ctx.globalAlpha = 1
  }
  frame = requestAnimationFrame(paint)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <main>
    <canvas ref="canvas" aria-hidden="true"></canvas>
    <button type="button" class="theme" @click="toggleTheme"><Icon :name="dark ? 'sun' : 'moon'" />{{ dark ? 'Маркери' : 'Крейда' }}</button>
    <section ref="words">
      <h1>Дошка</h1>
      <p>Малюйте разом із ким завгодно. Якщо інтернет зникне, малюйте далі: коли він повернеться, зміни зійдуться самі.</p>
      <button type="button" class="primary" :disabled="busy" @click="create">Нова дошка</button>
      <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
      <nav v-if="boards.length" aria-label="Ваші дошки">
        <h2>Ваші дошки</h2>
        <ul>
          <li v-for="b in boards.slice(0, 4)" :key="b.id"><a :href="link(b.id, b.key)">{{ date.format(b.at) }}</a><span v-if="!b.key"> лише дивитися</span></li>
        </ul>
      </nav>
      <p v-if="alone" class="alone">Працює у вашому браузері, без сервера. Відкрийте дошку у двох вкладках і малюйте в обох.</p>
      <p class="links"><a v-if="alone" href="https://sp1ker2.github.io/" target="_top">Усі проєкти</a><a :href="`${home}docs/`">API</a><a href="https://github.com/Sp1ker2/doska">Як це зроблено</a></p>
    </section>
  </main>
</template>

<style scoped>
main { position: relative; min-height: 100dvh; overflow: hidden; }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
section { position: relative; width: min(500px, 40vw); padding: 0 0 0 max(5vw, 24px); min-height: 100dvh; display: flex; flex-direction: column; justify-content: center; align-items: start; }
h1 { font: clamp(76px, 9vw, 136px)/.9 Neucha, cursive; margin-bottom: 26px; }
p { font-size: 19px; margin-bottom: 28px; }
.primary { padding: 16px 28px; font-size: 18px; }
.problem { margin: 14px 0 0; font-size: 16px; color: var(--warn); }
nav { margin-top: 36px; }
h2 { font-size: 16px; font-weight: 600; }
li { font-size: 16px; padding: 3px 0; }
li span { color: var(--soft); }
a { color: inherit; text-underline-offset: 4px; }
.alone { margin: 28px 0 0; font-size: 16px; color: var(--soft); }
.links { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 24px 0 0; font-size: 16px; }
.alone + .links { margin-top: 8px; }
.theme { position: absolute; z-index: 1; right: 20px; top: 18px; display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-radius: 8px; font-weight: 500; }
.theme:hover { background: var(--hover); }
@media (max-width: 900px) {
  section { width: auto; min-height: 50dvh; padding: 64px 22px 0; justify-content: start; }
  main { padding-bottom: 50dvh; }
  h1 { margin-bottom: 14px; }
  p { font-size: 17px; margin-bottom: 18px; }
  nav { display: none; }
  .alone { margin-top: 16px; }
  .links { margin-top: 14px; }
}
</style>
