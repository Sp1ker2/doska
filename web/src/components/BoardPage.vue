<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { Color, Shape, Size } from '../board/doc'
import { font, textLayout } from '../board/draw'
import { bounds } from '../board/geometry'
import { BadFile, MAX_FILE, pack, unpack } from '../board/file'
import { Editor, type Tool } from '../board/editor'
import { History } from '../board/history'
import { Sync, type Status } from '../board/sync'
import { alone, forget, home, link, me, moveSecret, remember, visited } from '../memory'
import { dark, look, toggleTheme } from '../theme'
import Icon from './Icon.vue'
import TimeMachine from './TimeMachine.vue'
import Tray from './Tray.vue'

const props = defineProps<{ id: string }>()
// The key is after "#", so browsers never send it in an address.
const key = ref(location.hash.slice(1) || visited().find((b) => b.id === props.id)?.key || '')

const canvas = useTemplateRef('canvas')
const input = useTemplateRef('input')
const share = useTemplateRef('share')
const keep = useTemplateRef('keep')
const chooser = useTemplateRef('chooser')
const ui = reactive({
  tool: 'select' as Tool, color: 'ink' as Color, size: 's' as Size, zoom: 100, selected: 0, filled: false, canUndo: false, canRedo: false, empty: true,
  people: [] as { id: string; name: string; hue: number }[],
})
const status = ref<Status>('connecting')
const unsent = ref(0)
const canDraw = ref(false)
const known = ref(false) // the server has told us what we may do
const notice = ref('')
const history = shallowRef<History | null>(null)
const editing = ref<{ id: string; style: Record<string, string> } | null>(null)
const copied = ref('')

let editor: Editor
let placed = false
const sync = new Sync(props.id, key.value, { ...me }, {
  changed: () => {
    if (!placed && sync.doc.list().length) {
      placed = true
      editor.fit()
    }
    editor.redraw()
    update()
  },
  status: (s, n) => ([status.value, unsent.value] = [s, n]),
  canDraw: (yes, owner) => {
    mine.value ||= owner
    canDraw.value = editor.canDraw = yes
    known.value = true
    if (yes || visited().some((b) => b.id === props.id)) remember(props.id, yes ? key.value : '')
  },
  here: (p) => editor.meet(p),
  gone: (id) => editor.part(id),
})

function update() {
  const chosen = editor.selected()
  Object.assign(ui, {
    tool: editor.tool, color: chosen[0]?.color ?? editor.color, size: chosen[0]?.size ?? editor.size, zoom: Math.round(editor.camera.zoom * 100),
    selected: chosen.length, filled: chosen.some((s) => s.filled), canUndo: editor.undo.canUndo, canRedo: editor.undo.canRedo,
    empty: !sync.doc.list().length, people: [...editor.people.values()].map(({ id, name, hue }) => ({ id, name, hue })),
  })
  placeInput()
}

onMounted(async () => {
  editor = new Editor(canvas.value!, {
    doc: sync.doc, actor: sync.actor, change: (shape, set) => {
      placed = true // the view must not jump while one is drawing
      sync.change(shape, set)
    }, here: (at) => sync.here(at), updated: update, edit,
  }, look.value)
  // Known before the answer of the server, so one can draw without a connection.
  canDraw.value = editor.canDraw = !!key.value
  void moveSecret(props.id).then((yes) => (mine.value ||= yes))
  await sync.start()
  if (import.meta.env.DEV) Object.assign(window, { editor, sync })
})
// Only in the version without a server: there the wire can be pulled out by a button.
const wire = ref<{ on: boolean; plug(on: boolean): void } | null>(null)
if (import.meta.env.MODE === 'browser') void import('../browser/server').then(({ connected, plug }) => (wire.value = reactive({ on: connected, plug })))
const beat = setInterval(() => editor?.beat(), 5000)
onBeforeUnmount(() => {
  clearInterval(beat)
  removeEventListener('hashchange', newLink)
  editor.destroy()
  sync.close()
})
watch(look, (l) => editor.setLook(l))

// --- text

function edit(s: Shape) {
  finish()
  editor.undo.begin()
  editor.editing = s.id
  editing.value = { id: s.id, style: {} }
  placeInput()
  nextTick(() => {
    input.value!.value = s.text ?? ''
    input.value!.focus()
    input.value!.select()
  })
}
function placeInput() {
  if (!editing.value) return
  const s = sync.doc.get(editing.value.id)
  if (!s) return finish() // erased by somebody
  const b = bounds(s, sync.doc)
  const { zoom } = editor.camera
  const [x, y] = editor.toScreen([b.x, b.y])
  const { pad, size, height } = textLayout(canvas.value!.getContext('2d')!, s, b)
  const free = s.kind === 'text'
  editing.value.style = {
    left: `${x}px`, top: `${y}px`, width: `${b.w * zoom}px`, height: `${Math.max(b.h, height + 8) * zoom}px`, font: font(size * zoom), lineHeight: '1.12',
    padding: `${free ? 0 : Math.max(4, (b.h - Math.max(height, size * 1.12)) / 2) * zoom}px ${pad * zoom}px 0`, textAlign: free ? 'left' : 'center',
    color: s.kind === 'note' ? look.value.noteInk : look.value.colors[s.color ?? 'ink'],
  }
}
function typed() {
  editor.undo.set(editing.value!.id, { text: input.value!.value.slice(0, 2000) })
}
function finish() {
  if (!editing.value) return
  const s = sync.doc.get(editing.value.id)
  editing.value = null
  editor.editing = null
  if (s?.kind === 'text') {
    if (!s.text?.trim()) editor.undo.set(s.id, { gone: true })
    else editor.undo.set(s.id, { h: Math.round(textLayout(canvas.value!.getContext('2d')!, s, bounds(s, sync.doc)).height) })
  }
  editor.undo.end()
  editor.redraw()
  update()
}

// --- actions

async function inviteGuests() {
  notice.value = ''
  const box = editor.content()
  const { x, y, w } = editor.view()
  // To the right of everything that is already there.
  const place = box ? { x: box.x + box.w + 160, y: box.y } : { x: x + Math.max(60, w / 2 - 480), y: y + 90 }
  try {
    const answer = await fetch(`/api/boards/${props.id}/guests`, { method: 'POST', body: JSON.stringify({ key: key.value, X: Math.round(place.x), Y: Math.round(place.y) }) })
    if (answer.status === 409) notice.value = 'Гості вже малюють'
    else if (!answer.ok) throw new Error()
    else {
      placed = true
      editor.fit({ x: place.x - 60, y: place.y - 90, w: 1000, h: 640 })
    }
  } catch {
    notice.value = 'Гості не прийшли. Спробуйте ще раз, коли з’явиться зв’язок.'
  }
}
async function openHistory() {
  finish()
  notice.value = ''
  try {
    history.value = await History.load(props.id)
  } catch {
    notice.value = 'Історія не завантажилася. Спробуйте ще раз, коли з’явиться зв’язок.'
  }
}
function showPast(count: number | null) {
  editor.past = count === null || !history.value ? null : history.value.at(count)
  editor.selection.clear()
  if (count === null) history.value = null
  editor.redraw()
  update()
}
function restore(count: number) {
  const past = history.value!.at(count)
  showPast(null)
  editor.restore(past)
}
function download(blob: Blob | null, name: string) {
  if (!blob) return
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
const savePicture = async () => download(await editor.export(), 'doska.png')
const saveLines = async () => download(await editor.exportLines(), 'doska.svg')
const saveFile = () => download(new Blob([pack(sync.doc)], { type: 'application/json' }), 'doska.json')

const wrongFile = ref('')
async function openFile(file?: File | null) {
  wrongFile.value = ''
  if (!file || !canDraw.value || history.value) return
  try {
    if (file.size > MAX_FILE) throw new BadFile('Файл завеликий.')
    const shapes = unpack(await file.text())
    if (!shapes.length) throw new BadFile('У файлі порожня дошка.')
    finish()
    placed = true
    editor.insert(shapes)
    keep.value!.close()
  } catch (e) {
    wrongFile.value = e instanceof BadFile ? e.message : 'Не вдалося прочитати файл.'
    if (!keep.value!.open) keep.value!.showModal()
  } finally {
    chooser.value!.value = '' // the same file can be chosen again
  }
}
const links = computed(() => [
  { name: 'Малювати разом', url: location.origin + link(props.id, key.value) },
  { name: 'Лише дивитися', url: location.origin + link(props.id) },
].slice(canDraw.value && key.value ? 0 : 1))
// Only whoever made the board, and only in the browser where it was made.
const mine = ref(false)
const change = ref<'' | 'ask' | 'busy' | 'done' | 'failed'>('')
async function changeKey() {
  change.value = 'busy'
  try {
    const answer = await fetch(`/api/boards/${props.id}/key`, { method: 'POST' })
    if (!answer.ok) throw new Error()
    key.value = (await answer.json()).key
    remember(props.id, key.value)
    window.history.replaceState(null, '', link(props.id, key.value))
    sync.useKey(key.value)
    change.value = 'done'
  } catch {
    change.value = 'failed'
  }
}
/** A new link to the board that is already open: the browser does not load the page again. */
function newLink() {
  if (!location.hash.slice(1)) return
  key.value = location.hash.slice(1)
  sync.useKey(key.value)
}
addEventListener('hashchange', newLink)
async function copy(url: string) {
  try {
    await navigator.clipboard.writeText(url)
    copied.value = url
  } catch {
    copied.value = ''
  }
}
function renamed(e: Event) {
  me.name = (e.target as HTMLInputElement).value.trim().slice(0, 24) || me.name
  sync.rename({ ...me })
}

const statusText = computed(() => {
  if (known.value && !canDraw.value && status.value === 'online') return unsent.value ? 'Не надіслано' : 'Лише перегляд'
  switch (status.value) {
    case 'online': return unsent.value ? 'Зберігаємо…' : 'Збережено'
    case 'connecting': return 'З’єднуємося…'
    default: return unsent.value ? 'Немає зв’язку. Малюйте, усе надішлеться потім' : 'Немає зв’язку. Можна малювати далі'
  }
})
const trouble = computed(() => ({
  missing: ['Такої дошки немає', 'Перевірте посилання: можливо, його скопійовано не повністю.'],
  full: ['На дошці немає місця', 'Тут уже забагато людей або малюнків. Створіть нову дошку.'],
  refused: ['Дошку довелося зупинити', 'Останні зміни не вдалося зберегти. Оновіть сторінку.'],
}[status.value as string]))
watch(status, (s) => s === 'missing' && forget(props.id))
</script>

<template>
  <main @dragover.prevent @drop.prevent="openFile($event.dataTransfer?.files[0])">
    <h1 class="sr">Дошка</h1>
    <canvas ref="canvas" aria-label="Дошка для малювання"></canvas>
    <textarea v-if="editing" ref="input" :style="editing.style" aria-label="Текст фігури" maxlength="2000" spellcheck="false"
      @input="typed" @blur="finish" @keydown.esc.stop="finish"></textarea>

    <header>
      <div class="side">
        <a class="home" :href="home">Дошка</a>
        <p class="status" :class="{ off: status === 'offline' }" role="status">{{ statusText }}</p>
      </div>
      <div class="side">
        <ul class="people" aria-label="Хто тут">
          <li v-for="p in ui.people.slice(0, 5)" :key="p.id" :title="p.name" :style="{ '--hue': p.hue }">{{ p.name.split(' ').at(-1)![0] }}</li>
          <li v-if="ui.people.length > 5" class="more">+{{ ui.people.length - 5 }}</li>
          <li class="me" :title="`${me.name}, це ви`" :style="{ '--hue': me.hue }">{{ me.name[0] }}</li>
        </ul>
        <button v-if="wire" type="button" class="quiet wide" @click="wire.plug(!wire.on)">{{ wire.on ? 'Вимкнути зв’язок' : 'Увімкнути зв’язок' }}</button>
        <button type="button" class="quiet wide" @click="openHistory">Історія</button>
        <button type="button" class="quiet wide" @click="keep!.showModal()">Зберегти</button>
        <button type="button" class="quiet icon" :aria-label="dark ? 'Маркерна дошка' : 'Крейдяна дошка'" :title="dark ? 'Маркерна дошка' : 'Крейдяна дошка'" @click="toggleTheme"><Icon :name="dark ? 'sun' : 'moon'" /></button>
        <button type="button" class="primary" @click="share!.showModal()">Поділитися</button>
      </div>
    </header>

    <section v-if="trouble" class="middle card">
      <h2>{{ trouble[0] }}</h2>
      <p>{{ trouble[1] }}</p>
      <a class="primary" :href="home">На головну</a>
    </section>
    <section v-else-if="ui.empty && canDraw && !history && !editing" class="middle hint">
      <h2>Чиста дошка</h2>
      <p>Візьміть крейду внизу й малюйте. Або подивіться, як це виглядає разом.</p>
      <button type="button" class="primary" @click="inviteGuests">Покликати гостей</button>
    </section>

    <TimeMachine v-if="history" :history="history" :can-restore="canDraw" @show="showPast" @restore="restore" />
    <template v-else-if="!trouble">
      <Tray v-if="canDraw" v-bind="ui" @tool="editor.setTool($event)" @color="editor.style({ color: $event })" @size="editor.style({ size: $event })"
        @fill="editor.style({ filled: !ui.filled })" @undo="editor.undo.undo(), update()" @redo="editor.undo.redo(), update()"
        @remove="editor.remove()" @copy="editor.duplicate()" @raise="editor.reorder($event)" />
      <p v-else-if="known" class="watching">{{ unsent ? 'Посилання для малювання змінили. Останні зміни бачите тільки ви: відкрийте нове посилання, і вони надішлються.' : 'Ви лише дивитеся. Щоб малювати, потрібне інше посилання.' }}</p>
      <div class="corner">
        <button v-if="canDraw && !ui.empty" type="button" class="quiet" @click="inviteGuests">Покликати гостей</button>
        <button type="button" class="quiet zoom" title="Показати все (Ctrl+0)" @click="editor.fit()">{{ ui.zoom }}%</button>
      </div>
    </template>
    <p v-if="notice" class="notice" role="alert">{{ notice }}</p>

    <dialog ref="share" @click.self="share!.close()" @close="copied = change = ''">
      <h2>Поділитися дошкою</h2>
      <p v-if="alone" class="alone">Ця версія працює без сервера, тому дошка живе лише у вашому браузері. Відкрийте посилання в іншій вкладці: це буде друга людина.</p>
      <div v-for="l in links" :key="l.name" class="link">
        <label :for="l.name">{{ l.name }}</label>
        <input :id="l.name" readonly :value="l.url" @focus="($event.target as HTMLInputElement).select()" />
        <button type="button" class="primary" @click="copy(l.url)">{{ copied === l.url ? 'Готово' : 'Копіювати' }}</button>
      </div>
      <div v-if="mine" class="access" aria-live="polite">
        <template v-if="change === 'ask'">
          <p>Усі, хто має старе посилання, зможуть лише дивитися. Малюнки залишаться.</p>
          <button type="button" class="primary" @click="changeKey">Змінити посилання</button>
          <button type="button" class="quiet" @click="change = ''">Скасувати</button>
        </template>
        <p v-else-if="change === 'done'">Готово: старе посилання більше не дає малювати. Нове вже вгорі.</p>
        <template v-else>
          <p v-if="change === 'failed'" role="alert">Посилання не змінилося. Перевірте зв’язок і спробуйте ще раз.</p>
          <button type="button" class="quiet" :disabled="change === 'busy'" @click="change = 'ask'">Змінити посилання для малювання</button>
        </template>
      </div>
      <div class="link">
        <label for="name">Як вас підписати</label>
        <input id="name" :value="me.name" maxlength="24" @change="renamed" />
      </div>
      <button v-if="wire" type="button" class="quiet narrow" @click="wire.plug(!wire.on), share!.close()">{{ wire.on ? 'Вимкнути зв’язок' : 'Увімкнути зв’язок' }}</button>
      <button type="button" class="quiet narrow" @click="share!.close(), openHistory()">Історія</button>
      <button type="button" class="quiet narrow" @click="share!.close(), keep!.showModal()">Зберегти</button>
      <button type="button" class="quiet" @click="share!.close()">Закрити</button>
    </dialog>

    <dialog ref="keep" aria-labelledby="keep" @click.self="keep!.close()" @close="wrongFile = ''">
      <h2 id="keep">Зберегти дошку</h2>
      <ul class="files">
        <li><p>Щоб показати або надрукувати</p><button type="button" class="primary" :disabled="ui.empty" @click="savePicture">Картинка</button></li>
        <li><p>Щоб збільшити або доопрацювати у Figma</p><button type="button" class="primary" :disabled="ui.empty" @click="saveLines">Креслення SVG</button></li>
        <li><p>Щоб відкрити згодом або на іншій дошці</p><button type="button" class="primary" :disabled="ui.empty" @click="saveFile">Файл дошки</button></li>
        <li v-if="canDraw"><p>Малюнки з файлу стануть поруч із вашими</p><button type="button" class="primary" @click="chooser!.click()">Відкрити файл</button></li>
      </ul>
      <input ref="chooser" type="file" accept=".json,application/json" hidden aria-label="Файл дошки" @change="openFile(($event.target as HTMLInputElement).files?.[0])" />
      <p v-if="wrongFile" class="wrong" role="alert">{{ wrongFile }}</p>
      <button type="button" class="quiet" @click="keep!.close()">Закрити</button>
    </dialog>
  </main>
</template>

<style scoped>
main { position: fixed; inset: 0; overflow: hidden; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; }
textarea { position: absolute; margin: 0; border: 0; outline: none; background: none; resize: none; overflow: hidden; caret-color: var(--accent); }
header { position: absolute; inset: 0 0 auto; display: flex; justify-content: space-between; gap: 12px; padding: 14px 16px; pointer-events: none; }
.side { display: flex; align-items: center; gap: 6px; }
.side > *, .corner > * { pointer-events: auto; }
.home { font: 30px/1 Neucha, cursive; color: var(--ink); text-decoration: none; margin-right: 10px; }
.status { font-size: 14px; color: var(--soft); }
.off { color: var(--warn); font-weight: 550; }
.quiet { padding: 10px 14px; border-radius: 8px; font-weight: 500; }
.quiet:hover { background: var(--hover); }
.icon { padding: 10px; line-height: 0; }
.people { display: flex; margin-right: 8px; }
.people li { width: 34px; height: 34px; margin-left: -7px; display: grid; place-items: center; border: 2px solid var(--board); border-radius: 50%; background: light-dark(hsl(var(--hue) 72% 32%), hsl(var(--hue) 85% 76%)); color: light-dark(#fff, #1b2624); font-size: 15px; font-weight: 650; }
.people .more { background: var(--soft); color: var(--board); font-size: 13px; }
.middle { position: absolute; left: 50%; top: 42%; translate: -50% -50%; width: min(420px, calc(100vw - 40px)); text-align: center; display: grid; justify-items: center; gap: 10px; }
.middle h2 { font: 44px/1.1 Neucha, cursive; }
.middle p { color: var(--soft); margin-bottom: 8px; }
.middle a { text-decoration: none; }
.hint { pointer-events: none; }
.hint button { pointer-events: auto; }
@media (prefers-reduced-motion: no-preference) {
  .hint, .card { animation: appear .5s .2s backwards; }
  .people li { animation: join .4s cubic-bezier(.3, 1.7, .5, 1); }
}
@keyframes appear { from { opacity: 0; transform: translateY(20px); } }
@keyframes join { from { transform: scale(0); } }
@media (max-height: 520px) { .middle { top: 45%; gap: 4px; } .middle h2 { font-size: 30px; } .corner { bottom: 84px; } }
.card { padding: 32px; border-radius: 14px; background: var(--tray); box-shadow: 0 0 0 1px var(--line); }
.corner { position: absolute; right: 12px; bottom: 16px; display: flex; pointer-events: none; }
.zoom { min-width: 68px; font-variant-numeric: tabular-nums; }
.watching, .notice { position: absolute; left: 50%; translate: -50% 0; padding: 10px 16px; border-radius: 8px; background: var(--ink); color: var(--board); }
.watching { bottom: 24px; width: max-content; max-width: min(560px, calc(100vw - 24px)); }
.notice { top: 76px; }
dialog h2 { font: 32px/1.1 Neucha, cursive; margin-bottom: 18px; }
dialog .alone { margin: -8px 0 18px; }
.link { display: grid; grid-template-columns: 1fr auto; gap: 6px 8px; margin-bottom: 18px; }
.link label { grid-column: 1 / -1; font-size: 14px; color: var(--soft); }
.link input { min-width: 0; padding: 11px 12px; border: 1px solid var(--soft); border-radius: 8px; background: var(--board); }
.link button { min-width: 130px; }
.files { display: grid; gap: 14px; margin-bottom: 18px; }
.files li { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.files button { flex: none; width: 160px; padding-inline: 10px; }
.wrong { color: var(--warn); font-weight: 550; margin-bottom: 14px; }
@media (max-width: 420px) { .files li { display: grid; gap: 6px; } .files button { width: 100%; } dialog { padding: 22px; } }
.access { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: -4px 0 18px; }
.access p { flex-basis: 100%; }
.access > .quiet { text-align: left; }
.access > .quiet:only-child, .access > p + .quiet:last-child { margin-left: -14px; }
@media (min-width: 781px) { .narrow { display: none; } }
@media (max-width: 1420px) { .corner { bottom: 100px; } }
@media (max-width: 780px) {
  header { padding: 10px; }
  .status { font-size: 12px; max-width: 130px; line-height: 1.25; }
  .wide, .people li:not(.me, :first-child) { display: none; }
  .side:first-child { flex-direction: column; align-items: start; gap: 2px; }
  .home { font-size: 26px; margin-right: 4px; }
  .side .primary { padding: 10px 14px; }
}
@media (max-width: 360px) { .people li:not(.me) { display: none; } header { gap: 4px; } }
</style>
