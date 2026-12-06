// Route quality after the search: the clean-up (redundant vias, stubs,
// jogs, slack, 45° corners, no acute angles) and the optimizer pass, each
// measured with route-metrics and always DRC clean.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import type { Track } from '../src/engine/doc'
import { Kernel } from '../src/engine/kernel'
import { optimizeNets } from '../src/engine/pcb/autoroute'
import { routeQuality } from '../src/engine/pcb/route-metrics'
import './setup'

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc) }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}
async function query(doc: Doc, k: Kernel, cmd: string, args: unknown = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

/** Two 0603 resistors 20 mm apart, net A from R1.2 to R2.1; another net B passes below. */
async function board(k: Kernel) {
  let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 24 } } })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-10, 0] })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [10, 0] })
  doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }] })
  k.build(doc)
  const pads = k.boardState(doc)!.board.pads
  const at = (ref: string, pin: string) => {
    const p = pads.find((x) => x.ref === ref && x.pin === pin)!.center
    return [p.x, p.y] as [number, number]
  }
  return { doc, a: at('R1', '2'), b: at('R2', '1') }
}

async function clean(doc: Doc, k: Kernel) {
  k.build(doc)
  const st = k.boardState(doc)!
  expect((await query(doc, k, 'run_drc')).violations.map((v: { message: string }) => v.message)).toEqual([])
  expect(st.ratsnest.unrouted).toEqual([])
  return routeQuality(doc.pcb!.tracks, doc.pcb!.vias, st.board.pads, st.board.layers)
}

describe('route quality', () => {
  it('straightens a zigzag, a jog and an acute corner', async () => {
    const k = new Kernel()
    const { doc: d0, a, b } = await board(k)
    // A staircase with an acute spike and a bump, from pad to pad.
    const y = a[1]
    const pts: [number, number][] = [a, [-6, y], [-6, y + 2], [-3, y + 2], [-3, y], [-1, y + 4], [0, y], [3, y], [3, y - 2], [6, y - 2], [6, y], b]
    let doc = await run(d0, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: pts })
    k.build(doc)
    const st = k.boardState(doc)!
    const before = routeQuality(doc.pcb!.tracks, doc.pcb!.vias, st.board.pads, st.board.layers)
    expect(before.acute).toBeGreaterThan(0)
    expect(before.right).toBeGreaterThan(0)
    doc = await run(doc, k, 'tidy_tracks', {})
    const after = await clean(doc, k)
    expect(after).toMatchObject({ acute: 0, right: 0, stubs: 0 })
    expect(after.corners).toBe(0)
    expect(after.length).toBeLessThan(before.length * 0.75)
  }, 120_000)

  it('pulls a detour tight around an obstacle and keeps clearance to it', async () => {
    const k = new Kernel()
    const { doc: d0, a, b } = await board(k)
    let doc = await run(d0, k, 'add_component', { footprint_name: '0603', ref: 'R3', at: [0, 0.2], rotation: 90 })
    // Far around R3 with a needless bump: it should come close to R3 (keeping clearance) in one elbow pair.
    const y = a[1]
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [a, [-5, y], [-5, y + 8], [5, y + 8], [5, y], b] })
    k.build(doc)
    const st = k.boardState(doc)!
    const before = routeQuality(doc.pcb!.tracks, doc.pcb!.vias, st.board.pads, st.board.layers, { nets: new Set(['A']) })
    doc = await run(doc, k, 'tidy_tracks', { nets: ['A'] })
    const after = await clean(doc, k)
    const top = Math.max(...doc.pcb!.tracks.filter((t) => t.net === 'A').flatMap((t) => t.points.map((p) => p[1])))
    expect(top).toBeLessThan(y + 3)
    expect(after.length).toBeLessThan(before.length - 8)
    expect(after).toMatchObject({ acute: 0, right: 0 })
  }, 120_000)

  it('removes a redundant via pair and a dangling stub', async () => {
    const k = new Kernel()
    const { doc: d0, a, b } = await board(k)
    const y = a[1]
    let doc = await run(d0, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [a, [-4, y]] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [-4, y] })
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'B.Cu', width: 0.25, points: [[-4, y], [4, y]] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [4, y] })
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [[4, y], b] })
    // A branch that leads nowhere.
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [[6, y], [6, y + 5], [8, y + 5]] })
    k.build(doc)
    expect(k.boardState(doc)!.ratsnest.unrouted).toEqual([])
    const tidy = await run(doc, k, 'tidy_tracks', {})
    const after = await clean(tidy, k)
    expect(after.vias).toBe(0)
    expect(after.stubs).toBe(0)
    expect(tidy.pcb!.tracks.every((t: Track) => t.layer === 'F.Cu')).toBe(true)
    expect(after.length).toBeLessThan(21)
  }, 120_000)

  it('keeps vias and ends of a net that is not joined yet', async () => {
    const k = new Kernel()
    const { doc: d0, a } = await board(k)
    let doc = await run(d0, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [a, [-4, a[1]]] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [-4, a[1]] })
    const tidy = await run(doc, k, 'tidy_tracks', {})
    expect(tidy.pcb!.vias).toHaveLength(1)
    expect(tidy.pcb!.tracks[0].points.at(-1)).toEqual([-4, a[1]])
  }, 120_000)

  it('the optimizer reroutes a net with needless vias and keeps it only when better', async () => {
    const k = new Kernel()
    const { doc, a, b } = await board(k)
    const st = k.boardState(doc)!
    const y = a[1]
    // A bad route: down to B.Cu, a long way round, back up.
    const cur = {
      tracks: [
        { net: 'A', layer: 'F.Cu', width: 0.25, points: [a, [-8, y]] },
        { net: 'A', layer: 'B.Cu', width: 0.25, points: [[-8, y], [-8, y - 8], [8, y - 8], [8, y]] },
        { net: 'A', layer: 'F.Cu', width: 0.25, points: [[8, y], b] },
      ] as Track[],
      vias: [
        { net: 'A', at: [-8, y] as [number, number], drill: 0.3, diameter: 0.6 },
        { net: 'A', at: [8, y] as [number, number], drill: 0.3, diameter: 0.6 },
      ],
    }
    const before = routeQuality(cur.tracks, cur.vias, st.board.pads, st.board.layers)
    const out = optimizeNets(cur, doc.pcb!, st.board, new Set(), Date.now() + 30_000, [])
    expect(out.optimized).toEqual(['A'])
    const after = routeQuality(out.tracks, out.vias, st.board.pads, st.board.layers)
    expect(after.vias).toBeLessThan(before.vias)
    expect(after.length).toBeLessThan(before.length)
    const routed = { ...doc, pcb: { ...doc.pcb!, tracks: out.tracks, vias: out.vias } }
    await clean(routed, k)
    // Already good: nothing changes.
    const again = optimizeNets(out, doc.pcb!, st.board, new Set(), Date.now() + 30_000, [])
    expect(again.optimized).toEqual([])
  }, 120_000)

  it('autoroute reports quality and stays DRC clean', async () => {
    const k = new Kernel()
    const { doc: d0 } = await board(k)
    let doc = await run(d0, k, 'add_component', { footprint_name: '0603', ref: 'R3', at: [0, 0], rotation: 90 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'B', pins: ['R3.1', 'R1.1'] }, { name: 'C', pins: ['R3.2', 'R2.2'] }] })
    k.build(doc)
    const def = command('autoroute')!
    const prep = await def.prepare!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, { timeout: 30, optimize: 5 }) as never)
    const res = (prep as { result: { quality: { length: number; acute: number; stubs: number } } }).result
    expect(res.quality.length).toBeGreaterThan(0)
    expect(res.quality).toMatchObject({ acute: 0, stubs: 0 })
    const { doc: routed, summary } = applyOp(doc, { cmd: 'autoroute', args: prep as never })
    expect(summary).toMatch(/quality: [\d.]+ mm, \d+ corners/)
    await clean(routed, k)
  }, 120_000)
})
