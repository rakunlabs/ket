import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { type Page, expect, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// The pen: a handle drawn over a box becomes a tube on it, an outline on the
// box a pocket, and lines go to the agent.
const shots = path.join(import.meta.dirname, '../e2e-logs')

async function stroke(page: Page, points: [number, number][]) {
  await page.mouse.move(...points[0])
  await page.mouse.down()
  for (const p of points.slice(1)) await page.mouse.move(...p)
  await page.mouse.up()
}
const arc = (x: number, y: number, rx: number, ry: number, from: number, to: number) =>
  Array.from({ length: 31 }, (_, i): [number, number] => {
    const a = ((from + ((to - from) * i) / 30) * Math.PI) / 180
    return [x + rx * Math.cos(a), y - ry * Math.sin(a)]
  })

test('the pen draws a handle, a pocket and a note for the agent', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(shots, { recursive: true })
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await signIn(page)
  const project = await createProject(page, 'Pen')
  const mcp = await new MCP(page.request, await mcpToken(page)).init()
  const run = (cmd: string, args: Record<string, unknown> = {}) => mcp.call(cmd, { project, ...args })
  await run('box', { name: 'case', size: [100, 60, 20] })
  await expect(feature(page, 'case')).toBeVisible()
  await page.keyboard.press('f')
  await page.waitForTimeout(1500)
  const box = (await page.locator('canvas').filter({ visible: true }).first().boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2 - 20]

  await page.getByTitle(/^Draw by hand/).filter({ visible: true }).click()
  await page.getByRole('radio', { name: 'Pen' }).click()
  await page.getByRole('radio', { name: 'Upright' }).click()
  await stroke(page, arc(x, y, 90, 130, 180, 0))
  const add = page.getByRole('button', { name: 'Add', exact: true })
  await expect(add).toBeVisible()
  await page.screenshot({ path: path.join(shots, 'pen-handle-drawn.png') })
  await add.click()
  await expect(feature(page, 'case_add')).toBeVisible()
  await page.screenshot({ path: path.join(shots, 'pen-handle.png') })
  let doc = await run('get_document')
  expect(doc.features.find((f: { name: string }) => f.name === 'case_add').error).toBeUndefined()

  await page.getByRole('radio', { name: 'On the face' }).click()
  await stroke(page, arc(x, y + 45, 30, 14, 0, 355))
  await expect(page.getByLabel('closed')).toBeChecked()
  await page.screenshot({ path: path.join(shots, 'pen-pocket-drawn.png') })
  const before = (await run('measure', { name: 'case_add' })).volume
  await page.getByRole('button', { name: 'Cut', exact: true }).click()
  await expect(feature(page, 'case_add_cut')).toBeVisible()
  expect((await run('measure', { name: 'case_add_cut' })).volume).toBeLessThan(before)

  await stroke(page, arc(x - 60, y + 60, 25, 25, 180, 40))
  await stroke(page, arc(x + 60, y + 60, 25, 25, 180, 40))
  await page.getByLabel('What your lines mean').fill('a groove like these')
  await page.screenshot({ path: path.join(shots, 'pen-agent.png') })
  await page.getByRole('button', { name: 'Send to agent' }).click()
  const marks = await run('get_marks')
  expect(marks.marks[0].wants).toBe('a groove like these')
  expect(marks.marks[0].place).toMatch(/drew by hand[\s\S]*stroke 1[\s\S]*stroke 2/)
  doc = await run('get_document')
  expect(doc.features.filter((f: { error?: string }) => f.error)).toEqual([])
  expect(errors).toEqual([])
  await ctx.close()
})
