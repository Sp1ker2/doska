import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'

// The running server is asked everything, also through the socket, and every
// answer must be exactly what the documentation promises.
const doc = JSON.parse(readFileSync('../web/public/docs/openapi.json', 'utf8'))
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema({ $id: 'doc', components: doc.components })
function fits(schema: unknown, answer: unknown, what: string) {
  const check = ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components', '"doc#/components')))
  expect(check(answer), `${what}: ${JSON.stringify(answer)?.slice(0, 300)} ${ajv.errorsText(check.errors)}`).toBe(true)
}
const message = (name: string) => ({ $ref: `#/components/schemas/${name}` })

// One new board for the whole file: only twelve a minute are allowed, and other tests need them too.
test('the page makes a board; its answers, its messages and the example are what the documentation promises', async ({ page, baseURL }) => {
  const { request } = page // with the cookie of the owner
  const ask = async (verb: 'get' | 'post', path: string, code: number, id = '', data?: unknown, query = '') => {
    const answer = await request[verb](path.replace('{id}', id) + query, { data })
    expect(answer.status(), `${verb} ${path}: ${await answer.text()}`).toBe(code)
    const r = doc.paths[path][verb].responses[code]
    expect(r, `${verb} ${path} may answer ${code}`).toBeTruthy()
    fits((r.$ref ? doc.components.responses[r.$ref.split('/').pop()] : r).content['application/json'].schema, await answer.json(), `${verb} ${path}`)
    return answer.json()
  }
  await page.goto('/')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Дошки' })).toBeVisible()
  const create = page.locator('#createBoard')
  await create.getByText('Спробувати').click()
  await create.getByRole('button', { name: 'Надіслати' }).click()
  await expect(create.locator('.answer .ok')).toHaveText(/^201/)
  const board = JSON.parse((await create.locator('.answer pre').textContent())!)
  fits(doc.paths['/api/boards'].post.responses[201].content['application/json'].schema, board, 'a new board')
  const { id, key } = board

  // One person draws the example of the documentation twice, another one watches.
  const come = (own: string, greeting: object) => {
    const got: { t: string; [k: string]: unknown }[] = []
    const socket = new WebSocket(`${baseURL!.replace('http', 'ws')}/api/boards/${id}/live`)
    socket.onopen = () => socket.send(JSON.stringify({ since: 0, id: own, name: own, hue: 205, ...greeting }))
    socket.onmessage = (e) => got.push(JSON.parse(e.data))
    const wait = (t: string) => expect.poll(() => got.map((m) => m.t)).toContain(t)
    return { got, socket, wait }
  }
  const change = { actor: 'olena', clock: 1, shape: 'note-1', set: doc.components.schemas.Set.example }
  const draw = { t: 'changes', changes: [change] }
  const here = { t: 'here', x: 300, y: 220, tool: 'note', draft: change.set }
  fits(message('FromClient'), draw, 'our changes')
  fits(message('FromClient'), here, 'our pointer')
  const guest = come('ostap', {})
  await guest.wait('ready')
  const olena = come('olena', { key })
  await olena.wait('ready')
  olena.socket.send(JSON.stringify(draw))
  await guest.wait('changes')
  await olena.wait('changes')
  olena.socket.send(JSON.stringify(draw))
  await olena.wait('seen')
  olena.socket.send(JSON.stringify(here))
  await guest.wait('here')
  olena.socket.close()
  await guest.wait('gone')
  const late = come('late', { key: 'wrong' })
  await late.wait('ready')
  for (const m of [...guest.got, ...olena.got, ...late.got]) fits(message('FromServer'), m, 'a message')
  expect(guest.got[0]).toEqual({ t: 'hello', canDraw: false, owner: false })
  expect(olena.got[0]).toEqual({ t: 'hello', canDraw: true, owner: false })
  expect(late.got.find((m) => m.t === 'state')).toMatchObject({ state: { seq: 1 } })
  guest.socket.close()
  late.socket.close()

  expect(await ask('get', '/api/boards/{id}/changes', 200, id, undefined, '?after=0')).toHaveLength(1)
  expect(await ask('get', '/api/boards/{id}/changes', 200, id, undefined, '?after=1')).toEqual([])

  // The example is run just as it is written there, only on this board and this server.
  await page.route('**/api/boards', (r) => r.fulfill({ json: board }))
  await page.evaluate(`(async () => {${doc.paths['/api/boards/{id}/live'].get['x-stream'].JavaScript.replaceAll('localhost:8100', new URL(baseURL!).host)}})()`)
  await expect.poll(async () => (await (await request.get(`/api/boards/${id}/changes?after=1`)).json())[0]?.set.text).toBe('Купити фарби, 240 ₴')

  await ask('get', '/api/boards/{id}/changes', 422, id)
  await ask('get', '/api/boards/{id}/changes', 404, 'nema', undefined, '?after=0')
  await ask('post', '/api/boards/{id}/guests', 400, id, { nobody: 1 })
  await ask('post', '/api/boards/{id}/guests', 403, id, { key: 'wrong' })
  await ask('post', '/api/boards/{id}/guests', 202, id, { key, x: 0, y: 0 })
  // Each of the two servers knows only its own guests, so the third call is refused at the latest.
  let busy = false
  for (let i = 0; i < 3 && !busy; i++) {
    const again = await request.post(`/api/boards/${id}/guests`, { data: { key } })
    busy = again.status() === 409
    if (busy) fits(doc.components.responses.e409.content['application/json'].schema, await again.json(), 'busy')
  }
  expect(busy).toBe(true)
  await ask('post', '/api/boards/{id}/owner', 403, id, { owner: 'wrong' })
  expect((await ask('post', '/api/boards/{id}/key', 200, id)).key).not.toBe(key)
  await ask('post', '/api/boards/{id}/key', 404, 'nema')
})

test('the documentation does not take the place of the site when there is no connection', async ({ page, context }) => {
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await page.goto('/docs/')
  await expect(page.getByRole('heading', { name: 'API Дошки' })).toBeVisible()
  await context.setOffline(true)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Нова дошка' })).toBeVisible()
})
