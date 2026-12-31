import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// A sheet folded by an agent: the tour folds it in the workspace and on the public page.
// Short and small: without a GPU the tour runs many times slower than real time.
const shots = path.join(import.meta.dirname, '../e2e-logs')

test('the tour folds a sheet, also on the public page', async ({ browser }) => {
  test.setTimeout(400_000)
  mkdirSync(shots, { recursive: true })
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await signIn(page)
  const project = await createProject(page, 'Letter')
  const mcp = await new MCP(page.request, await mcpToken(page)).init()
  await mcp.call('origami', {
    project,
    name: 'letter',
    paper: { w: 210, h: 297 },
    folds: [
      { caption: 'Bottom third up', line: [[-105, -49.5], [105, -49.5]], flap: [0, -100] },
      { caption: 'Top third over it', line: [[-105, 49.5], [105, 49.5]], flap: [0, 100] },
    ],
    tour: true,
  })
  await expect(feature(page, 'letter_1')).toBeVisible()

  await page.setViewportSize({ width: 900, height: 600 })
  await page.getByTitle(/^Tour: play/).filter({ visible: true }).click()
  for (const [i, caption] of ['Bottom third up', 'Top third over it', 'Finished'].entries()) {
    await expect(page.locator('.tour-caption', { hasText: caption })).toBeVisible({ timeout: 120_000 })
    await page.waitForTimeout(2000)
    await page.screenshot({ path: path.join(shots, `origami-tour-${i + 1}.png`) })
  }
  await page.keyboard.press('Escape')
  await expect(page.locator('.tour-caption')).toHaveCount(0)

  const link = await mcp.call('share_link', { project, action: 'publish' })
  const shared = await ctx.newPage()
  await shared.setViewportSize({ width: 600, height: 450 })
  shared.on('pageerror', (e) => errors.push(e.message))
  await shared.goto(link.url)
  const frame = shared.locator('#caption')
  for (const [i, caption] of ['Bottom third up', 'Finished'].entries()) {
    await expect(frame).toHaveText(caption, { timeout: 120_000 })
    await shared.waitForTimeout(2000)
    await shared.screenshot({ path: path.join(shots, `origami-shared-${i + 1}.png`) })
  }
  expect(errors).toEqual([])
  await ctx.close()
})
