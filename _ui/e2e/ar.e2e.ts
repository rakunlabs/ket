import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { expect, type Page, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// The AR page of a public link: the QR code in the Share dialog, and the
// file an iPhone gets. AR itself needs a phone.

const shots = path.join(import.meta.dirname, '../e2e-logs')
let page: Page
let mcp: MCP
let project = ''

test.describe.configure({ mode: 'serial' })
test.beforeAll(async ({ browser }) => {
  mkdirSync(shots, { recursive: true })
  page = await browser.newPage()
  await signIn(page)
  mcp = await new MCP(page.request, await mcpToken(page)).init()
  project = await createProject(page, 'AR clamp')
  await mcp.call('set_parameters', { project, parameters: [{ name: 't', expr: 0 }] })
  await mcp.call('box', { project, name: 'base', size: [100, 40, 10] })
  await mcp.call('box', { project, name: 'jaw', size: [20, 40, 30], translate: [0, 0, 10] })
  await mcp.call('set_motion', { project, drive: { param: 't', speed: 1, mode: 'loop', range: [0, 2] }, joints: [{ body: 'jaw', kind: 'slide', axis: [1, 0, 0], rate: 10 }] })
  await expect(feature(page, 'jaw')).toBeVisible()
})
test.afterAll(() => page.close())

test('an iPhone gets the design as USDZ at real size', async ({ browser }) => {
  const { ar_url } = (await mcp.call('share_link', { project, action: 'publish' })) as { ar_url: string }
  const phone = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/140.0 Mobile/15E148 Safari/604.1', acceptDownloads: true })
  const seen = await phone.newPage()
  const bad: string[] = []
  seen.on('pageerror', (e) => bad.push(e.message))
  seen.on('console', (m) => m.type() === 'error' && bad.push(m.text()))
  await seen.goto(ar_url)
  await expect(seen.getByText('100 × 40 × 40 mm')).toBeVisible()
  const start = seen.getByRole('button', { name: 'Start AR' })
  await expect(start).toBeEnabled()
  const saved = seen.waitForEvent('download')
  await start.click()
  const file = await saved
  expect(file.suggestedFilename()).toMatch(/\.usdz$/)
  await file.saveAs(path.join(shots, 'ar.usdz'))
  expect(bad).toEqual([])
  await phone.close()
})

test('the Share dialog says why localhost has no code, and draws it with a public URL', async () => {
  const open = async () => {
    await page.getByRole('button', { name: 'Share', exact: true }).filter({ visible: true }).click()
    await expect(page.getByText('See it in AR.')).toBeVisible()
  }
  await open()
  await expect(page.getByText(/only works on this computer/)).toBeVisible()
  await page.route('**/api/v1/info', async (r) => {
    const res = await r.fetch()
    await r.fulfill({ response: res, json: { ...(await res.json()), mcp_url: 'https://ket.example.com/mcp' } })
  })
  await page.reload()
  await open()
  const code = page.getByRole('img', { name: 'QR code of the AR page' })
  await expect(code).toBeVisible()
  await code.screenshot({ path: path.join(shots, 'ar-qr.png') })
  await page.screenshot({ path: path.join(shots, 'ar-share.png') })
})
