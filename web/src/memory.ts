import { reactive, watch } from 'vue'

/** What this browser remembers about its owner. */
const animals = ['Борсук', 'Пугач', 'Їжак', 'Бобер', 'Лис', 'Єнот', 'Сом', 'Лелека', 'Морж', 'Зубр', 'Хом’як', 'Кит']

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
export function forget(id: string) {
  write('doska-boards', visited().filter((b) => b.id !== id))
  dropSecret(id)
}
/**
 * The first version kept the owner's secret here, where any script could read
 * it. Now it is in a cookie; the old one is changed for the cookie once.
 */
export async function moveSecret(id: string): Promise<boolean> {
  const owner = read(`doska-owner:${id}`, '')
  if (!owner) return false
  const answer = await fetch(`/api/boards/${id}/owner`, { method: 'POST', body: JSON.stringify({ owner }) }).catch(() => null)
  if (answer?.ok || answer?.status === 403) dropSecret(id) // without a connection we try the next time
  return !!answer?.ok
}
function dropSecret(id: string) {
  try {
    localStorage.removeItem(`doska-owner:${id}`)
  } catch {
    // Storage is blocked: nothing was kept there.
  }
}
/** The site may live in a folder: on GitHub Pages it does. */
export const home = import.meta.env.BASE_URL
export const link = (id: string, key = '') => `${home}b/${id}${key && `#${key}`}`
/** Nobody else is needed to run this version: see browser/server.ts. */
export const alone = import.meta.env.MODE === 'browser'
