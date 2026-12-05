import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { BEARINGS, stdSpec } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

function build(doc: Doc) {
  const k = new Kernel()
  const b = k.build(doc)
  return { k, b, f: (n: string) => b.features.find((x) => x.name === n)! }
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

const center = (b: [number[], number[]]) => b[0].map((v, i) => (v + b[1][i]) / 2)

describe('std_part', () => {
  it('makes a 608 bearing with its catalogue sizes', () => {
    const { f } = build(run(emptyDoc(), 'std_part', { name: 'brg', kind: 'bearing', size: '608' }))
    expect(f('brg').ok).toBe(true)
    expect(f('brg').bbox).toEqual([[-11, -11, 0], [11, 11, 7]])
    const ring = Math.PI * (11 * 11 - 4 * 4) * 7
    // The ring minus the shallow recess between the races on both sides.
    expect(f('brg').volume!).toBeLessThan(ring)
    expect(f('brg').volume!).toBeGreaterThan(ring * 0.9)
    expect(f('brg').solids).toBe(1)
  })

  it('turns to an axis and builds every kind', () => {
    let doc = emptyDoc()
    doc = run(doc, 'std_part', { name: 'lm', kind: 'linear_bearing', size: 'LM8UU', axis: 'X' })
    doc = run(doc, 'std_part', { name: 'rail', kind: 'extrusion', size: '2040', length: 100 })
    doc = run(doc, 'std_part', { name: 'rod', kind: 'rod', size: '8', length: 50, chamfer: 0.5 })
    doc = run(doc, 'std_part', { name: 'nut', kind: 'nut', size: 'M8' })
    doc = run(doc, 'std_part', { name: 'wsh', kind: 'washer', size: 'M3' })
    doc = run(doc, 'std_part', { name: 'scr', kind: 'screw', size: 'M3', length: 12 })
    doc = run(doc, 'std_part', { name: 'blt', kind: 'bolt', size: 'M10', length: 30 })
    const { f } = build(doc)
    for (const n of ['lm', 'rail', 'rod', 'nut', 'wsh', 'scr', 'blt']) expect(f(n).error).toBeUndefined()
    expect(f('lm').bbox).toEqual([[0, -7.5, -7.5], [24, 7.5, 7.5]])
    expect(f('rail').bbox).toEqual([[-10, -20, 0], [10, 20, 100]])
    // Slots and bores take material out of the 20 × 40 block.
    expect(f('rail').volume!).toBeLessThan(20 * 40 * 100 * 0.8)
    expect(f('nut').bbox![1][2]).toBeCloseTo(6.8, 3)
    expect(f('wsh').bbox![1][0]).toBeCloseTo(3.5, 3)
    expect(f('scr').bbox![0][2]).toBeCloseTo(-12, 3)
    expect(f('scr').bbox![1][2]).toBeCloseTo(3, 3)
    expect(f('blt').bbox![0][2]).toBeCloseTo(-30, 3)
  })

  it('says which sizes there are', () => {
    expect(() => run(emptyDoc(), 'std_part', { name: 'b', kind: 'bearing', size: '9999' })).toThrow(/unknown bearing "9999"; sizes: .*608/)
    expect(() => run(emptyDoc(), 'std_part', { name: 's', kind: 'screw', size: 'M3' })).toThrow(/needs length/)
    expect(() => run(emptyDoc(), 'std_part', { name: 'n', kind: 'nut', size: 'M7' })).toThrow(/M2, M2.5, M3/)
  })
})

describe('mate', () => {
  it('puts a shaft concentric through a bearing bore', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'std_part', { name: 'brg', kind: 'bearing', size: '608', translate: [30, 20, 5] })
    doc = run(doc, 'cylinder', { name: 'shaft', r: 4, h: 40, axis: 'X' })
    doc = run(doc, 'transform', { name: 'shaft_in', target: 'shaft', mate: { to: 'brg', to_connector: { name: 'bore' }, connector: { face: { type: 'cylinder' } }, kind: 'concentric' } })
    const { k, f } = build(doc)
    expect(f('shaft_in').error).toBeUndefined()
    // The shaft's axis is the bearing's: both centers coincide, shaft vertical.
    expect(center(f('shaft_in').bbox!)).toEqual(center(f('brg').bbox!).map((v) => expect.closeTo(v, 4)))
    expect(f('shaft_in').bbox![1][2] - f('shaft_in').bbox![0][2]).toBeCloseTo(40, 4)
    // Same diameter: they touch, they do not overlap.
    expect((k.overlapOf('shaft_in', 'brg') as { volume: number }).volume).toBeLessThan(1e-3)
    const c = await query(doc, 'list_connectors', { name: 'shaft_in', selector: { type: 'cylinder' } }, k)
    expect(c.mate.across).toBe(0)
    expect(c.mate.axis_angle).toBe(0)
    expect(c.faces[0]).toMatchObject({ type: 'cylinder', radius: 4, z: [0, 0, 1], hole: false })
  })

  it('slides along the axis with offset and follows the bearing', () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'bx', expr: 10 }] })
    doc = run(doc, 'std_part', { name: 'brg', kind: 'bearing', size: '625', axis: 'Y', translate: ['bx', 0, 0] })
    doc = run(doc, 'std_part', { name: 'axle', kind: 'rod', size: '5', length: 30, mate: { to: 'brg', to_connector: { name: 'bore' }, connector: { name: 'axis' }, kind: 'concentric', offset: 5 } })
    let { f } = build(doc)
    expect(f('axle').bbox![0][0]).toBeCloseTo(7.5, 4)
    expect(f('axle').bbox![1][0]).toBeCloseTo(12.5, 4)
    // Bearing bore middle at y = 2.5; the rod's middle 5 mm further along +Y.
    expect(center(f('axle').bbox!)[1]).toBeCloseTo(7.5, 4)
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'bx', expr: 40 }] })
    ;({ f } = build(doc))
    expect(center(f('axle').bbox!)[0]).toBeCloseTo(40, 4)
  })

  it('fastens a box on top of another, touching and not overlapping', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'base', size: [60, 40, 10], translate: [5, 5, 0] })
    doc = run(doc, 'box', { name: 'block', size: [20, 10, 8], rotate: [90, 0, 0] })
    doc = run(doc, 'transform', { name: 'block_on', target: 'block', mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Y' } }, kind: 'fastened' } })
    const { k, f } = build(doc)
    expect(f('block_on').error).toBeUndefined()
    const bb = f('block_on').bbox!
    expect(bb[0][2]).toBeCloseTo(10, 4)
    expect(bb[1][2]).toBeCloseTo(18, 4)
    expect(center(bb)[0]).toBeCloseTo(5, 4)
    expect(center(bb)[1]).toBeCloseTo(5, 4)
    expect(k.overlapOf('block_on', 'base').volume).toBeLessThan(1e-6)
    expect(k.distanceOf('block_on', 'base')).toBeLessThan(1e-6)
    // A planar mate with a gap and an in-plane offset.
    doc = run(doc, 'instance', { name: 'block_2', of: 'block_on', mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'planar', offset: 2, offset_uv: [15, -10], angle: 90 } })
    const r = build(doc)
    const b2 = r.f('block_2').bbox!
    expect(b2[0][2]).toBeCloseTo(12, 4)
    expect(center(b2)[0]).toBeCloseTo(20, 4)
    expect(center(b2)[1]).toBeCloseTo(-5, 4)
    // Turned 90° about Z: the 20 mm side now runs along Y.
    expect(b2[1][1] - b2[0][1]).toBeCloseTo(20, 4)
  })

  it('seats a screw head on a counterbore floor through a hole', () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'plate', size: [30, 30, 8] })
    doc = run(doc, 'hole', { name: 'plate_h', target: 'plate', face: { where: '>Z' }, at: [[5, 0]], kind: 'counterbore', size: 'M3' })
    doc = run(doc, 'std_part', { name: 'scr', kind: 'screw', size: 'M3', length: 10, mate: { to: 'plate_h', to_connector: { face: { type: 'cylinder', near: [7.95, 0, 7] }, at: 'start' }, connector: { name: 'head_seat' }, kind: 'concentric', flip: true } })
    const { k, f } = build(doc)
    expect(f('scr').error).toBeUndefined()
    const bb = f('scr').bbox!
    // Head (k = 3) sits on the floor of the counterbore (3.2 deep): its top 0.2 below the face.
    expect(bb[1][2]).toBeCloseTo(8 - 3.2 + 3, 3)
    expect(center(bb)[0]).toBeCloseTo(5, 4)
    expect(k.overlapOf('scr', 'plate_h').volume).toBeLessThan(1e-3)
  })

  it('says what a selector matched when it cannot make a connector', () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'base', size: [20, 20, 5] })
    doc = run(doc, 'box', { name: 'cube', size: [5, 5, 5] })
    doc = run(doc, 'transform', { name: 'c1', target: 'cube', mate: { to: 'base', to_connector: { face: { where: '#Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    let r = build(doc)
    expect(r.f('c1').error).toMatch(/matches 4 faces of "base" \(4 plane\) \(it has 6\); they are not one plane/)
    doc = run(doc, 'transform', { name: 'c1', target: 'cube', replace: true, mate: { to: 'base', to_connector: { face: { type: 'cylinder' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    r = build(doc)
    expect(r.f('c1').error).toMatch(/matches 0 faces of "base"/)
    doc = run(doc, 'transform', { name: 'c1', target: 'cube', replace: true, mate: { to: 'base', to_connector: { name: 'bore' }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    expect(build(doc).f('c1').error).toMatch(/not a std_part/)
    doc = run(doc, 'transform', { name: 'c1', target: 'cube', replace: true, translate: [1, 0, 0], mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    expect(build(doc).f('c1').error).toMatch(/use mate or translate/)
  })

  it('keeps the other body, and follows renames', () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'base', size: [20, 20, 5] })
    doc = run(doc, 'box', { name: 'cube', size: [5, 5, 5] })
    doc = run(doc, 'transform', { name: 'c1', target: 'cube', mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    const { b } = build(doc)
    expect(b.bodies).toEqual(['base', 'c1'])
    expect(() => run(doc, 'delete_features', { names: ['base'] })).toThrow(/c1 uses base/)
    doc = run(doc, 'rename_feature', { name: 'base', to: 'plate' })
    expect((doc.features.find((f) => f.name === 'c1') as { mate: { to: string } }).mate.to).toBe('plate')
  })
})

describe('find_std_parts and get_bom', () => {
  it('has examples that parse', () => {
    for (const n of ['std_part', 'list_connectors', 'find_std_parts', 'transform', 'instance']) for (const ex of command(n)!.examples ?? []) expect(() => parseArgs(command(n)!, ex)).not.toThrow()
  })
  it('finds bearings for a shaft, with fits', async () => {
    const r = await query(emptyDoc(), 'find_std_parts', { kind: 'bearing', shaft: 8 })
    expect(r.parts.map((p: { size: string }) => p.size)).toEqual(['608'])
    expect(r.parts[0].fit.housing).toBe('H7')
    expect(r.parts[0].fit.shaft).toBe('k6')
    const small = await query(emptyDoc(), 'find_std_parts', { kind: 'bearing', shaft: 12, max_od: 25 })
    expect(small.parts.map((p: { size: string }) => p.size).sort()).toEqual(['6801', '6901'])
    const m3 = await query(emptyDoc(), 'find_std_parts', { shaft: 3 })
    expect(new Set(m3.parts.map((p: { kind: string }) => p.kind))).toEqual(new Set(['bearing', 'rod', 'nut', 'washer', 'screw', 'bolt', 'standoff']))
    expect((await query(emptyDoc(), 'find_std_parts', { kind: 'bearing', shaft: 7 })).hint).toMatch(/608/)
    expect(Object.keys(BEARINGS).length).toBeGreaterThanOrEqual(22)
    expect(stdSpec('bearing', '6204').dims).toEqual({ d: 20, D: 47, B: 14 })
  })

  it('lists standard parts by designation and the made parts', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'frame', size: [40, 40, 10] })
    doc = run(doc, 'std_part', { name: 's1', kind: 'screw', size: 'M3', length: 10, translate: [10, 10, 10] })
    doc = run(doc, 'instance', { name: 's2', of: 's1', translate: [-20, 0, 0] })
    doc = run(doc, 'std_part', { name: 'b1', kind: 'bearing', size: '608' })
    doc = run(doc, 'transform', { name: 'b1_up', target: 'b1', translate: [0, 0, 10] })
    doc = run(doc, 'std_part', { name: 'cutter', kind: 'rod', size: '5', length: 20 })
    doc = run(doc, 'boolean', { name: 'frame_cut', op: 'cut', target: 'frame', tools: ['cutter'] })
    const r = await query(doc, 'get_bom')
    expect(r.standard_parts).toEqual([
      { kind: 'bearing', size: '608', designation: 'Deep groove ball bearing 608 (8×22×7)', count: 1, bodies: ['b1_up'] },
      { kind: 'screw', size: 'M3', designation: 'Socket head cap screw ISO 4762 M3×10', count: 2, bodies: ['s1', 's2'] },
    ])
    expect(r.made_parts).toEqual(['frame_cut'])
    expect(r.not_counted[0]).toMatch(/cutter/)
  })
})
