import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { parseLDraw } from '../src/engine/ldraw'
import './setup'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/ldraw')
const bundle = (p: string) => JSON.parse(readFileSync(join(dir, `${p}.json`), 'utf8')) as { part: string; main: string; files: Record<string, string> }

const services: Ctx['services'] = {
  searchParts: async () => [],
  getPart: async () => ({}),
  getLDraw: async (p) => bundle(p),
}

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

async function query(doc: Doc, k: Kernel, cmd: string, args: unknown = {}) {
  const def = command(cmd)!
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await def.run!({ doc, kernel: localKernel(k, doc), services }, parseArgs(def, args) as never)) as any
}

describe('LDraw parts', () => {
  it('reads geometry and connectors from the primitives', () => {
    const brick = parseLDraw(bundle('3001'))
    expect(brick.title).toBe('Brick  2 x  4')
    expect(brick.bbox).toEqual([[-16, -8, -9.6], [16, 8, 1.6]])
    expect(brick.connectors.filter((c) => c.kind === 'stud')).toHaveLength(8)
    expect(brick.connectors.filter((c) => c.kind === 'antistud')).toHaveLength(8)
    expect(brick.licenses.every((l) => /CC BY|CCAL|CC0/.test(l))).toBe(true)

    const beam = parseLDraw(bundle('32524'))
    const holes = beam.connectors.filter((c) => c.kind === 'pin_hole')
    expect(holes).toHaveLength(7)
    expect(holes.map((h) => h.at[1]).sort((a, b) => a - b)).toEqual([-24, -16, -8, 0, 8, 16, 24])
    expect(holes.every((h) => h.length === 8 && Math.abs(h.dir[2]) === 1)).toBe(true)

    expect(parseLDraw(bundle('3673')).connectors.map((c) => c.kind)).toEqual(['pin', 'pin'])
    // Axles are drawn as a perimeter between beveled ends: one axle over the whole length.
    const axle = parseLDraw(bundle('3706')).connectors
    expect(axle).toEqual([{ kind: 'axle', at: [0, 0, 0], dir: [1, 0, 0], length: 48 }])
    const axlePin = parseLDraw(bundle('43093')).connectors.map((c) => c.kind).sort()
    expect(axlePin).toEqual(['axle', 'pin'])
    const wheel = parseLDraw(bundle('3482c01')).connectors
    expect(wheel.map((c) => c.kind)).toEqual(['axle_hole'])
    const block = parseLDraw(bundle('6536')).connectors.map((c) => c.kind).sort()
    expect(block).toEqual(['axle_hole', 'pin_hole'])
  })
})

describe('bricks', () => {
  it('stacks bricks on studs and lists the parts', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'add_brick', { name: 'base', part: '3020', color: 'Dark Bluish Grey' })
    doc = await run(doc, k, 'add_brick', { name: 'b1', part: '3001', color: 'Red', attach: { to: 'base', at: 'stud 0' } })
    doc = await run(doc, k, 'add_brick', { name: 'b2', part: '3001', color: 'Red', attach: { to: 'b1', at: 'stud 0' } })
    expect(Object.keys(doc.ldraw!.files)).toContain('p/stud.dat')
    const b = k.build(doc)
    expect(b.ok).toBe(true)
    const box = (n: string) => b.features.find((f) => f.name === n)!.bbox!
    // A plate is 3.2 mm, a brick 9.6 mm: the second brick sits on the first.
    expect(box('base')[1][2]).toBeCloseTo(1.6, 2)
    expect(box('b1')[0][2]).toBeCloseTo(0, 2)
    expect(box('b1')[1][2]).toBeCloseTo(11.2, 2)
    expect(box('b2')[0][2]).toBeCloseTo(9.6, 2)

    const r = await query(doc, k, 'get_bricks')
    expect(r.parts).toEqual([
      { part: '3001', title: 'Brick 2 x 4', color: 'Red', ldraw_color: 4, count: 2, bodies: ['b1', 'b2'] },
      { part: '3020', title: 'Plate 2 x 4', color: 'Dark Bluish Grey', ldraw_color: 72, count: 1, bodies: ['base'] },
    ])
    expect(r.connections.stud).toBe(2)
    expect(r.rigid_groups).toBe(1)
    expect(r.warnings).toBeUndefined()

    // Bricks do not overlap one another (checks see their solids).
    doc = await run(doc, k, 'set_checks', { checks: [{ name: 'apart', kind: 'no_overlap', a: 'b1', b: 'b2' }] })
    k.build(doc)
    const [apart] = k.checks(doc)
    expect(apart.ok).toBe(true)

    // A brick placed by hand is connected too; one off the grid floats.
    doc = await run(doc, k, 'add_brick', { name: 'loose', part: '3001', translate: [100, 0, 0] })
    k.build(doc)
    const r2 = await query(doc, k, 'get_bricks')
    expect(r2.warnings.join(' ')).toMatch(/loose/)

    const ldr = await query(doc, k, 'export_ldraw', { as_text: true })
    expect(ldr.data).toMatch(/^1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001\.dat$/m)
    expect(ldr.data).toMatch(/^1 72 0 0 0 1 0 0 0 1 0 0 0 1 3020\.dat$/m)
  })

  it('builds a wheeled axle on Technic beams and finds what turns', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    // Two beams along X, holes along Y, 32 mm apart.
    doc = await run(doc, k, 'add_brick', { name: 'beam_l', part: '32524', rotate: [90, 90, 0], translate: [0, -16, 0] })
    doc = await run(doc, k, 'add_brick', { name: 'beam_r', part: '32524', rotate: [90, 90, 0], translate: [0, 16, 0] })
    let b = k.build(doc)
    expect(b.ok).toBe(true)
    const holes = (await query(doc, k, 'brick_connectors', { names: ['beam_l'] })).bricks[0].connectors
    expect(holes).toHaveLength(7)
    expect(holes[0].dir.map(Math.abs)).toEqual([0, 1, 0])

    // An axle through the end holes of both beams (in round holes: it turns), wheels on its ends.
    doc = await run(doc, k, 'add_brick', { name: 'axle', part: '3707', attach: { to: 'beam_l', at: 'pin_hole 0', offset: 16 } })
    doc = await run(doc, k, 'add_brick', { name: 'wheel_l', part: '3482c01', color: 'Light Bluish Grey', attach: { to: 'axle', at: 'axle 0', offset: -26 } })
    doc = await run(doc, k, 'add_brick', { name: 'wheel_r', part: '3482c01', color: 'Light Bluish Grey', attach: { to: 'axle', at: 'axle 0', offset: 26 } })
    // A pin joins the far end holes... a second line of joints keeps the beams together.
    doc = await run(doc, k, 'add_brick', { name: 'cross', part: '3706', attach: { to: 'beam_l', at: 'pin_hole 6', offset: 16 } })
    doc = await run(doc, k, 'add_brick', { name: 'block_l', part: '6536', attach: { to: 'cross', at: 'axle 0', with: 'axle_hole 0', offset: -8 } })
    b = k.build(doc)
    expect(b.ok, JSON.stringify(b.features.filter((f) => !f.ok))).toBe(true)
    const axleBox = b.features.find((f) => f.name === 'axle')!.bbox!
    // Axle 8 is 64 mm (its beveled ends 0.2 mm short of that).
    expect(axleBox[0][1]).toBeCloseTo(-31.8, 1)
    expect(axleBox[1][1]).toBeCloseTo(31.8, 1)
    const wl = b.features.find((f) => f.name === 'wheel_l')!.bbox!
    expect((wl[0][1] + wl[1][1]) / 2).toBeCloseTo(-26, 1)

    const r = await query(doc, k, 'get_bricks', { joints: true })
    expect(r.connections.axle_free).toBeGreaterThanOrEqual(2)
    expect(r.connections.axle_locked).toBeGreaterThanOrEqual(2)
    const wheels = r.turning.find((t: { turns: string[] }) => t.turns.includes('wheel_l'))
    expect(wheels, JSON.stringify(r.turning)).toBeTruthy()
    expect(wheels.turns).toEqual(['axle', 'wheel_l', 'wheel_r'])
    expect(wheels.axis.map(Math.abs)).toEqual([0, 1, 0])

    // Wheels clear the beams; a wheel pushed into a beam is caught.
    doc = await run(doc, k, 'set_checks', { checks: [{ name: 'clear', kind: 'no_overlap', a: 'wheel_l', b: 'beam_l' }] })
    k.build(doc)
    expect(k.checks(doc)[0].ok).toBe(true)
    doc = await run(doc, k, 'update_brick', { name: 'wheel_l', attach: { offset: -18 } })
    k.build(doc)
    expect(k.checks(doc)[0].ok).toBe(false)
  })

  it('pins a beam so it swings, and says when a part does not fit', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'add_brick', { name: 'base', part: '32524' })
    doc = await run(doc, k, 'add_brick', { name: 'pin', part: '3673', attach: { to: 'base', at: 'pin_hole 0' } })
    doc = await run(doc, k, 'add_brick', { name: 'arm', part: '32524', attach: { to: 'pin', at: 'pin 1', with: 'pin_hole 0', angle: 30 } })
    const b = k.build(doc)
    expect(b.ok, JSON.stringify(b.features.filter((f) => !f.ok))).toBe(true)
    const r = await query(doc, k, 'get_bricks')
    expect(r.turning).toHaveLength(1)
    expect(r.turning[0].turns.length + r.turning[0].against.length).toBe(2)
    expect(r.turning[0].via).toContain('pin')

    // A pin does not go into a cross hole.
    doc = await run(doc, k, 'add_brick', { name: 'gear', part: '3647', translate: [50, 0, 0] })
    doc = await run(doc, k, 'add_brick', { name: 'bad', part: '3673', attach: { to: 'gear', at: 'axle_hole 0', with: 'pin 0' } })
    const b2 = k.build(doc)
    expect(b2.features.find((f) => f.name === 'bad')!.error).toMatch(/cross hole/)
  })

  it('follows renames and drops unused part files when bricks are deleted', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'add_brick', { name: 'base', part: '3020' })
    doc = await run(doc, k, 'add_brick', { name: 'top', part: '3001', attach: { to: 'base', at: 'stud 0' } })
    doc = await run(doc, k, 'rename_feature', { name: 'base', to: 'plate' })
    expect((doc.features[1] as { attach: { to: string } }).attach.to).toBe('plate')
    expect(k.build(doc).ok).toBe(true)
    expect(() => applyOp(doc, { cmd: 'delete_features', args: { names: ['plate'] } })).toThrow(/top uses plate/)
    doc = await run(doc, k, 'delete_features', { names: ['top'] })
    expect(doc.ldraw!.files['parts/3001.dat']).toBeUndefined()
    expect(doc.ldraw!.files['parts/3020.dat']).toBeDefined()
    doc = await run(doc, k, 'delete_features', { names: ['plate'] })
    expect(doc.ldraw).toBeUndefined()
  })

  it('puts studs on a printed part and a brick on them', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'box', { name: 'lid', size: [40, 24, 6] })
    doc = await run(doc, k, 'brick_interface', { name: 'lid_studs', kind: 'studs', target: 'lid', at: [[-12, -4, 6], [-4, -4, 6], [4, -4, 6], [12, -4, 6], [-12, 4, 6], [-4, 4, 6], [4, 4, 6], [12, 4, 6]] })
    doc = await run(doc, k, 'add_brick', { name: 'brick', part: '3001', color: 'Yellow', attach: { to: 'lid_studs', at: 'stud 0' } })
    const b = k.build(doc)
    expect(b.ok, JSON.stringify(b.features.filter((f) => !f.ok))).toBe(true)
    const lid = b.features.find((f) => f.name === 'lid_studs')!
    expect(lid.bbox![1][2]).toBeCloseTo(7.7, 2)
    expect(lid.volume!).toBeGreaterThan(40 * 24 * 6)
    const br = b.features.find((f) => f.name === 'brick')!.bbox!
    expect(br[0][2]).toBeCloseTo(6, 2)
    expect(br[0][0]).toBeCloseTo(-16, 2)
    const r = await query(doc, k, 'get_bricks')
    expect(r.warnings).toBeUndefined()
    expect(r.parts).toHaveLength(1)

    // Pin holes cut into a part.
    doc = await run(doc, k, 'box', { name: 'bracket', size: [24, 10, 10], translate: [0, 50, 0] })
    doc = await run(doc, k, 'brick_interface', { name: 'bracket_holes', kind: 'pin_holes', axis: 'Y', target: 'bracket', at: [[-8, 55, 5], [8, 55, 5]], depth: 10 })
    const b2 = k.build(doc)
    const h = b2.features.find((f) => f.name === 'bracket_holes')!
    expect(h.ok).toBe(true)
    expect(h.volume!).toBeLessThan(24 * 10 * 10 - 2 * Math.PI * 2.5 * 2.5 * 9.9)

    // An axle in a printed hole is attached to the printed part and turns in it, with a wheel on it.
    doc = await run(doc, k, 'add_brick', { name: 'ax', part: '3706', attach: { to: 'bracket_holes', at: 'pin_hole 0', offset: 20 } })
    doc = await run(doc, k, 'add_brick', { name: 'wh', part: '3482c01', attach: { to: 'ax', at: 'axle 0', offset: 18 } })
    expect(k.build(doc).ok).toBe(true)
    const r3 = await query(doc, k, 'get_bricks')
    expect(r3.warnings, JSON.stringify([r3.turning, r3.connections, r3.printed_parts])).toBeUndefined()
    expect(r3.turning.length, JSON.stringify([r3.turning, r3.connections, r3.printed_parts, r3.rigid_groups])).toBe(1)
    expect(r3.turning.find((t: { turns: string[] }) => t.turns.includes('wh'))?.against).toContain('bracket_holes')
  })
})
