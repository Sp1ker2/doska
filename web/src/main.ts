import '@fontsource/neucha/cyrillic-400.css'
import '@fontsource/neucha/latin-400.css'
import '@fontsource-variable/onest'
import './style.css'
import { createApp } from 'vue'
import App from './App.vue'
import { home } from './memory'

if (import.meta.env.MODE === 'browser') (await import('./browser/server')).serve()
createApp(App).mount('#app')

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${home}sw.js`).then(async () => {
    // The first visit was loaded before the worker started: give it the files.
    const worker = (await navigator.serviceWorker.ready).active
    if (worker && !(await caches.match(home))) {
      const cache = await caches.open('doska-1')
      const files = performance.getEntriesByType('resource').map((r) => new URL(r.name)).filter((u) => u.origin === location.origin && !u.pathname.startsWith('/api/'))
      await cache.addAll([home, ...new Set(files.map((u) => u.pathname))])
    }
  }).catch(() => {})
}
