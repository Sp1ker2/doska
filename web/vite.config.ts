import { copyFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const rules = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'"
/** GitHub Pages sends no headers of ours and knows no addresses of boards. */
const pages = {
  name: 'pages',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: rules }, injectTo: 'head-prepend' as const }],
  closeBundle: () => copyFileSync('dist-browser/index.html', 'dist-browser/404.html'),
}

export default defineConfig(({ mode }) => ({
  plugins: [vue(), ...(mode === 'browser' ? [pages] : [])],
  ...(mode === 'browser' && { base: '/doska/', build: { outDir: 'dist-browser' } }),
  server: { proxy: { '/api': { target: 'http://localhost:8100', ws: true, changeOrigin: false } } },
  test: { environment: 'happy-dom' },
}))
