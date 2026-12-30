import { expect, test, type Page } from '@playwright/test'

/** The version for GitHub Pages: no server at all. */
const troubles = new WeakMap<Page, string[]>()
test.beforeEach(({ page }) => {
  const list: string[] = []
  troubles.set(page, list)
  page.on('pageerror', (e) => list.push(e.message))
  // The page of a board has no file of its own: it comes as 404.html, and that is all right.
  page.on('response', (r) => r.status() >= 400 && r.request().resourceType() !== 'document' && list.push(`${r.status()} ${r.url()}`))
})
test.afterEach(({ page }) => expect(troubles.get(page)).toEqual([]))

async function newBoard(page: Page) {
  await page.goto('')
  await page.getByRole('button', { name: 'Нова дошка' }).click()
  await expect(page.getByRole('heading', { name: 'Чиста дошка' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Збережено')
}
async function drag(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await page.keyboard.press(tool)
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 6 })
  await page.mouse.up()
}
/** Kinds of the shapes, read from the file that a person can save. */
async function kinds(page: Page): Promise<string[]> {
  await page.getByRole('button', { name: 'Зберегти', exact: true }).first().click()
  const saved = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Файл дошки' }).click()
  const file = JSON.parse(await (await saved).createReadStream().then(async (s) => { let t = ''; for await (const c of s) t += c; return t }))
  await page.locator('dialog[open]').getByRole('button', { name: 'Закрити' }).click()
  return file.shapes.map((s: { kind: string }) => s.kind).sort()
}

test('two tabs draw on one board; without a connection too, and then it all comes together', async ({ page, context }) => {
  await newBoard(page)
  await drag(page, 'r', [300, 250], [500, 380])
  await page.keyboard.press('Escape')
  const second = await context.newPage()
  await second.goto(page.url()) // a whole address, as from a link
  await expect(second.getByRole('status')).toHaveText('Збережено')
  await expect.poll(() => kinds(second)).toEqual(['rect'])

  await second.getByRole('button', { name: 'Вимкнути зв’язок' }).click()
  await expect(second.getByRole('status')).toContainText('Немає зв’язку')
  await drag(second, 'o', [600, 250], [760, 380])
  await second.keyboard.press('Escape')
  await drag(page, 'p', [300, 450], [600, 520])
  expect(await kinds(page)).toEqual(['pen', 'rect'])
  await second.getByRole('button', { name: 'Увімкнути зв’язок' }).click()
  await expect(second.getByRole('status')).toHaveText('Збережено')
  for (const p of [page, second]) await expect.poll(() => kinds(p)).toEqual(['ellipse', 'pen', 'rect'])

  await page.reload()
  await expect.poll(() => kinds(page)).toEqual(['ellipse', 'pen', 'rect'])
})

test('guests draw, and time goes back', async ({ page }) => {
  await newBoard(page)
  await page.getByRole('button', { name: 'Покликати гостей' }).click()
  await expect(page.locator('.people li')).toHaveCount(4)
  await expect(page.locator('.people li')).toHaveCount(1, { timeout: 40_000 })
  await page.getByRole('button', { name: 'Історія' }).first().click()
  await page.getByRole('slider').fill('5')
  await page.getByRole('button', { name: 'Повернути цю' }).click()
  await expect(page.getByRole('status')).toHaveText('Збережено')
  expect((await kinds(page)).length).toBeLessThan(6)
})

test('every screen has room', async ({ page }) => {
  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [1280, 800]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('')
    await expect(page.getByRole('link', { name: 'Усі проєкти' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}`).toBeLessThanOrEqual(0)
  }
})

test('it lives in a frame of the portfolio', async ({ page }) => {
  await page.route('**/frame', (r) => r.fulfill({ contentType: 'text/html', body: '<iframe src="/doska/" width="900" height="700"></iframe>' }))
  await page.goto('http://127.0.0.1:8191/frame')
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button', { name: 'Нова дошка' }).click()
  await expect(frame.getByRole('heading', { name: 'Чиста дошка' })).toBeVisible()
})

test('the description of the API is published too, and says that there is no server here', async ({ browser, baseURL }) => {
  const page = await browser.newPage() // it asks for a server and gets 404, and that is all right
  await page.goto(baseURL!)
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Дошки' })).toBeVisible()
  await expect(page.locator('article')).toHaveCount(6)
  await expect(page.getByText('Адреса: http://localhost:8100')).toBeVisible()
  await expect(page.getByText('Спробувати')).toHaveCount(0)
  await page.close()
})
