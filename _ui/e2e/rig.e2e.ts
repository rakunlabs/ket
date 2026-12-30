import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// A gearbox with a motor, a control panel and a screw: run from the panel
// in Try it, the screw turned with the mouse, and the same on the public page.
test.describe.configure({ mode: 'serial' })

const shots = path.join(import.meta.dirname, '../e2e-logs')
let ctx: Awaited<ReturnType<import('@playwright/test').Browser['newContext']>>
let page: import('@playwright/test').Page
let mcp: MCP
let project = ''
const errors: string[] = []
const run = (cmd: string, args: Record<string, unknown> = {}) => mcp.call(cmd, { project, ...args })

test.beforeAll(async ({ browser }) => {
  mkdirSync(shots, { recursive: true })
  ctx = await browser.newContext()
  page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await signIn(page)
  project = await createProject(page, 'Gearbox with a panel')
  mcp = await new MCP(page.request, await mcpToken(page)).init()
})
test.afterAll(async () => {
  await ctx.close()
})

test('an agent builds the machine and checks its panel', async () => {
  await run('set_parameters', { parameters: [{ name: 'crank', expr: 0 }] })
  await run('box', { name: 'frame', size: [100, 50, 6], translate: [15, 0, -10] })
  await run('gear', { name: 'pinion', kind: 'spur', teeth: 20, module: 1, width: 6, rotation: 'crank' })
  await run('gear', { name: 'wheel', kind: 'spur', teeth: 40, module: 1, width: 6, mesh: { with: 'pinion' } })
  await run('std_part', { name: 'bolt', kind: 'screw', size: 'M6', length: 16, translate: [-25, 0, -4] })
  await run('set_controls', { title: 'Gearbox', controls: [{ name: 'power', kind: 'switch', label: 'Motor power' }, { name: 'rpm', kind: 'slider', label: 'Speed', min: 0, max: 200, default: 60, unit: 'rpm' }, { name: 'dir', kind: 'choice', label: 'Direction', options: [{ label: 'Forward', value: 1 }, { label: 'Reverse', value: -1 }] }] })
  await run('set_actuators', { actuators: [{ name: 'motor', body: 'pinion', mode: 'speed', command: 'dir * rpm', power: 'power', torque: 0.3, speed: 300 }] })
  await run('set_sensors', { sensors: [{ name: 'out_rpm', kind: 'speed', body: 'wheel', label: 'Output' }] })
  await run('set_screws', { screws: [{ body: 'bolt', start_out: 5 }] })
  const r = await run('run_controls', { seconds: 2, steps: [{ set: { power: 1 } }], expect: [{ expr: 'abs(out_rpm + 30) < 1' }] })
  expect(r.ok).toBe(true)
  await expect(feature(page, 'bolt')).toBeVisible()
  await page.keyboard.press('f')
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(shots, 'rig-built.png') })
})

test('the user runs it from the control panel', async () => {
  await page.getByRole('button', { name: 'Try it' }).filter({ visible: true }).click()
  const panel = page.getByRole('region', { name: 'Control panel' })
  await expect(panel.getByText('Gearbox')).toBeVisible()
  await panel.getByRole('switch', { name: 'Motor power' }).click()
  await expect(panel.getByText('-30.0 rpm')).toBeVisible()
  await panel.getByRole('radio', { name: 'Reverse' }).click()
  await expect(panel.getByText('30.0 rpm', { exact: true })).toBeVisible()
  await page.screenshot({ path: path.join(shots, 'rig-panel.png') })
  await panel.getByRole('button', { name: 'Emergency stop' }).click()
  await expect(panel.getByText('0.00 rpm', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: /release/ }).click()
})

/** Circles the pointer clockwise on the screen around a place. */
async function circle(p: import('@playwright/test').Page, x: number, y: number, r: number, turns: number) {
  await p.mouse.move(x + r, y)
  await p.mouse.down()
  for (let i = 1; i <= turns * 16; i++) {
    const a = (i / 16) * 2 * Math.PI
    await p.mouse.move(x + r * Math.cos(a), y + r * Math.sin(a))
    await p.waitForTimeout(16)
  }
  await p.mouse.up()
}

test('the user drives the screw home with the mouse', async () => {
  const panel = page.getByRole('region', { name: 'Control panel' })
  await expect(panel.getByText('5.0 mm to go')).toBeVisible()
  // The head of the backed-out bolt in the fitted view (rig-panel.png).
  await circle(page, 664, 342, 20, 12)
  await page.screenshot({ path: path.join(shots, 'rig-screw.png') })
  await expect(panel.getByText(/^\d+ N$/)).toBeVisible()
  expect(errors).toEqual([])
})

test('the public page has the panel too', async ({ browser }) => {
  const { url } = await run('share_link', { action: 'publish' })
  const guest = await browser.newContext()
  const seen = await guest.newPage()
  const bad: string[] = []
  seen.on('pageerror', (e) => bad.push(e.message))
  seen.on('console', (m) => m.type() === 'error' && bad.push(m.text()))
  await seen.goto(url)
  await seen.getByRole('button', { name: 'try it' }).click()
  await seen.getByRole('button', { name: 'Motor power' }).click()
  await expect(seen.getByText('-30.0 rpm')).toBeVisible()
  await seen.screenshot({ path: path.join(shots, 'rig-shared.png') })
  expect(bad).toEqual([])
  await guest.close()
})

test('a screw of an animation turns by hand, out and back in', async () => {
  const id = await createProject(page, 'Animated screw')
  const at = (cmd: string, args: Record<string, unknown> = {}) => mcp.call(cmd, { project: id, ...args })
  await at('set_parameters', { parameters: [{ name: 'time', expr: 0 }] })
  await at('box', { name: 'frame', size: [100, 60, 10] })
  await at('cylinder', { name: 'knob', r: 20, h: 30, translate: [0, 0, 10] })
  await at('set_motion', { drive: { param: 'time', speed: 1, mode: 'loop', range: [0, 5] }, joints: [{ body: 'knob', kind: 'rotate', axis: [0, 0, 1], lead: 5, position: '360*8*(1-cos(180*min(1,time/3)))/2' }] })
  await at('set_sensors', { sensors: [{ name: 'height', kind: 'coordinate', body: 'knob', label: 'Height' }] })
  await expect(feature(page, 'knob')).toBeVisible()
  await page.keyboard.press('f')
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Try it' }).filter({ visible: true }).click()
  const panel = page.getByRole('region', { name: 'Control panel' }).filter({ visible: true })
  const height = async () => parseFloat((await panel.locator('dd').first().innerText()))
  await expect(panel).toBeVisible()
  await page.screenshot({ path: path.join(shots, 'rig-animated.png') })
  const box = (await page.locator('canvas').filter({ visible: true }).first().boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2 - 40]
  const start = await height()
  const heights = [start]
  for (const dir of [-1, 1]) {
    await page.mouse.move(x + 30, y)
    await page.mouse.down()
    for (let k = 1; k <= 48; k++) await page.mouse.move(x + 60 * Math.cos((dir * k * Math.PI) / 8), y + 60 * Math.sin((dir * k * Math.PI) / 8))
    await page.waitForTimeout(3000)
    await page.mouse.up()
    heights.push(await height())
  }
  // Three turns of 5 mm out, and three back in.
  expect(heights[1] - start).toBeGreaterThan(12)
  expect(Math.abs(heights[2] - start)).toBeLessThan(3)
})
