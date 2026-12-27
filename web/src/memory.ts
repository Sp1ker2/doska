import { reactive, watch } from 'vue'

/** What this browser remembers about its owner. */
const animals = ['Барсук', 'Филин', 'Ёж', 'Бобр', 'Лис', 'Енот', 'Сом', 'Аист', 'Морж', 'Зубр', 'Хомяк', 'Кит']

function read<T>(key: string, otherwise: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? otherwise
  } catch {
    return otherwise
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not remembered; nothing else breaks.
  }
}

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!
export const me = reactive(read('doska-me', { name: pick(animals), hue: Math.floor(Math.random() * 360) }))
write('doska-me', me)
watch(me, () => write('doska-me', me))

export interface Visited { id: string; key: string; at: number }
export const visited = (): Visited[] => read<Visited[]>('doska-boards', [])
export function remember(id: string, key: string) {
  const old = visited().find((b) => b.id === id)
  // A link for watching must not make us forget the key that we have.
  write('doska-boards', [{ id, key: key || old?.key || '', at: Date.now() }, ...visited().filter((b) => b.id !== id)].slice(0, 12))
}
export const forget = (id: string) => write('doska-boards', visited().filter((b) => b.id !== id))
export const link = (id: string, key = '') => `/b/${id}${key && `#${key}`}`
