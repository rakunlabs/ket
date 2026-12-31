// Origami: the folds keep the sheet in one piece (creases stay joined all
// the way), layers stack without passing through each other, Play poses the
// pieces where a rebuild puts them, and folds that cannot be made say why.
import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs, type RenderOptions } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { packMeshes, unpackColors } from '../src/engine/mesh-pack'
import { type FoldPose, type OrigamiFeature, facetPose, solveOrigami } from '../src/engine/origami'
import { drivenPose, rotate } from '../src/engine/physics'
import { presentationProblems, tourDrive, tourSlots } from '../src/engine/presentation'
import { PAPER_PLANE } from './fixtures/paper-plane'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
async function query(doc: Doc, cmd: string, args: unknown = {}, extra: Partial<Ctx> = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc), ...extra }, parseArgs(def, args) as never)
}
const plane = () => PAPER_PLANE.reduce((d, [cmd, args]) => run(d, cmd, args), emptyDoc())
const sheet = (folds: unknown[], extra = {}) => run(emptyDoc(), 'origami', { name: 'p', paper: { w: 100, h: 100 }, folds, ...extra })
const solved = (doc: Doc, name: string) => solveOrigami(doc.features.find((f) => f.name === name) as OrigamiFeature, new Kernel().build(doc) && new Map(Object.entries(new Kernel().build(doc).parameters)))
const put = (p: FoldPose, [x, y, z]: number[]) => [0, 1, 2].map((i) => p.r[i * 3] * x + p.r[i * 3 + 1] * y + p.r[i * 3 + 2] * z + p.t[i])
const half = { line: [[0, 0], [0, 10]], flap: [20, 0] }

/** Largest gap along the creases at progress v: how far the paper is apart where two pieces join. */
function gapAt(s: ReturnType<typeof solved>, v: number) {
  let worst = 0
  const on = (poly: number[][], q: number[]) =>
    poly.some((a, i) => {
      const b = poly[(i + 1) % poly.length]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      const t = ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / l
      return t > -1e-3 && t < l + 1e-3 && Math.abs((q[0] - a[0]) * (b[1] - a[1]) - (q[1] - a[1]) * (b[0] - a[0])) / l < 1e-3
    })
  for (const c of s.creases) {
    const m = [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2]
    const at = s.facets.flatMap((f, i) => (on(f.poly, m) ? [put(facetPose(s, i, v), [...m, s.thickness / 2])] : []))
    for (const p of at) for (const q of at) worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))
  }
  return worst
}

describe('origami', () => {
  it('folds a letter: size, layers, creases and the pieces as bodies', async () => {
    const doc = run(emptyDoc(), 'origami', command('origami')!.examples![0])
    const b = new Kernel().build(doc)
    expect(b.features.filter((f) => !f.ok || f.warnings?.length)).toEqual([])
    expect(b.bodies).toEqual(['letter_1', 'letter_2', 'letter_3'])
    expect(b.parameters.letter_fold).toBe(2)
    const g = await query(doc, 'get_origami', { name: 'letter' })
    expect(g.steps[1].size[0]).toBeCloseTo(210, 6)
    expect(g.steps[1].size[1]).toBeCloseTo(99, 6)
    expect(g.creases.map((c: any) => c.kind)).toEqual(['valley', 'valley'])
    const z = b.features.filter((f) => f.type === 'origami_facet').map((f) => f.bbox!.map((p) => p[2])).sort((p, q) => p[0] - q[0])
    // Three layers on top of each other, on the table, none in another.
    expect(z[0][0]).toBeCloseTo(0, 3)
    for (let i = 1; i < 3; i++) expect(z[i][0]).toBeGreaterThan(z[i - 1][1])
    const area = b.features.filter((f) => f.type === 'origami_facet').reduce((s, f) => s + f.volume!, 0) / 0.2
    expect(area).toBeCloseTo(210 * 297, 0)
  }, 60_000)

  it('keeps the paper plane in one piece all the way', () => {
    const s = solved(plane(), 'plane')
    expect(s.total).toBe(9)
    for (let v = 0; v <= s.total; v += 0.125) {
      // Neutral lines of stacked layers are apart by at most the stack; more would be a tear.
      expect(gapAt(s, v), `at ${v}`).toBeLessThan(12 * s.thickness)
      const low = Math.min(...s.facets.flatMap((f, i) => f.poly.flatMap((p) => [0, s.thickness].map((z) => put(facetPose(s, i, v), [...p, z])[2]))))
      expect(low, `above the table at ${v}`).toBeGreaterThan(-1.5)
    }
  }, 60_000)

  it('does not push layers through each other at the end of any step', async () => {
    const doc = plane()
    for (const at of [1, 3, 4, 5, 6, 7, 9]) {
      const d = run(doc, 'set_parameters', { parameters: [{ name: 'plane_fold', expr: at }] })
      const r = await query(d, 'sweep_motion', { from: at, to: at + 1e-6, steps: 1, min_volume: 0.5 })
      expect(r.collisions, `at ${at}`).toEqual([])
    }
  }, 240_000)

  it('plays from any pose to where a rebuild puts the pieces', async () => {
    const doc = plane()
    const base = 9
    const plan = await query(doc, 'get_motion')
    expect(plan.param).toBe('plane_fold')
    expect(plan.range).toEqual([0, 9])
    expect(plan.problems).toEqual([])
    const s = solved(doc, 'plane')
    for (const v of [0, 0.5, 2.3, 4.7, 7.5, 9]) {
      s.facets.forEach((f, i) => {
        const mv = plan.moves.find((m: any) => m.body === `plane_${i + 1}`)
        const pose = drivenPose(mv, v - base)
        for (const p of f.poly) {
          const w = rotate(pose.q, put(facetPose(s, i, base), [...p, 0]) as [number, number, number]).map((x, k) => x + pose.t[k])
          const want = put(facetPose(s, i, v), [...p, 0])
          for (let k = 0; k < 3; k++) expect(w[k]).toBeCloseTo(want[k], 3)
        }
      })
    }
  }, 60_000)

  it('writes a tour that folds one step at a time, and the review sheet shows it', async () => {
    const doc = plane()
    const steps = doc.presentation!.tour!
    expect(steps).toHaveLength(10)
    expect(steps[2].caption).toMatch(/corners/)
    const value = (e: unknown) => e as number
    const { slots } = tourSlots(steps)
    // The motion goes on where the step before left it.
    for (let i = 1; i < steps.length; i++) expect(tourDrive(steps, slots[i].start, value)).toBeCloseTo(tourDrive(steps, slots[i].start - 1e-9, value)!, 6)
    expect(tourDrive(steps, slots[4].end - 1e-9, value)).toBeCloseTo(5, 6)
    expect(presentationProblems(doc, new Kernel().build(doc).bodies, new Map())).toEqual([])
    let tiles: RenderOptions[] = []
    await query(doc, 'review_sheet', { of: 'tour' }, { renderSheet: async (t) => ((tiles = t), { mime: 'image/png', data: '' }) })
    expect(tiles).toHaveLength(10)
    expect(Object.keys(tiles[0].poses!)).toContain('plane_1')
    expect(() => run(doc, 'set_tour', { steps: [{ play: true, drive: [0, 1] }] })).toThrow(/not both/)
  }, 60_000)

  it('shows the back of the paper in its own color, also in the exported page', () => {
    const doc = sheet([half], { color: '#ff0000', back: '#0000ff' })
    const k = new Kernel()
    const meshes = k.meshes(k.build(doc))
    const m = meshes.find((x) => x.name === 'p_2')!
    expect(m.color).toBe('#ff0000')
    // The folded piece lies back up.
    const top = [...Array(m.normals.length / 3).keys()].filter((i) => m.normals[i * 3 + 2] > 0.9)
    for (const i of top) expect([...m.colors!.slice(i * 3, i * 3 + 3)]).toEqual([0, 0, 1])
    const p = packMeshes(meshes.map((x) => ({ ...x, color: x.color!, opacity: 1, metalness: 0, roughness: 1 })))
    const rgb = unpackColors(p.buffer.buffer as ArrayBuffer, p.meta.find((x) => x.name === 'p_2')!)!
    expect([...rgb.slice(top[0] * 3, top[0] * 3 + 3)]).toEqual([0, 0, 1])
    expect(rgb).toHaveLength(m.vertices.length)
  }, 60_000)

  it('folds one layer or all of them', () => {
    const quarter = { line: [[-50, 0], [50, 0]], flap: [-20, 20] }
    expect(solved(sheet([half, quarter]), 'p').facets).toHaveLength(4)
    // Across the crease of step 1 the top layer takes the one below along: they hang together there.
    expect(solved(sheet([half, { ...quarter, layers: 'top' }]), 'p').steps[1].moved).toBe(2)
    expect(solved(sheet([half, { line: [[-25, 0], [-25, 10]], flap: [-40, 0], layers: 'top' }]), 'p').steps[1].moved).toBe(1)
  })

  it('refuses folds that cannot be made and says what to do', () => {
    expect(() => sheet([{ line: [[0, 0], [0, 10]] }])).toThrow(/fold 1: line needs flap/)
    expect(() => sheet([{ line: [[0, 0], [0, 10]], flap: [90, 0] }])).toThrow(/no flat paper at the flap.*corners are now/)
    expect(() => sheet([{ line: [[60, 0], [60, 10]], flap: [0, 0] }])).toThrow(/does not cross the paper.*turn/)
    expect(() => sheet([{}])).toThrow(/exactly one of line, bring, unfold or turn/)
    expect(() => sheet([{ unfold: 1 }])).toThrow(/not a fold before/)
    expect(() => sheet([half, { line: [[-25, 0], [-25, 10]], flap: [-40, 0], layers: 'bottom' }])).toThrow(/another layer lies over/)
    expect(() => sheet([half, { line: [[-50, 0], [50, 0]], flap: [-20, 20] }, { unfold: 1 }])).toThrow(/tear|blocked/)
    expect(() => run(emptyDoc(), 'origami', { name: 'p', paper: { points: [[0, 0], [10, 0], [2, 2], [0, 10]] }, folds: [half] })).toThrow(/convex/)
  })

  it('is folded anew with replace, and warns when a parameter changes the pieces', () => {
    const doc = sheet([half])
    expect(() => sheetAgain(doc, false)).toThrow(/replace: true/)
    const more = sheetAgain(doc, true)
    expect(more.features.map((f) => f.name)).toEqual(['p', 'p_1', 'p_2', 'p_3', 'p_4'])
    const less = run(more, 'origami', { name: 'p', paper: { w: 100, h: 100 }, folds: [half], replace: true })
    expect(less.features).toHaveLength(3)
    const stale = run(less, 'update_feature', { name: 'p', set: { folds: [half, { line: [[-50, 0], [50, 0]], flap: [-20, 20] }] } })
    expect(new Kernel().build(stale).features.find((f) => f.name === 'p')!.warnings?.join()).toMatch(/4 pieces.*replace: true/)
    const renamed = run(less, 'rename_feature', { name: 'p', to: 'q' })
    expect(new Kernel().build(renamed).ok).toBe(true)
    expect(run(less, 'delete_features', { names: ['p'], cascade: true }).features).toEqual([])
  }, 60_000)

  it('gives the crease pattern at 1:1', async () => {
    let svg = ''
    const r = await query(plane(), 'get_origami', { name: 'plane', pattern: true }, { download: async (_f, b) => (svg = await b.text()) })
    expect(r.file).toBe('plane-creases.svg')
    expect(svg).toContain('width="220mm" height="307mm"')
    expect(svg.match(/<line/g)!.length).toBe(r.creases.length)
  }, 60_000)
})

function sheetAgain(doc: Doc, replace: boolean) {
  return run(doc, 'origami', { name: 'p', paper: { w: 100, h: 100 }, folds: [half, { line: [[-50, 0], [50, 0]], flap: [-20, 20] }], replace })
}
