import { expect, test, type Browser, type Page } from '@playwright/test'

async function newBoard(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Новая доска' }).click()
  await expect(page.getByRole('heading', { name: 'Чистая доска' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Сохранено')
  return page.url()
}
async function drag(page: Page, tool: string, from: [number, number], to: [number, number]) {
  if (tool) await page.keyboard.press(tool)
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 })
  await page.mouse.move(...to, { steps: 4 })
  await page.mouse.up()
}
/** The board as the server knows it: last writer wins for every property. */
async function shapes(page: Page, url: string): Promise<Record<string, unknown>[]> {
  const id = new URL(url).pathname.split('/').at(-1)
  const changes: { shape: string; actor: string; clock: number; set: Record<string, unknown> }[] = await (await page.request.get(`/api/boards/${id}/changes?after=0`)).json()
  const all = new Map<string, Record<string, unknown>>()
  for (const c of changes.sort((a, b) => a.clock - b.clock || (a.actor < b.actor ? -1 : 1))) all.set(c.shape, { ...all.get(c.shape), ...c.set })
  return [...all.values()].filter((s) => !s.gone)
}
const texts = async (page: Page, url: string) => (await shapes(page, url)).map((s) => s.text).filter(Boolean).sort()
async function other(browser: Browser, url: string) {
  const page = await (await browser.newContext()).newPage()
  await page.goto(url)
  await expect(page.getByRole('status')).toHaveText('Сохранено')
  return page
}
/** How many pixels of the picture are not the empty board. */
const painted = (page: Page) => page.locator('canvas').evaluate((c: HTMLCanvasElement) => {
  const { data } = c.getContext('2d')!.getImageData(200, 160, 900, 440)
  let n = 0
  for (let i = 0; i < data.length; i += 4) if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) > 60) n++
  return n
})

test('two people draw on one board and work without a connection', async ({ page, browser }) => {
  const url = await newBoard(page)
  await page.getByRole('button', { name: 'Красный' }).click()
  await drag(page, 'r', [300, 250], [500, 380])
  await page.keyboard.type('Идея')
  await page.keyboard.press('Escape')
  await expect.poll(() => texts(page, url)).toEqual(['Идея'])

  const friend = await other(browser, url)
  await expect.poll(() => painted(friend)).toBeGreaterThan(300)
  await expect(page.locator('.people li')).toHaveCount(2)

  // The friend goes offline; both change the same shape and add new ones.
  await friend.context().setOffline(true)
  await friend.evaluate(() => dispatchEvent(new Event('offline')))
  await drag(friend, 'n', [820, 460], [960, 590])
  await friend.keyboard.type('Без сети')
  await friend.keyboard.press('Escape')
  await drag(page, 'o', [600, 200], [780, 300])
  await page.keyboard.type('Со связью')
  await page.keyboard.press('Escape')
  await expect.poll(() => texts(page, url)).toEqual(['Идея', 'Со связью'])

  // Even closing and opening the page without a connection loses nothing.
  await friend.reload()
  await expect(friend.getByRole('status')).toContainText('Нет связи')
  await friend.context().setOffline(false)
  await expect.poll(() => texts(page, url), { timeout: 20_000 }).toEqual(['Без сети', 'Идея', 'Со связью'])
})

test('undo, copy, move and delete', async ({ page }) => {
  const url = await newBoard(page)
  await drag(page, 'r', [300, 250], [500, 380])
  await page.keyboard.press('Escape') // leaves the text
  const count = async () => (await shapes(page, url)).length
  await expect.poll(count).toBe(1)
  await page.keyboard.press('Control+d')
  await expect.poll(count).toBe(2)
  await page.keyboard.press('Control+z')
  await expect.poll(count).toBe(1)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(count).toBe(2)
  await page.keyboard.press('Control+a')
  await page.getByRole('button', { name: 'Удалить' }).click()
  await expect.poll(count).toBe(0)
  await page.getByRole('button', { name: 'Отменить' }).click()
  await expect.poll(count).toBe(2)

  const sum = async () => (await shapes(page, url)).reduce((n, s) => n + (s.x as number), 0)
  const before = await sum()
  await drag(page, 'v', [340, 300], [440, 300])
  await expect.poll(sum).toBe(before + 100)
})

test('a link without the key only shows', async ({ page, browser }) => {
  const url = await newBoard(page)
  await drag(page, 'p', [300, 250], [600, 400])
  await expect.poll(async () => (await shapes(page, url)).length).toBe(1)
  const viewer = await other(browser, url.split('#')[0]!)
  await expect(viewer.getByText('Вы смотрите')).toBeVisible()
  await expect(viewer.getByRole('toolbar')).toHaveCount(0)
  await drag(viewer, 'r', [300, 250], [500, 380])
  await viewer.waitForTimeout(500)
  expect(await shapes(page, url)).toHaveLength(1)
})

test('guests draw, and time goes back', async ({ page }) => {
  const url = await newBoard(page)
  await page.getByRole('button', { name: 'Позвать гостей' }).click()
  await expect(page.locator('.people li')).toHaveCount(4)
  await expect.poll(async () => (await shapes(page, url)).length, { timeout: 40_000 }).toBeGreaterThan(8)
  await expect(page.locator('.people li')).toHaveCount(1, { timeout: 40_000 })
  const full = (await shapes(page, url)).length
  await page.getByRole('button', { name: 'История' }).click()
  await page.getByRole('slider').fill('6')
  await page.getByRole('button', { name: 'Вернуть эту' }).click()
  await expect.poll(async () => (await shapes(page, url)).length).toBeLessThan(6)
  await page.keyboard.press('Control+z') // the return is one step of undo
  await expect.poll(async () => (await shapes(page, url)).length).toBe(full)
})

test('phone: no sideways scroll, every tool can be reached; the theme is kept', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'light' })).newPage()
  await page.goto('/')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.getByRole('button', { name: 'Новая доска' }).click()
  await expect(page.getByRole('toolbar')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.getByRole('button', { name: 'Фиолетовый' }).tap()
  const share = (await page.getByRole('button', { name: 'Поделиться' }).boundingBox())!
  expect(share.x + share.width).toBeLessThanOrEqual(360)
  await page.getByRole('button', { name: 'Меловая доска' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('a wrong link says so', async ({ page }) => {
  await page.goto('/b/aaaaaaaaaaaaaaaa')
  await expect(page.getByRole('heading', { name: 'Такой доски нет' })).toBeVisible()
})

test('every screen has room for the tools, the hint and the share button', async ({ page }) => {
  await newBoard(page)
  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [2560, 1440]] as const) {
    await page.setViewportSize({ width, height })
    for (const name of ['Поделиться', 'Позвать гостей', 'Выбрать и двигать']) {
      const button = page.getByRole('button', { name })
      await expect(button, `${name} ${width}x${height}`).toBeInViewport({ ratio: 1 })
      await button.click({ trial: true, timeout: 3000 }) // nothing lies over it
    }
  }
})

test('a drawing made without a connection survives closing the page at once', async ({ page }) => {
  const url = await newBoard(page)
  for (let i = 1; i <= 8; i++) {
    await page.context().setOffline(true)
    await page.evaluate(() => dispatchEvent(new Event('offline')))
    await drag(page, 'r', [200 + i * 20, 250], [260 + i * 20, 330])
    await page.reload() // not a moment to save calmly
    await page.context().setOffline(false)
    await expect.poll(async () => (await shapes(page, url)).length, { message: `drawing ${i}`, timeout: 15_000, intervals: [700] }).toBe(i)
    await expect(page.getByRole('status')).toHaveText('Сохранено')
  }
})
