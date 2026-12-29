import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// Two subagents on one MCP connection build a machine from one plan, at the
// same time; then a shape is drawn by hand and the design gets a public link.
test.describe.configure({ mode: 'serial' })

const shots = path.join(import.meta.dirname, '../e2e-logs')
let ctx: Awaited<ReturnType<import('@playwright/test').Browser['newContext']>>
let page: import('@playwright/test').Page
let project = ''
let mcp: MCP

test.beforeAll(async ({ browser }) => {
  mkdirSync(shots, { recursive: true })
  ctx = await browser.newContext()
  page = await ctx.newPage()
  page.on('console', (m) => m.type() === 'error' && console.log('[browser]', m.text()))
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await signIn(page)
  project = await createProject(page, 'Machine by agents')
  mcp = await new MCP(page.request, await mcpToken(page)).init()
})

test.afterAll(async () => {
  await ctx.close()
})

const as = (agent: string) => (cmd: string, args: Record<string, unknown> = {}) => mcp.call(cmd, { project, agent, ...args })
const lead = as('lead')
const ann = as('ann')
const bob = as('bob')

test('a plan shows as a sketch before anything is built', async () => {
  await lead('set_parameters', { parameters: [{ name: 'shaft', expr: 8 }] })
  await lead('set_plan', {
    modules: [
      { name: 'base', title: 'Base', envelope: [[-40, -30, 0], [40, 30, 20]], sketch: [{ kind: 'box', center: [0, 0, 6], size: [80, 60, 12] }, { kind: 'cylinder', from: [0, 0, 12], to: [0, 0, 20], r: 12 }] },
      { name: 'wheel', title: 'Wheel', envelope: [[-30, -30, 0], [30, 30, 60]], sketch: [{ kind: 'cylinder', from: [0, 0, 24], to: [0, 0, 34], r: 28 }, { kind: 'sphere', center: [0, 0, 44], r: 9 }] },
    ],
    interfaces: [{ name: 'pivot', kind: 'shaft', a: 'wheel', b: 'base', at: [0, 0, 10], axis: [0, 0, 1], d: 'shaft' }],
  })
  await expect(page.getByText('Wheel', { exact: true }).filter({ visible: true })).toBeVisible()
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(shots, 'plan-sketch.png') })
  expect(await lead('render', { views: ['iso'] })).toContain('Rendered iso')
})

test('two agents on one connection build their modules at once and merge them', async () => {
  const [a, b] = await Promise.all([ann('start_module', { module: 'base' }), bob('start_module', { module: 'wheel' })])
  expect(a.you).toBe('ann')
  expect(b.you).toBe('bob')
  expect(b.brief.you_provide[0].what).toContain('a shaft Ø8')
  // Without a name of their own the connection is a third agent, and the claims hold against it.
  await expect(mcp.call('box', { project, name: 'wheel_rim', size: [1, 1, 1] })).rejects.toThrow(/claimed by bob/)
  await expect(ann('start_module', { module: 'wheel' })).rejects.toThrow(/you are building module base/)

  await page.getByTitle('Team: who is here, notes and claims').filter({ visible: true }).click()
  await expect(page.getByText('building · bob')).toBeVisible()

  await Promise.all([
    (async () => {
      await ann('box', { name: 'base_plate', size: [80, 60, 12] })
      await ann('cylinder', { name: 'base_drill', r: 4.1, h: 14, translate: [0, 0, -1] })
      await ann('boolean', { name: 'base_body', op: 'cut', target: 'base_plate', tools: ['base_drill'] })
    })(),
    (async () => {
      await bob('cylinder', { name: 'wheel_shaft', r: 4.5, h: 34 })
      await bob('cylinder', { name: 'wheel_disc', r: 28, h: 10, translate: [0, 0, 24] })
    })(),
  ])
  // Nothing is on the design yet, and each is on a branch of its own.
  expect(JSON.stringify(await lead('get_document'))).not.toContain('base_body')
  expect(JSON.stringify(await bob('get_document'))).not.toContain('base_body')

  // The shaft is too thick: refused, still on the branch.
  await expect(bob('finish_module', { module: 'wheel' })).rejects.toThrow(/Ø9, wanted/)
  await bob('update_feature', { name: 'wheel_shaft', set: { r: 'shaft/2' } })
  await Promise.all([ann('finish_module', { module: 'base' }), bob('finish_module', { module: 'wheel' })])

  const report = await lead('check_plan')
  expect(report).toMatchObject({ ok: true, interfaces: [{ name: 'pivot', state: 'ok' }] })
  await page.goto(`/#/p/${project}`)
  await expect(feature(page, 'base_body')).toBeVisible()
  await expect(feature(page, 'wheel_disc')).toBeVisible()
  await expect(page.getByText('2 of 2 done')).toBeVisible()
  expect(JSON.stringify((await lead('get_presence')).claims)).toBe('[]')
  await page.screenshot({ path: path.join(shots, 'plan-built.png') })
  await page.getByRole('radio', { name: 'Sketch' }).filter({ visible: true }).click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: path.join(shots, 'look-sketch.png') })
  await page.getByRole('radio', { name: 'Normal' }).filter({ visible: true }).click()
})

test('a shape drawn on a face becomes a pocket', async () => {
  const top = await lead('measure', { name: 'wheel_disc' })
  await page.getByTitle(/^Draw by hand/).filter({ visible: true }).click()
  await page.getByRole('radio', { name: 'Circle' }).click()
  const box = (await page.locator('canvas').filter({ visible: true }).first().boundingBox())!
  const [x, y] = [box.x + box.width / 2 + 60, box.y + box.height / 2 - 40]
  await page.mouse.move(x, y)
  await page.mouse.down()
  // The face is looked up when the button goes down.
  await page.waitForTimeout(700)
  await page.mouse.move(x + 25, y + 5, { steps: 5 })
  await page.mouse.up()
  await page.screenshot({ path: path.join(shots, 'draw.png') })
  await page.getByRole('button', { name: 'Cut', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Cut', exact: true })).toHaveCount(0)
  const doc = await lead('get_document')
  const cut = doc.features.at(-1)
  expect(cut).toMatchObject({ type: 'boolean' })
  expect(cut.error).toBeUndefined()
  expect((await lead('measure', { name: cut.name })).volume).toBeLessThan(top.volume)
  await page.keyboard.press('Escape')
})

test('a public link opens without an account, and ends', async ({ browser }) => {
  const { url } = await lead('share_link', { action: 'publish' })
  const guest = await browser.newContext()
  const seen = await guest.newPage()
  const errors: string[] = []
  seen.on('pageerror', (e) => errors.push(e.message))
  seen.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await seen.goto(url)
  await expect(seen.locator('canvas').first()).toBeVisible()
  await seen.waitForTimeout(1500)
  await seen.screenshot({ path: path.join(shots, 'shared.png') })
  expect(errors).toEqual([])
  expect((await guest.request.get(`/api/v1/projects/${project}`)).status()).toBe(401)
  await lead('share_link', { action: 'stop' })
  expect((await guest.request.get(url)).status()).toBe(404)
  await guest.close()
})
