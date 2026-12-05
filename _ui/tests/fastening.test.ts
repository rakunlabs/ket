import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { INSERTS, SCREWS, stockLength } from '../src/engine/fasteners'
import { Kernel } from '../src/engine/kernel'
import { stdSpec } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

function build(doc: Doc) {
  const k = new Kernel()
  const b = k.build(doc)
  return { k, b, f: (n: string) => b.features.find((x) => x.name === n)! }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function query(doc: Doc, cmd: string, args: unknown = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc) }, parseArgs(def, args) as never)
}

const at = [[-15, -10], [15, -10], [-15, 10], [15, 10]]

/** A 6 mm plate (counterbored M3) on a 20 mm block that can move by parameter shift; the block gets insert holes from the plate. */
function stack(shift: number | string = 0): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'shift', expr: shift }] })
  doc = run(doc, 'box', { name: 'block_raw', size: [50, 40, 20] })
  doc = run(doc, 'box', { name: 'plate_raw', size: [50, 40, 6], translate: [0, 0, 20] })
  doc = run(doc, 'hole', { name: 'plate_holes', target: 'plate_raw', face: { where: '>Z' }, at, kind: 'counterbore', size: 'M3' })
  doc = run(doc, 'transform', { name: 'block_moved', target: 'block_raw', translate: ['shift', 0, 0] })
  doc = run(doc, 'hole', { name: 'block_holes', target: 'block_moved', from: 'plate_holes', kind: 'insert' })
  return doc
}

describe('hole stacks', () => {
  it('drills the from hole on the same axes, an insert hole deep enough for the insert', () => {
    const { k, f } = build(stack())
    expect(f('plate_holes').ok).toBe(true)
    expect(f('block_holes').ok).toBe(true)
    expect(f('block_holes').warnings).toBeUndefined()
    const top = k.holeAxes('plate_holes')
    const bottom = k.holeAxes('block_holes')
    expect(top).toHaveLength(4)
    expect(bottom).toHaveLength(4)
    for (let i = 0; i < 4; i++) {
      // Same line: same x, y; the block's entry is where the axis meets the block (its top at z = 20).
      expect(bottom[i].origin[0]).toBeCloseTo(top[i].origin[0], 6)
      expect(bottom[i].origin[1]).toBeCloseTo(top[i].origin[1], 6)
      expect(top[i].origin[2]).toBeCloseTo(26, 6)
      expect(bottom[i].origin[2]).toBeCloseTo(20, 6)
      expect(bottom[i].dir).toEqual([0, 0, -1])
    }
    expect(top[0]).toMatchObject({ kind: 'counterbore', size: 'M3', d: SCREWS.M3.normal, through: true })
    expect(top[0].depth).toBeCloseTo(6, 6)
    expect(top[0].seat).toBeCloseTo(SCREWS.M3.head_h + 0.2, 6)
    expect(bottom[0]).toMatchObject({ kind: 'insert', d: INSERTS.M3.hole, through: false, size: 'M3' })
    expect(bottom[0].depth_into_target).toBeCloseTo(INSERTS.M3.length + 0.5, 6)
    // Material removed: four insert holes.
    const r = INSERTS.M3.hole / 2
    expect(f('block_holes').volume).toBeCloseTo(50 * 40 * 20 - 4 * Math.PI * r * r * (INSERTS.M3.length + 0.5), 0)
  })

  it('follows when a part moves: axes of the plate stay, the block holes move with the plate', () => {
    // Move the plate instead (a transform after its holes): its axes move, and the block's holes follow.
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'px', expr: 3 }] })
    doc = run(doc, 'box', { name: 'block', size: [50, 40, 20] })
    doc = run(doc, 'box', { name: 'plate_raw', size: [50, 40, 6], translate: [0, 0, 20] })
    doc = run(doc, 'hole', { name: 'plate_holes', target: 'plate_raw', face: { where: '>Z' }, at, kind: 'counterbore', size: 'M3' })
    doc = run(doc, 'transform', { name: 'plate', target: 'plate_holes', translate: ['px', 0, 0] })
    doc = run(doc, 'hole', { name: 'block_holes', target: 'block', from: 'plate_holes', kind: 'tapped' })
    const { k, f } = build(doc)
    expect(f('block_holes').ok).toBe(true)
    const top = k.holeAxes('plate_holes')
    expect(top[0].origin[0]).toBeCloseTo(-15 + 3, 6)
    expect(top[0].body).toBe('plate')
    expect(k.holeAxes('block_holes')[0].origin[0]).toBeCloseTo(-12, 6)
    // Tapped with from: 2 × d deep by default.
    expect(k.holeAxes('block_holes')[0].depth).toBeCloseTo(6, 6)

    const k2 = new Kernel()
    k2.build(run(doc, 'set_parameters', { parameters: [{ name: 'px', expr: 7 }] }))
    expect(k2.holeAxes('block_holes')[0].origin[0]).toBeCloseTo(-8, 6)
  })

  it('warns when an axis of the from hole misses the target', () => {
    // The block moved 30 mm: the two holes at x = +15 still hit it (now spanning -5..55), the two at x = -15 miss.
    const { k, f } = build(stack(30))
    expect(f('block_holes').ok).toBe(true)
    const w = f('block_holes').warnings!.join(' ')
    expect(w).toMatch(/hole 0 of plate_holes misses block_moved: the parts are not aligned/)
    expect(w).toMatch(/hole 2 of plate_holes misses/)
    expect(k.holeAxes('block_holes').map((a) => a.index)).toEqual([1, 3])
    // All miss: an error that says what to do.
    const { f: f2 } = build(stack(100))
    expect(f2('block_holes').ok).toBe(false)
    expect(f2('block_holes').error).toMatch(/not aligned/)
  })

  it('takes face/at or from, and an insert hole on a face', () => {
    let doc = run(emptyDoc(), 'box', { name: 'b', size: [20, 20, 10] })
    const bad = build(run(doc, 'hole', { name: 'h', target: 'b', size: 'M3' })).f('h')
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/give face and at/)
    doc = run(doc, 'hole', { name: 'h', target: 'b', face: { where: '>Z' }, at: [[0, 0]], kind: 'insert', size: 'M4' })
    const { f } = build(doc)
    const r = INSERTS.M4.hole / 2
    expect(f('h').volume).toBeCloseTo(20 * 20 * 10 - Math.PI * r * r * (INSERTS.M4.length + 0.5), 1)
  })
})

describe('fasteners', () => {
  it('picks a stock length for the stack and seats the heads on the counterbore floor', async () => {
    const doc = run(stack(), 'fasteners', { name: 'screws', holes: 'plate_holes' })
    const { k, f } = build(doc)
    expect(f('screws').ok).toBe(true)
    // Under the head: 6 - (3 + 0.2) = 2.8 mm of plate, then the 6.2 mm insert hole, 0.5 short: 8.5 → 8.
    const want = 6 - (SCREWS.M3.head_h + 0.2) + INSERTS.M3.length + 0.5 - 0.5
    expect(stockLength('M3', want, 'down')).toBe(8)
    expect(f('screws').warnings).toBeUndefined()
    expect(f('screws').solids).toBe(4)
    // Head top at the counterbore floor + head height = 22.8 + 3 = 25.8; tip at 22.8 - 8 = 14.8.
    const [lo, hi] = f('screws').bbox!
    expect(hi[2]).toBeCloseTo(26 - 3.2 + 3, 3)
    expect(lo[2]).toBeCloseTo(26 - 3.2 - 8, 3)
    expect(k.fastenerParts('screws')).toEqual([{ kind: 'screw', size: 'M3', designation: 'Socket head cap screw ISO 4762 M3×8', count: 4 }])

    const bom = await query(doc, 'get_bom')
    expect(bom.standard_parts).toEqual([{ kind: 'screw', size: 'M3', designation: 'Socket head cap screw ISO 4762 M3×8', count: 4, bodies: ['screws'] }])
    expect(bom.made_parts).toEqual(['plate_holes', 'block_holes'])

    const lh = await query(doc, 'list_holes', {})
    const plate = lh.holes.find((h: { name: string }) => h.name === 'plate_holes')
    expect(plate.used_by).toEqual(['block_holes', 'screws'])
    expect(lh.holes.find((h: { name: string }) => h.name === 'block_holes').from).toBe('plate_holes')
    expect(lh.fasteners.screws[0].count).toBe(4)
  })

  it('goes through with a nut and washers, rounding up', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'a', size: [30, 30, 5] })
    doc = run(doc, 'box', { name: 'b_raw', size: [30, 30, 5], translate: [0, 0, 5] })
    doc = run(doc, 'hole', { name: 'top', target: 'b_raw', face: { where: '>Z' }, at: [[0, 0]], size: 'M4' })
    doc = run(doc, 'hole', { name: 'bot', target: 'a', from: 'top' })
    doc = run(doc, 'fasteners', { name: 'bolts', holes: 'top', kind: 'bolt', nut: true, washer: true })
    const { k, f } = build(doc)
    expect(f('bot').ok).toBe(true)
    expect(f('bolts').ok).toBe(true)
    // 10 mm stack + 2 washers (0.8) + nut 3.2 + 1 = 15.8 → 16.
    expect(k.fastenerParts('bolts')!.map((x) => [x.designation, x.count])).toEqual([
      ['Hex bolt ISO 4014 M4×16', 1],
      ['Plain washer ISO 7089 M4', 2],
      ['Hex nut ISO 4032 M4', 1],
    ])
    const bom = await query(doc, 'get_bom')
    expect(bom.total_standard).toBe(4)
  })

  it('warns when nothing continues the axis or nothing takes the thread', () => {
    let doc = run(emptyDoc(), 'box', { name: 'p', size: [30, 30, 6] })
    doc = run(doc, 'hole', { name: 'h', target: 'p', face: { where: '>Z' }, at: [[0, 0]], kind: 'counterbore', size: 'M3' })
    doc = run(doc, 'fasteners', { name: 's', holes: 'h' })
    expect(build(doc).f('s').warnings!.join(' ')).toMatch(/no hole continues it.*holds nothing/)

    let d2 = run(emptyDoc(), 'box', { name: 'a', size: [30, 30, 5] })
    d2 = run(d2, 'box', { name: 'b_raw', size: [30, 30, 5], translate: [0, 0, 5] })
    d2 = run(d2, 'hole', { name: 'top', target: 'b_raw', face: { where: '>Z' }, at: [[0, 0]], size: 'M3' })
    d2 = run(d2, 'hole', { name: 'bot', target: 'a', from: 'top' })
    d2 = run(d2, 'fasteners', { name: 's', holes: 'top' })
    expect(build(d2).f('s').warnings!.join(' ')).toMatch(/nothing takes the thread/)

    // A fixed length that bottoms out in the insert, and a short one with too little engagement in a tapped hole.
    const long = build(run(stack(), 'fasteners', { name: 's', holes: 'plate_holes', length: 16 })).f('s')
    expect(long.warnings!.join(' ')).toMatch(/bottoms out/)
    let d3 = run(stack(), 'hole', { name: 'block_holes', target: 'block_moved', from: 'plate_holes', kind: 'tapped', replace: true })
    d3 = run(d3, 'fasteners', { name: 's', holes: 'plate_holes', length: 4 })
    expect(build(d3).f('s').warnings!.join(' ')).toMatch(/thread in the tapped hole/)
  })

  it('rename keeps the stack', () => {
    let doc = run(stack(), 'fasteners', { name: 'screws', holes: 'plate_holes' })
    doc = run(doc, 'rename_feature', { name: 'plate_holes', to: 'lid_holes' })
    expect(doc.features.find((f) => f.name === 'block_holes')).toMatchObject({ from: 'lid_holes' })
    expect(doc.features.find((f) => f.name === 'screws')).toMatchObject({ holes: 'lid_holes' })
    expect(build(doc).f('screws').ok).toBe(true)
  })
})

describe('standoffs', () => {
  it('has catalogue dims, connectors and a BOM designation', async () => {
    const ff = stdSpec('standoff', 'M3', 10)
    expect(ff.dims).toEqual({ d: 3, s: 5.5, length: 10 })
    expect(ff.designation).toBe('Hex standoff M3×10 female-female')
    expect(ff.connectors.map((c) => c.name)).toEqual(['axis', 'bottom', 'top'])
    const mf = stdSpec('standoff', 'm2.5-mf', 8)
    expect(mf.size).toBe('M2.5-MF')
    expect(mf.dims.stud).toBe(5)
    expect(mf.connectors.map((c) => c.name)).toContain('stud_tip')
    expect(() => stdSpec('standoff', 'M4', 10)).toThrow(/M3-MF/)
    expect(() => stdSpec('standoff', 'M3')).toThrow(/length/)

    let doc = run(emptyDoc(), 'std_part', { name: 'so', kind: 'standoff', size: 'M3', length: 10 })
    doc = run(doc, 'std_part', { name: 'so2', kind: 'standoff', size: 'M3-MF', length: 10, translate: [10, 0, 0] })
    const { f } = build(doc)
    expect(f('so').ok).toBe(true)
    expect(f('so').bbox![1][2]).toBeCloseTo(10, 6)
    expect(f('so2').bbox![0][2]).toBeCloseTo(-6, 6)
    const bom = await query(doc, 'get_bom')
    expect(bom.standard_parts.map((r: { designation: string }) => r.designation)).toEqual(['Hex standoff M3×10 female-female', 'Hex standoff M3×10+6 male-female'])
    const found = await query(emptyDoc(), 'find_std_parts', { kind: 'standoff', shaft: 3 })
    expect(found.parts.map((p: { size: string }) => p.size)).toEqual(['M3', 'M3-MF'])
  })
})
