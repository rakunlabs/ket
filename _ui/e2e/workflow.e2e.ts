import { expect, test } from '@playwright/test'

import { MCP, createProject, feature, mcpToken, signIn } from './helpers'

// One browser context for the whole file: the first test signs up the
// administrator, the rest reuse that session.
test.describe.configure({ mode: 'serial' })

let ctx: Awaited<ReturnType<import('@playwright/test').Browser['newContext']>>
let page: import('@playwright/test').Page
let project = ''
let mcp: MCP

test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext()
  page = await ctx.newPage()
  page.on('console', (m) => m.type() === 'error' && console.log('[browser]', m.text()))
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await ctx.close()
})

test('the first sign-up becomes the administrator', async () => {
  await signIn(page)
  const me = await (await page.request.get('/api/v1/me')).json()
  expect(JSON.stringify(me)).toContain('admin')
})

test('a project opens and builds in the browser', async () => {
  project = await createProject(page, 'E2E enclosure')
  await expect(page.getByText('None yet.').first()).toBeVisible()
})

test('a command over MCP makes a body appear in the open tab', async () => {
  mcp = await new MCP(page.request, await mcpToken(page)).init()
  const listed = await mcp.call('list_projects')
  expect(JSON.stringify(listed)).toContain(project)
  await mcp.call('box', { project, name: 'case_body', size: [40, 30, 12] })
  await expect(feature(page, 'case_body')).toBeVisible()
  const m = await mcp.call('measure', { project, name: 'case_body' })
  expect(m.size).toEqual([40, 30, 12])
})

test('undo and redo move the head', async () => {
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await expect(feature(page, 'case_body')).toHaveCount(0)
  await page.getByTitle('Redo (Ctrl+Shift+Z)').click()
  await expect(feature(page, 'case_body')).toBeVisible()
})

test('a second tab of the same project follows changes live', async () => {
  const other = await ctx.newPage()
  await other.goto(`/#/p/${project}`)
  await expect(feature(other, 'case_body')).toBeVisible()
  await mcp.call('cylinder', { project, name: 'boss', r: 3, h: 8 })
  await expect(feature(other, 'boss')).toBeVisible()
  await expect(feature(page, 'boss')).toBeVisible()
  await other.close()
})

test('a proposal is reviewed and accepted', async () => {
  await mcp.call('start_proposal', { project, name: 'add a lid' })
  await mcp.call('box', { project, name: 'lid', size: [40, 30, 2], translate: [0, 0, 14] })
  await mcp.call('finish_proposal')
  // The design's tab stays on screen, without the lid, and links to the proposal's own tab.
  await expect(feature(page, 'case_body')).toBeVisible()
  await expect(feature(page, 'lid')).toHaveCount(0)
  await page.getByTitle('Open it in its own tab to review, accept or reject').filter({ visible: true }).click()
  await page.waitForURL(new RegExp(`#/p/${project}@`))
  await expect(feature(page, 'lid')).toBeVisible()
  await page.getByRole('button', { name: 'Accept', exact: true }).click()
  // Accepting closes the proposal's tab and hands over to the design's.
  await page.waitForURL(new RegExp(`#/p/${project}$`))
  await expect(page.getByText('Proposal', { exact: true })).toHaveCount(0)
  await expect(feature(page, 'lid')).toBeVisible()
  const doc = await mcp.call('get_document', { project })
  expect(JSON.stringify(doc)).toContain('"lid"')
})

test('export_fab writes the fabrication files of a routed board', async () => {
  await mcp.call('set_board', { project, outline: { rect: { w: 30, h: 20 } } })
  await mcp.call('add_component', { project, footprint_name: '0603', ref: 'R1', at: [-5, 0], pin_names: { 1: 'A', 2: 'B' } })
  await mcp.call('add_component', { project, footprint_name: '0603', ref: 'R2', at: [5, 0], pin_names: { 1: 'A', 2: 'B' } })
  await mcp.call('connect', { project, nets: [{ name: 'SIG', pins: ['R1.2', 'R2.1'] }] })
  await mcp.call('autoroute', { project })
  const download = page.waitForEvent('download')
  const out = await mcp.call('export_fab', { project })
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.zip$/)
  for (const f of ['board-F_Cu.gtl', 'board-B_Cu.gbl', 'board-Edge_Cuts.gm1', 'board-F_Mask.gts']) expect(out.files).toContain(f)
  expect(out.bytes).toBeGreaterThan(500)
})

test('an SVG logo converts to silkscreen artwork', async () => {
  await page.getByRole('radio', { name: 'PCB', exact: true }).click()
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.getByRole('button', { name: 'Logo', exact: true }).click()
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect x="2" y="2" width="16" height="6" fill="#000"/></svg>'
  await page.getByLabel('Logo image').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) })
  await expect(page.locator('img[src^="data:image/png"]').first()).toBeVisible()
})

test('a track is routed by hand: click a pad, click the other, it commits', async () => {
  // A fresh unrouted net between two pads, clear of other copper.
  await mcp.call('add_component', { project, footprint_name: '0603', ref: 'R9', at: [-5, 7], pin_names: { 1: 'A', 2: 'B' } })
  await mcp.call('add_component', { project, footprint_name: '0603', ref: 'R10', at: [5, 7], pin_names: { 1: 'A', 2: 'B' } })
  await mcp.call('connect', { project, nets: [{ name: 'HAND', pins: ['R9.2', 'R10.1'] }] })
  const before = (await mcp.call('get_board', { project })).routing
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Route', exact: true }).click()
  await expect(page.getByText(/click a pad to start/)).toBeVisible()
  // Board coordinates → screen: the status bar shows the cursor; find the pads by moving there.
  const canvas = page.locator('canvas').first()
  const box = (await canvas.boundingBox())!
  // The view is linear (scale, centre): read the board point under two screen points and solve.
  const read = async (sx: number, sy: number) => {
    await page.mouse.move(sx, sy)
    const t = await page.getByText(/\[-?\d+\.\d+, -?\d+\.\d+\]/).first().innerText()
    const m = /\[(-?\d+\.\d+), (-?\d+\.\d+)\]/.exec(t)!
    return [Number(m[1]), Number(m[2])]
  }
  const s0 = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.6 }
  const s1 = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.4 }
  const [b0x, b0y] = await read(s0.x, s0.y)
  const [b1x, b1y] = await read(s1.x, s1.y)
  const kx = (s1.x - s0.x) / (b1x - b0x)
  const ky = (s1.y - s0.y) / (b1y - b0y)
  const toScreen = async (x: number, y: number) => ({ x: s0.x + (x - b0x) * kx, y: s0.y + (y - b0y) * ky })
  const a = await toScreen(-5 + 0.825, 7)
  const b = await toScreen(5 - 0.825, 7)
  await page.mouse.click(a.x, a.y)
  await expect(page.getByText(/Routing HAND on F.Cu/)).toBeVisible()
  await page.mouse.click(b.x, b.y)
  // Ending on the net's pad commits it.
  await expect.poll(async () => (await mcp.call('get_board', { project })).routing.routed, { timeout: 15_000 }).not.toBe(before.routed)
  const drc = await mcp.call('run_drc', { project })
  expect(drc.violations.filter((v: any) => ['short', 'clearance'].includes(v.rule) && JSON.stringify(v).includes('HAND'))).toEqual([])
})

test('core tool mode: few tools, the rest through find_commands and run_command', async () => {
  const core = await new MCP(page.request, await mcpToken(page), '/mcp?tools=core').init()
  const names = await core.tools()
  expect(names).toContain('find_commands')
  expect(names).not.toContain('gear')
  const all = await mcp.tools()
  expect(names.length).toBeLessThan(all.length / 2)
  const found = await core.call('find_commands', { query: 'spur gear involute', schema: false })
  expect(found.commands[0].name).toBe('gear')
  const r = await core.call('run_command', { command: 'gear', args: { project, name: 'g1', kind: 'spur', teeth: 12, module: 1, width: 3, translate: [40, 0, 0] } })
  expect(JSON.stringify(r)).toContain('g1')
  await expect(feature(page, 'g1')).toBeVisible()
})

test('an earlier version is restored as a change on top', async () => {
  const p = await createProject(page, 'E2E versions')
  await mcp.call('box', { project: p, name: 'first', size: [30, 20, 10] })
  await mcp.call('box', { project: p, name: 'second', size: [5, 5, 5], translate: [40, 0, 0] })
  await expect(feature(page, 'second')).toBeVisible()
  await page.getByRole('button', { name: 'History' }).filter({ visible: true }).click()
  await page.getByRole('button', { name: 'restore', exact: true }).filter({ visible: true }).click()
  await expect(page.getByText('feature second').filter({ visible: true })).toBeVisible()
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await expect(page.getByText(/restored version 1/).filter({ visible: true })).toBeVisible()
  const names = async () => (await mcp.call('get_document', { project: p })).features.map((f: { name: string }) => f.name)
  expect(await names()).toEqual(['first'])
  await page.getByTitle(/^Undo \(Ctrl\+Z\)/).filter({ visible: true }).click()
  await expect.poll(names).toEqual(['first', 'second'])
})

test('a circled place reaches the agent with the face under it, the words and the picture', async () => {
  const p = await createProject(page, 'E2E marks')
  await mcp.call('box', { project: p, name: 'case_body', size: [40, 30, 12] })
  await expect(feature(page, 'case_body')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Connect agent' }).filter({ visible: true })).toBeVisible()
  // Circle the middle of the view, where the fitted body is.
  await page.getByTitle('Fit view (F)').filter({ visible: true }).click()
  await page.waitForTimeout(500)
  await page.getByTitle(/^Change: click a place/).filter({ visible: true }).click()
  const box = (await page.locator('main canvas').filter({ visible: true }).first().boundingBox())!
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(c.x + 40, c.y)
  await page.mouse.down()
  for (let i = 1; i <= 24; i++) await page.mouse.move(c.x + 40 * Math.cos((i / 24) * 6.2), c.y + 40 * Math.sin((i / 24) * 6.2))
  await page.mouse.up()
  await expect(page.getByRole('form', { name: 'Change here' }).getByText('case_body')).toBeVisible()
  await page.getByLabel('What should change here').fill('round these edges')
  await page.getByRole('button', { name: 'mark for agents' }).click()
  const { marks } = await mcp.call('get_marks', { project: p })
  expect(marks[0].wants).toBe('round these edges')
  expect(marks[0].place).toMatch(/circled an area[\s\S]*case_body face \d+ at \[/)
})

test('the build panel shows the bed, the steps and downloads the files', async () => {
  const p = await createProject(page, 'E2E build')
  await mcp.call('box', { project: p, name: 'base', size: [80, 60, 6] })
  await mcp.call('box', { project: p, name: 'lid', size: [80, 60, 3], translate: [0, 0, 6] })
  await mcp.call('set_build_steps', { project: p, steps: [{ title: 'Lay the base down', adds: ['base'] }, { title: 'Put the lid on', adds: ['lid'] }] })
  const built = await mcp.call('get_build', { project: p, pictures: true })
  expect(built.ok).toBe(true)
  await page.getByRole('button', { name: 'Build', exact: true }).filter({ visible: true }).click()
  await page.getByRole('button', { name: 'View bed' }).click()
  await expect(page.getByRole('button', { name: 'Back to the design' })).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'e2e-logs/bed.png' })
  let download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download 3MF' }).click()
  expect((await download).suggestedFilename()).toBe('E2E build.3mf')
  await page.getByRole('button', { name: /1\. Lay the base down/ }).click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'e2e-logs/step.png' })
  download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download the guide' }).click()
  expect((await download).suggestedFilename()).toBe('build-guide.html')
  download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'template' }).first().click()
  expect((await download).suggestedFilename()).toBe('base-template.pdf')
  await page.getByLabel('Close the build panel').click()
})

test('try it: a part follows the mouse, and the design stays as it is', async () => {
  const p = await createProject(page, 'E2E try')
  await mcp.call('box', { project: p, name: 'block', size: [40, 40, 20] })
  await expect(feature(page, 'block')).toBeVisible()
  await page.getByRole('button', { name: 'Try it' }).filter({ visible: true }).click()
  await expect(page.getByText('drag a part to pull it')).toBeVisible()
  const box = (await page.locator('main canvas').filter({ visible: true }).first().boundingBox())!
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(c.x, c.y)
  await page.mouse.down()
  await expect(page.getByText('pulling block')).toBeVisible()
  await page.mouse.move(c.x + 330, c.y, { steps: 10 })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: 'e2e-logs/try.png' })
  await page.mouse.up()
  // Where the block's left face was there is nothing to take hold of any more.
  await page.mouse.move(box.x + 45, c.y)
  await page.mouse.down()
  await expect(page.getByText('drag a part to pull it')).toBeVisible()
  await page.mouse.up()
  await page.keyboard.press('Escape')
  await expect(page.getByText('drag a part to pull it')).toHaveCount(0)
  expect((await mcp.call('measure', { project: p, name: 'block' })).size).toEqual([40, 40, 20])
  const pushed = await mcp.call('try_it', { project: p, push: [{ body: 'block', force: [1, 0, 0], to: 0.5 }] })
  expect(pushed.stands).toBe(true)
})

test('a file dropped on the view is imported', async () => {
  const p = await createProject(page, 'E2E drop')
  const data = await page.evaluateHandle(() => {
    const t = new DataTransfer()
    t.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>'], 'plate.svg', { type: 'image/svg+xml' }))
    return t
  })
  await page.locator('main').filter({ visible: true }).dispatchEvent('drop', { dataTransfer: data })
  await expect(feature(page, 'plate')).toBeVisible()
  expect((await mcp.call('measure', { project: p, name: 'plate' })).size).toEqual([20, 10, 2])
})

test('a design carries its README and version in its .ket file', async () => {
  const id = await createProject(page, 'E2E versioned')
  await mcp.call('box', { project: id, name: 'shell_body', size: [20, 20, 5] })
  const shown = page.locator('header').filter({ visible: true })
  const panel = page.getByLabel('README and version', { exact: true }).filter({ visible: true })

  await shown.getByRole('button', { name: 'README' }).click()
  await panel.getByLabel('Edit the README').click()
  await panel.getByLabel('README (markdown)').fill('# Sensor box\n\nPrint in **PETG**.\n\n<img src=x onerror="window.pwned = true"><script>window.pwned = true</script>')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(panel.getByRole('heading', { name: 'Sensor box' })).toBeVisible()
  await expect(panel.locator('.markdown img, .markdown script')).toHaveCount(0)
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false)

  await panel.getByRole('button', { name: 'New version' }).click()
  await panel.getByLabel('New version', { exact: true }).fill('1.0.0')
  await panel.getByLabel('What changed').fill('First one to build')
  await panel.getByRole('button', { name: 'Set version' }).click()
  await expect(shown.getByRole('button', { name: 'v1.0.0', exact: true })).toBeVisible()
  const file = await mcp.call('export_project', { project: id, as_text: true })
  expect(JSON.parse(file.data).about).toMatchObject({ design_version: '1.0.0', changes_since_version: 0 })

  await mcp.call('box', { project: id, name: 'late_box', size: [5, 5, 5] })
  await expect(shown.getByRole('button', { name: 'v1.0.0 +1' })).toBeVisible()
  expect(await mcp.call('get_document', { project: id })).toMatchObject({ design_version: '1.0.0', changes_since_version: 1 })

  let asked = ''
  page.once('dialog', (d) => {
    asked = d.message()
    void d.accept()
  })
  await page.getByLabel('Import Ket project file').last().setInputFiles({ name: 'box.ket', mimeType: 'application/json', buffer: Buffer.from(file.data) })
  await expect(feature(page, 'late_box')).toHaveCount(0)
  expect(asked).toContain('The file is older')
  await expect(shown.getByRole('button', { name: 'v1.0.0', exact: true })).toBeVisible()
})
