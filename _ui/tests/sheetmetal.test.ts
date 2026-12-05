import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function query(doc: Doc, cmd: string, args: unknown, extra: Partial<Ctx> = {}): Promise<any> {
  const def = command(cmd)!
  const k = new Kernel()
  return def.run!({ doc, kernel: localKernel(k, doc), ...extra }, parseArgs(def, args) as never)
}

function build(doc: Doc) {
  const k = new Kernel()
  const b = k.build(doc)
  return { k, b, f: (n: string) => b.features.find((x) => x.name === n)! }
}

// T = 2, R = 2, K = 0.44: a 50 × 30 base with two 90° up flanges of 20 mm outside on ±X.
const T = 2
const R = 2
const K = 0.44
const BA = (Math.PI / 2) * (R + K * T)
const OSSB = (R + T) * Math.tan(Math.PI / 4)
const flatLength = 50 - 2 * OSSB + 2 * (20 - OSSB + BA)

const bracket = (k = K) =>
  run(emptyDoc(), 'sheet_metal', { name: 'bracket', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, bend_radius: R, k_factor: k, flanges: [{ edge: '+X', length: 20 }, { edge: '-X', length: 20 }] })

describe('sheet_metal', () => {
  it('folds a U bracket to its outside dimensions', () => {
    const { f } = build(bracket())
    const s = f('bracket')
    expect(s.ok).toBe(true)
    expect(s.warnings).toBeUndefined()
    expect(s.solids).toBe(1)
    const [lo, hi] = s.bbox!
    expect(lo[0]).toBeCloseTo(-25, 4)
    expect(hi[0]).toBeCloseTo(25, 4)
    expect(hi[1] - lo[1]).toBeCloseTo(30, 4)
    expect(lo[2]).toBeCloseTo(0, 4)
    expect(hi[2]).toBeCloseTo(20, 4)
    // Base, two straight legs and two quarter-cylinder shells.
    const v = (50 - 2 * OSSB) * 30 * T + 2 * (20 - OSSB) * 30 * T + 2 * (Math.PI / 2) * 30 * T * (R + T / 2)
    expect(s.volume).toBeCloseTo(v, 1)
  })

  it('unfolds to the hand-calculated flat length with a bend table', async () => {
    const r = await query(bracket(), 'export_flat', { body: 'bracket' })
    expect(flatLength).toBeCloseTo(83.0478, 3)
    expect(r.size[0]).toBeCloseTo(flatLength, 2)
    expect(r.size[1]).toBeCloseTo(30, 2)
    expect(r.area).toBeCloseTo(flatLength * 30, 0)
    expect(r.loop_count).toEqual({ outlines: 1, holes: 0 })
    expect(r.bend_table).toHaveLength(2)
    expect(r.bend_table[0].bend_allowance).toBeCloseTo(BA, 3)
    expect(r.bend_table[0].bend_deduction).toBeCloseTo(2 * OSSB - BA, 3)
    expect(r.bend_lines).toHaveLength(2)
    expect(r.warnings).toBeUndefined()
  })

  it('keeps the solid volume equal to flat area × T when K = 0.5 (the neutral axis is the mid-plane)', async () => {
    const doc = bracket(0.5)
    const r = await query(doc, 'export_flat', { body: 'bracket' })
    expect(r.volume_check.flat_area_times_T).toBeCloseTo(r.volume_check.body_volume, 0)
  })

  it('carries holes cut into the base and a flange into the flat, and warns when one is near a bend', async () => {
    let doc = bracket()
    doc = run(doc, 'hole', { name: 'base_hole', target: 'bracket', face: { where: '<Z' }, at: [[0, 0]], d: 6 })
    // In the +X flange: a hole in its outside face, 12 mm up (2 + R + ... clear of the bend zone that ends at z = 4).
    doc = run(doc, 'hole', { name: 'holes', target: 'base_hole', face: { where: '>X' }, at: [[0, 0]], d: 4, depth: 3 })
    const { f } = build(doc)
    expect(f('holes').ok).toBe(true)
    const r = await query(doc, 'export_flat', { body: 'holes' })
    expect(r.loop_count).toEqual({ outlines: 1, holes: 2 })
    // Each hole removes its area (tessellated circles: within a percent).
    const holeArea = Math.PI * 9 + Math.PI * 4
    expect(r.area).toBeCloseTo(flatLength * 30 - holeArea, -1)
    expect(Math.abs(r.area - (flatLength * 30 - holeArea))).toBeLessThan(holeArea * 0.02)
    expect(r.warnings).toBeUndefined()

    // A hole right next to the bend.
    const near = run(bracket(), 'hole', { name: 'h', target: 'bracket', face: { where: '<Z' }, at: [[19, 0]], d: 3 })
    const w = await query(near, 'export_flat', { body: 'h' })
    expect(w.warnings.join(' ')).toMatch(/from the bend on \+X/)
  })

  it('puts the hole of a flange where the flange unfolds', async () => {
    let doc = bracket()
    doc = run(doc, 'hole', { name: 'h', target: 'bracket', face: { where: '>X' }, at: [[0, 0]], d: 4, depth: 3 })
    const r = await query(doc, 'export_flat', { body: 'h' })
    const hole = r.loops.find((l: [number, number][]) => {
      const xs = l.map((p) => p[0])
      return Math.max(...xs) - Math.min(...xs) < 5
    })
    expect(hole).toBeDefined()
    // Hole center: up the flange by 12 from the outside of the base: in the flat, the flange flat part starts after
    // the bend zone; its A side (outside) is z from OSSB = 4 → 12 is 8 mm into the straight part.
    const cx = hole.reduce((s: number, p: number[]) => s + p[0], 0) / hole.length
    const start = 25 - OSSB + BA
    expect(cx).toBeCloseTo(start + (12 - OSSB), 1)
  })

  it('makes a closed tray with corner gaps and reliefs, chained bends, and warns about short flanges', async () => {
    const doc = run(emptyDoc(), 'sheet_metal', {
      name: 'tray',
      profile: { kind: 'rect', w: 120, h: 80 },
      thickness: 1.5,
      flanges: [
        { edge: '+X', length: 25 },
        { edge: '-X', length: 25 },
        { edge: '+Y', length: 25, then: [{ length: 10 }] },
        { edge: '-Y', length: 4 },
      ],
    })
    const { f } = build(doc)
    expect(f('tray').ok).toBe(true)
    expect(f('tray').solids).toBe(1)
    expect(f('tray').warnings?.join(' ')).toMatch(/shorter than a press brake holds/)
    const r = await query(doc, 'export_flat', { body: 'tray' })
    expect(r.loop_count.outlines).toBe(1)
    expect(r.bend_table).toHaveLength(5)
    const total = r.strip_lengths.find((s: { flange: string }) => s.flange === '+Y')
    expect(total.outside_lengths).toEqual([25, 10])
  })

  it('places down flanges below the base and refuses bad input with a reason', () => {
    const doc = run(emptyDoc(), 'sheet_metal', { name: 'z', profile: { kind: 'rect', w: 40, h: 20 }, thickness: 1, flanges: [{ edge: '+X', length: 10, direction: 'down' }] })
    const { f } = build(doc)
    expect(f('z').bbox![0][2]).toBeCloseTo(-9, 4)
    expect(f('z').bbox![1][2]).toBeCloseTo(1, 4)

    const bad = (flanges: unknown, extra = {}) => build(run(emptyDoc(), 'sheet_metal', { name: 's', profile: { kind: 'rect', w: 40, h: 20 }, thickness: 1, flanges, ...extra })).f('s')
    expect(bad([{ edge: '+X', length: 1 }]).error).toMatch(/shorter than its bend setbacks/)
    expect(bad([{ edge: '+X', length: 10 }, { edge: 1, length: 10 }]).error).toMatch(/already has a flange/)
    expect(bad([{ edge: '+X', length: 10, angle: 180 }]).error).toMatch(/between 0 and 180/)
    expect(bad([{ edge: '+X', length: 10 }], { bend_radius: 0.5 }).warnings?.join(' ')).toMatch(/under the thickness/)
  })

  it('unfolds a placed part and a polygon base by edge index', async () => {
    let doc = run(emptyDoc(), 'sheet_metal', { name: 'b', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, bend_radius: R, flanges: [{ edge: '+X', length: 20 }, { edge: '-X', length: 20 }], rotate: [90, 0, 30], translate: [100, 20, 5] })
    doc = run(doc, 'hole', { name: 'bh', target: 'b', face: { type: 'plane', near: [100, 20 + 0, 5] }, at: [[0, 0]], d: 6 })
    const r = await query(doc, 'export_flat', { body: 'bh' })
    expect(r.size[0]).toBeCloseTo(flatLength, 2)
    expect(r.loop_count).toEqual({ outlines: 1, holes: 1 })

    const tri = run(emptyDoc(), 'sheet_metal', { name: 't', profile: { kind: 'polygon', points: [[0, 0], [60, 0], [60, 40], [0, 40], [-20, 20]] }, thickness: 1, flanges: [{ edge: 0, length: 15 }, { edge: 3, length: 10, direction: 'down' }] })
    const { f } = build(tri)
    expect(f('t').ok).toBe(true)
    const p = await query(tri, 'export_flat', { body: 't' })
    expect(p.loop_count.outlines).toBe(1)
    expect(p.bend_table.map((b: { flange: string }) => b.flange)).toEqual(['edge 0', 'edge 3'])
    expect(p.volume_check.body_volume).toBeGreaterThan(0)
  })

  it('refuses to unfold a body that is not sheet metal', async () => {
    const doc = run(emptyDoc(), 'box', { name: 'b', size: [10, 10, 10] })
    await expect(query(doc, 'export_flat', { body: 'b' })).rejects.toThrow(/does not come from a sheet_metal/)
  })

  it('writes CUT and BEND layers to the DXF', async () => {
    let file = ''
    let text = ''
    await query(bracket(), 'export_flat', { body: 'bracket' }, {
      download: async (name, blob) => {
        file = name
        text = await blob.text()
        return name
      },
    })
    expect(file).toBe('bracket-flat.dxf')
    expect(text).toMatch(/\nCUT\n/)
    expect(text).toMatch(/\nBEND\n/)
    expect(text).toMatch(/UP 90° R2/)
    // Bend notes sit on the BEND layer with the line.
    expect(text).toMatch(/TEXT\n8\nBEND\n[\s\S]*UP 90° R2/)
  })

  it('unrolls a slot cut through a bend at the neutral radius', async () => {
    // Box through the +X bend: base x 15..21 (6 mm flat), the whole bend, flange z 4..12 (8 mm flat).
    let doc = bracket()
    doc = run(doc, 'box', { name: 'cutter', size: [11, 4, 13], translate: [20.5, 0, -1] })
    doc = run(doc, 'boolean', { name: 'slotted', op: 'cut', target: 'bracket', tools: ['cutter'] })
    const r = await query(doc, 'export_flat', { body: 'slotted' })
    expect(r.loop_count).toEqual({ outlines: 1, holes: 1 })
    const hole = r.loops.find((l: [number, number][]) => Math.max(...l.map((p) => p[1])) < 10)
    const xs = hole.map((p: number[]) => p[0])
    const ys = hole.map((p: number[]) => p[1])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6 + BA + 8, 1)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(4, 1)
    // In the flat the slot starts 15 mm from the base center (x = 15 → flat x = 15).
    expect(Math.min(...xs)).toBeCloseTo(15, 1)
    expect(r.area).toBeCloseTo(flatLength * 30 - 4 * (14 + BA), 0)

    // The same slot through a down bend, on a placed part: same flat length.
    let dn = run(emptyDoc(), 'sheet_metal', { name: 'd', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, bend_radius: R, flanges: [{ edge: '+X', length: 20, direction: 'down' }], translate: [5, 0, 0] })
    dn = run(dn, 'box', { name: 'cutter', size: [11, 4, 13], translate: [25.5, 6, -10] })
    dn = run(dn, 'boolean', { name: 'ds', op: 'cut', target: 'd', tools: ['cutter'] })
    const q = await query(dn, 'export_flat', { body: 'ds' })
    expect(q.loop_count).toEqual({ outlines: 1, holes: 1 })
    const h2 = q.loops.find((l: [number, number][]) => Math.max(...l.map((p) => p[0])) - Math.min(...l.map((p) => p[0])) < 30)
    const x2 = h2.map((p: number[]) => p[0])
    const y2 = h2.map((p: number[]) => p[1])
    expect(Math.max(...x2) - Math.min(...x2)).toBeCloseTo(6 + BA + 8, 1)
    expect((Math.max(...y2) + Math.min(...y2)) / 2).toBeCloseTo(6, 1)
  })

  it('folds hems: closed (R = T/2) and open with a gap, with the hem allowance in the flat', async () => {
    const hemDoc = (hem: unknown) =>
      run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, bend_radius: R, flanges: [{ edge: '+X', length: 20, then: [{ length: 8, hem }] }] })
    for (const [hem, Rh] of [['closed', T / 2], [{ kind: 'open', gap: 3 }, 1.5]] as const) {
      const doc = hemDoc(hem)
      const { f } = build(doc)
      expect(f('h').ok).toBe(true)
      expect(f('h').solids).toBe(1)
      // The hem leg folds back inside: outside width stays 25 + ... the outside of the flange at x = 25.
      expect(f('h').bbox![1][0]).toBeCloseTo(25, 3)
      expect(f('h').bbox![1][2]).toBeCloseTo(20, 3)
      const r = await query(doc, 'export_flat', { body: 'h' })
      const BAh = Math.PI * (Rh + K * T)
      // Strip: base side setback, 90° bend, flange (20 − OSSB − (Rh + T)), hem fold, hem leg (8 − (Rh + T)).
      const strip = BA + (20 - OSSB - (Rh + T)) + BAh + (8 - (Rh + T))
      expect(r.size[0]).toBeCloseTo(50 + strip - OSSB, 2)
      expect(r.bend_table[1].angle).toBe(180)
      expect(r.bend_table[1].hem).toBe(typeof hem === 'string' ? hem : hem.kind)
      expect(r.loop_count.outlines).toBe(1)
    }
    expect(build(hemDoc('closed')).f('h').warnings?.join(' ')).toMatch(/closed hem/)
    const bad = build(run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, flanges: [{ edge: '+X', length: 20, then: [{ length: 8, hem: { kind: 'closed', gap: 1 } }] }] })).f('h')
    expect(bad.error).toMatch(/closed hem has no gap/)
  })

  it('bends a teardrop hem past 180° with BA over the actual angle', async () => {
    // Hand computed for φ = 30° (a 210° teardrop), R = 2, T = 2, gap 0.2:
    // leg t = (R(1 + cos φ) − g) / sin φ, reach L = (R + T)(1 + sin φ) + t·cos φ.
    const phi = Math.PI / 6
    const t = (2 * (1 + Math.cos(phi)) - 0.2) / Math.sin(phi)
    const L = 4 * (1 + Math.sin(phi)) + t * Math.cos(phi)
    expect(t).toBeCloseTo(7.0641, 3)
    expect(L).toBeCloseTo(12.1177, 3)
    const doc = run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, bend_radius: R, flanges: [{ edge: '+X', length: 20, then: [{ length: L, hem: { kind: 'teardrop', radius: 2, gap: 0.2 } }] }] })
    const { f } = build(doc)
    expect(f('h').ok).toBe(true)
    expect(f('h').solids).toBe(1)
    expect(f('h').warnings?.join(' ')).toMatch(/teardrop hem 210\.0°/)
    expect(f('h').warnings?.join(' ')).not.toMatch(/collide/)
    expect(f('h').bbox![1][0]).toBeCloseTo(25, 3)
    expect(f('h').bbox![1][2]).toBeCloseTo(20, 3)
    const r = await query(doc, 'export_flat', { body: 'h' })
    const BAt = ((210 * Math.PI) / 180) * (2 + K * T)
    const strip = BA + (20 - OSSB - (2 + T)) + BAt + t
    expect(r.size[0]).toBeCloseTo(50 + strip - OSSB, 2)
    expect(r.bend_table[1]).toMatchObject({ hem: 'teardrop', angle: 210, tip_gap: 0.2 })
    expect(r.bend_table[1].bend_allowance).toBeCloseTo(BAt, 2)
    expect(r.bend_lines[1].label).toMatch(/HEM TEARDROP 210°/)
    expect(r.loop_count.outlines).toBe(1)

    const err = (hem: unknown, extra: object = {}) =>
      build(run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, flanges: [{ edge: '+X', length: 20, then: [{ length: 12, hem, ...extra }] }] })).f('h').error
    expect(err('teardrop', { angle: 210 })).toMatch(/leave angle out/)
    expect(build(run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, flanges: [{ edge: '+X', length: 20, then: [{ length: 5, hem: 'teardrop' }] }] })).f('h').error).toMatch(/too short for a teardrop/)
    expect(build(run(emptyDoc(), 'sheet_metal', { name: 'h', profile: { kind: 'rect', w: 50, h: 30 }, thickness: T, flanges: [{ edge: '+X', length: 20, then: [{ length: 12, hem: 'teardrop' }, { length: 10 }] }] })).f('h').error).toMatch(/ends the flange/)
    expect(err({ kind: 'teardrop', gap: 0 })).toMatch(/gap must be > 0/)
  })

  it('unfolds through transform, mirror and pattern, picking a copy by instance', async () => {
    let doc = run(bracket(), 'hole', { name: 'h', target: 'bracket', face: { where: '<Z' }, at: [[-10, 0]], d: 6 })
    doc = run(doc, 'transform', { name: 'moved', target: 'h', rotate: [90, 0, 45], translate: [10, 200, 30] })
    const t = await query(doc, 'export_flat', { body: 'moved' })
    expect(t.size[0]).toBeCloseTo(flatLength, 2)
    expect(t.loop_count).toEqual({ outlines: 1, holes: 1 })

    // Mirror: the image is the same part mirrored, so its flat is the original's mirror image... unfolded in its own frame, it is the original.
    const m = run(doc, 'mirror', { name: 'pair', target: 'moved', plane: 'YZ', offset: 60 })
    await expect(query(m, 'export_flat', { body: 'pair' })).rejects.toThrow(/give instance 0\.\.1/)
    for (const instance of [0, 1]) {
      const r = await query(m, 'export_flat', { body: 'pair', instance })
      expect(r.size[0]).toBeCloseTo(flatLength, 2)
      expect(r.loop_count).toEqual({ outlines: 1, holes: 1 })
      expect(r.area).toBeCloseTo(t.area, 0)
    }

    // A linear pattern, then a cut through one copy only: each copy unfolds with its own holes.
    let pat = run(doc, 'pattern', { name: 'row', target: 'moved', kind: 'linear', count: 3, step: [100, 0, 0] })
    pat = run(pat, 'box', { name: 'c', size: [4, 4, 200], translate: [210, 200, -50] })
    pat = run(pat, 'boolean', { name: 'rowcut', op: 'cut', target: 'row', tools: ['c'] })
    const r0 = await query(pat, 'export_flat', { body: 'rowcut', instance: 0 })
    const r2 = await query(pat, 'export_flat', { body: 'rowcut', instance: 2 })
    expect(r0.size[0]).toBeCloseTo(flatLength, 2)
    expect(r0.loop_count.outlines).toBe(1)
    expect(r2.area).toBeLessThan(r0.area - 1)
    await expect(query(pat, 'export_flat', { body: 'rowcut', instance: 3 })).rejects.toThrow(/copies 0\.\.2/)
    await expect(query(doc, 'export_flat', { body: 'moved', instance: 1 })).rejects.toThrow(/leave instance out/)
  })

  it('closes corners with a mitre and drills round corner reliefs', async () => {
    const box = (extra: object) =>
      run(emptyDoc(), 'sheet_metal', { name: 'b', profile: { kind: 'rect', w: 60, h: 40 }, thickness: 1, flanges: [{ edge: '+X', length: 15 }, { edge: '-X', length: 15 }, { edge: '+Y', length: 15 }, { edge: '-Y', length: 15 }], ...extra })
    const open = build(box({}))
    const closed = build(box({ corner: 'closed', corner_gap: 0.2 }))
    const c = closed.f('b')
    expect(c.ok).toBe(true)
    expect(c.warnings).toBeUndefined()
    expect(c.solids).toBe(1)
    // Each of the 8 leg ends runs on to the mitre: more material than the open box.
    expect(c.volume!).toBeGreaterThan(open.f('b').volume! + 8 * 1 * 1)
    const r = await query(box({ corner: 'closed', corner_gap: 0.2 }), 'export_flat', { body: 'b' })
    const o = await query(box({}), 'export_flat', { body: 'b' })
    expect(r.loop_count.outlines).toBe(1)
    expect(r.area).toBeGreaterThan(o.area + 8)
    expect(r.volume_check.flat_area_times_T).toBeGreaterThan(o.volume_check.flat_area_times_T)

    const round = box({ corner_relief: { kind: 'round', radius: 1.5 } })
    const rb = build(round)
    expect(rb.f('b').ok).toBe(true)
    expect(rb.f('b').volume!).toBeLessThan(open.f('b').volume! - 1)
    const rf = await query(round, 'export_flat', { body: 'b' })
    expect(rf.loop_count.outlines).toBe(1)
    expect(rf.area).toBeLessThan(o.area - 1)

    const bad = build(run(emptyDoc(), 'sheet_metal', { name: 'b', profile: { kind: 'rect', w: 60, h: 40 }, thickness: 1, corner: 'closed', flanges: [{ edge: '+X', length: 15, angle: 60 }, { edge: '+Y', length: 15 }] })).f('b')
    expect(bad.error).toMatch(/closed corner needs 90° first bends/)
  })
})

