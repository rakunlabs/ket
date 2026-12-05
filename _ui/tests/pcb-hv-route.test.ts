import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { minTraceWidth } from '../src/engine/pcb/current'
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

/** L runs across the board, GND from top to bottom: GND must cross L on the other layer. */
async function crossBoard(k: Kernel) {
  let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 30 } } })
  for (const [ref, x, y] of [['TP1', -15, 0], ['TP2', 15, 0], ['TP3', 0, 11], ['TP4', 0, -11]] as const) doc = await run(doc, k, 'add_component', { footprint_name: 'testpoint', ref, at: [x, y] })
  return run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['TP1.1', 'TP2.1'] }, { name: 'GND', pins: ['TP3.1', 'TP4.1'] }] })
}

const gapBetween = (doc: Doc, a: string, b: string) => {
  let best = Infinity
  const segs = (n: string) => doc.pcb!.tracks.filter((t) => t.net === n).flatMap((t) => t.points.slice(1).map((p, i) => ({ a: t.points[i], b: p, w: t.width, layer: t.layer })))
  const dps = (p: number[], a: number[], b: number[]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
  }
  for (const s of segs(a)) for (const t of segs(b)) {
    if (s.layer !== t.layer) continue
    // Sampled segment distance (enough for a test).
    for (let i = 0; i <= 20; i++) {
      const p = [s.a[0] + ((s.b[0] - s.a[0]) * i) / 20, s.a[1] + ((s.b[1] - s.a[1]) * i) / 20]
      best = Math.min(best, dps(p, t.a, t.b) - s.w / 2 - t.w / 2)
    }
  }
  return best
}

describe('autoroute with voltage and current classes', () => {
  it('keeps IPC-2221 spacing between 325 V and GND', async () => {
    const k = new Kernel()
    let doc = await crossBoard(k)
    // Without a voltage the crossing vias sit close to L.
    const plain = await run(doc, k, 'autoroute', {})
    expect(gapBetween(plain, 'L', 'GND')).toBeLessThan(2.5)
    doc = await run(doc, k, 'set_net_class', { name: 'mains', voltage: 325 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['TP1.1'], class: 'mains' }] })
    doc = await run(doc, k, 'autoroute', {})
    k.build(doc)
    expect(doc.pcb!.tracks.some((t) => t.net === 'L')).toBe(true)
    expect(doc.pcb!.tracks.some((t) => t.net === 'GND')).toBe(true)
    const drc = await query(doc, k, 'run_drc', { rules: ['hv_clearance', 'clearance', 'short'] })
    expect(drc.violations.map((v: any) => v.message)).toEqual([])
    // Vias of GND too: on outer layers 2.5 mm (B2) from L.
    for (const v of doc.pcb!.vias.filter((x) => x.net === 'GND')) for (const t of doc.pcb!.tracks.filter((x) => x.net === 'L'))
      for (let i = 1; i < t.points.length; i++) {
        const [a, b] = [t.points[i - 1], t.points[i]]
        const d = Math.abs((b[0] - a[0]) * (a[1] - v.at[1]) - (a[0] - v.at[0]) * (b[1] - a[1])) / Math.hypot(b[0] - a[0], b[1] - a[1])
        expect(d - v.diameter / 2 - t.width / 2).toBeGreaterThanOrEqual(2.5 - 0.005)
      }
  }, 60_000)

  it('routes a 3 A class at its IPC-2221 width', async () => {
    const k = new Kernel()
    let doc = await crossBoard(k)
    doc = await run(doc, k, 'set_net_class', { name: 'motor', track: 0.3, current: 3 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['TP1.1'], class: 'motor' }] })
    doc = await run(doc, k, 'autoroute', {})
    k.build(doc)
    const need = minTraceWidth(3, 10, 35, true)
    const l = doc.pcb!.tracks.filter((t) => t.net === 'L')
    expect(l.length).toBeGreaterThan(0)
    for (const t of l) expect(t.width).toBeGreaterThanOrEqual(need - 1e-3)
    const drc = await query(doc, k, 'run_drc', { rules: ['current_capacity', 'clearance', 'short'] })
    expect(drc.violations.map((v: any) => v.message)).toEqual([])
  }, 60_000)

  it('tidy_tracks widens a current class to its required width', async () => {
    const k = new Kernel()
    let doc = await crossBoard(k)
    doc = await run(doc, k, 'autoroute', { nets: ['L'] })
    doc = await run(doc, k, 'set_net_class', { name: 'motor', track: 0.3, current: 3 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['TP1.1'], class: 'motor' }] })
    k.build(doc)
    let drc = await query(doc, k, 'run_drc', { rules: ['current_capacity'] })
    expect(drc.violations.length).toBeGreaterThan(0)
    doc = await run(doc, k, 'tidy_tracks', { nets: ['L'] })
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['current_capacity', 'clearance', 'short'] })
    expect(drc.violations.map((v: any) => v.message)).toEqual([])
  }, 60_000)

  it('add_isolation_slot cuts a slot between two nets that the router avoids', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 30 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: 'testpoint', ref: 'TP1', at: [-4, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: 'testpoint', ref: 'TP2', at: [4, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['TP1.1'] }, { name: 'GND', pins: ['TP2.1'] }] })
    k.build(doc)
    doc = await run(doc, k, 'add_isolation_slot', { name: 'iso', between: ['L', 'GND'], long: 10 })
    const s = doc.pcb!.slots![0]
    expect(s.from[0]).toBeCloseTo(0, 3)
    expect(s.to[0]).toBeCloseTo(0, 3)
    expect(Math.abs(s.to[1] - s.from[1])).toBeCloseTo(10, 3)
    k.build(doc)
    const b = await query(doc, k, 'get_board')
    expect(b.outline.cutouts).toBe(1)
    expect(b.isolation_slots).toHaveLength(1)
    const drc = await query(doc, k, 'run_drc', { rules: ['copper_to_edge'] })
    expect(drc.violations).toEqual([])
    // A track across the slot is copper over the cutout.
    doc = await run(doc, k, 'add_track', { net: 'L', layer: 'F.Cu', width: 0.25, points: [[-4, 0], [4, 3]] })
    k.build(doc)
    const bad = await query(doc, k, 'run_drc', {})
    expect(bad.violations.length).toBeGreaterThan(0)
    doc = await run(doc, k, 'remove_isolation_slots', { names: ['iso'] })
    expect(doc.pcb!.slots).toBeUndefined()
    await expect(run(doc, k, 'add_isolation_slot', { name: 'x', between: ['L', 'NOPE'] })).rejects.toThrow(/no pads/)
  }, 60_000)
})
