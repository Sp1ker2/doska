// Serves a folder the way GitHub Pages does: under /doska/, with 404.html for unknown addresses.
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

const root = new URL('../../web/dist-browser/', import.meta.url).pathname
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' }
createServer((q, r) => {
  const path = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname))
  let file = path.startsWith('/doska/') ? join(root, path.slice(7)) : ''
  if (file.endsWith('/')) file += 'index.html'
  const found = file && existsSync(file) && statSync(file).isFile()
  if (!found) file = join(root, '404.html')
  r.writeHead(found ? 200 : 404, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(r)
}).listen(8191, '127.0.0.1')
