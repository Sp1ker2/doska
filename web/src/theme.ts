import { computed, nextTick, ref } from 'vue'
import { blackboard, whiteboard } from './board/draw'

const system = matchMedia('(prefers-color-scheme: dark)')
const now = () => {
  const chosen = document.documentElement.dataset.theme
  return chosen ? chosen === 'dark' : system.matches
}
export const dark = ref(now())
export const look = computed(() => (dark.value ? blackboard : whiteboard))
system.addEventListener('change', () => (dark.value = now()))

export function toggleTheme() {
  const next = dark.value ? 'light' : 'dark'
  try {
    localStorage.setItem('doska-theme', next)
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
  const change = () => {
    document.documentElement.dataset.theme = next
    dark.value = now()
    return nextTick()
  }
  // The old board is wiped off with a sponge. Without support it just changes.
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) void change()
  else document.startViewTransition(change)
}
