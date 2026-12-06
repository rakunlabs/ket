// Rooms routing (freeRouting-style global routing, then the grid search in the corridor): small boards
// routed with rooms on stay complete and DRC clean, a free straight connection is taken without a search,
// and a larger fan-out board (above ROOMS_CELLS, so rooms by default) routes within a generous time bound.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { drc } from '../src/engine/pcb/drc'
import { routeBoard } from '../src/engine/pcb/router'
import { buildGrid, ROOMS_CELLS } from '../src/engine/pcb/router-grid'
import { teardrops } from '../src/engine/pcb/teardrops'
import { fillZones } from '../src/engine/pcb/zones'
import './setup'

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc) }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

const COPPER = new Set(['clearance', 'short', 'hole_to_hole', 'copper_to_edge', 'outside_board', 'track_width', 'via', 'keepout'])

/** Routes the board and returns the result with the copper DRC problems the new tracks bring in. */
function route(doc: Doc, k: Kernel, rooms?: boolean) {
  k.build(doc)
  const board = k.boardState(doc)!.board
  const pcb = doc.pcb!
  const before = new Set(drc(pcb, board, fillZones(pcb, board), teardrops(pcb, board)).map((v) => v.message))
  const started = Date.now()
  const r = routeBoard(pcb, board, { budget: 120_000, ...(rooms === undefined ? {} : { rooms }) })
  const ms = Date.now() - started
  const next = { ...pcb, tracks: [...pcb.tracks, ...r.tracks], vias: [...pcb.vias, ...r.vias] }
  const problems = drc(next, board, fillZones(next, board), teardrops(next, board)).filter((v) => !before.has(v.message) && COPPER.has(v.rule))
  return { r, ms, problems, board }
}

describe('rooms routing', () => {
  it('routes a small branching board complete and clean', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow4', at: [-10, 0], rotation: 90, pin_names: { 1: 'VCC', 2: 'SDA', 3: 'SCL', 4: 'GND' } })
    doc = await run(doc, k, 'add_component', { footprint_name: 'soic8', at: [4, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [4, 6], value: '4k7' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [8, -5], value: '100nF' })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'VCC', pins: ['J1.VCC', 'U1.8', 'R1.1', 'C1.1'] },
        { name: 'GND', pins: ['J1.GND', 'U1.4', 'C1.2', 'U1.1', 'U1.2', 'U1.3'] },
        { name: 'SDA', pins: ['J1.SDA', 'U1.5', 'R1.2'] },
        { name: 'SCL', pins: ['J1.SCL', 'U1.6'] },
      ],
    })
    const { r, problems } = route(doc, k, true)
    expect(r.unrouted).toEqual([])
    expect(problems.map((p) => p.message)).toEqual([])
  })

  it('takes a free straight connection without a detour', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 10 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-8, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [8, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }] })
    const { r, problems, board } = route(doc, k, true)
    expect(r.unrouted).toEqual([])
    expect(problems).toEqual([])
    expect(r.vias).toEqual([])
    const a = board.pads.find((p) => p.ref === 'R1' && p.pin === '2')!.center
    const b = board.pads.find((p) => p.ref === 'R2' && p.pin === '1')!.center
    const len = r.tracks.reduce((s, t) => s + t.points.slice(1).reduce((q, p, i) => q + Math.hypot(p[0] - t.points[i][0], p[1] - t.points[i][1]), 0), 0)
    // A straight run (within a grid cell or two of the pads' axis), no detour.
    expect(Math.abs(len - Math.hypot(b.x - a.x, b.y - a.y))).toBeLessThan(0.5)
    expect(r.tracks.every((t) => t.points.every((p) => Math.abs(p[1] - a.y) <= 0.25))).toBe(true)
  })

  it('routes a large fan-out board by rooms by default, complete, clean and fast', async () => {
    // Two TSSOP-20 fanned out to 2.54 mm headers at the board edges: like a servo driver board, smaller.
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 90, h: 70 } }, layers: 2 })
    doc = await run(doc, k, 'add_component', { footprint_name: 'tssop20', ref: 'U1', at: [-15, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: 'tssop20', ref: 'U2', at: [15, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow10', ref: 'J1', at: [-40, 0], rotation: 90 })
    doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow10', ref: 'J2', at: [40, 0], rotation: 90 })
    const nets: { name: string; pins: string[] }[] = []
    for (let i = 1; i <= 8; i++) {
      nets.push({ name: `L${i}`, pins: [`U1.${i}`, `J1.${i}`] })
      nets.push({ name: `R${i}`, pins: [`U2.${10 + i}`, `J2.${i}`] })
    }
    // A bus between the two chips.
    nets.push({ name: 'SDA', pins: ['U1.19', 'U2.9', 'J1.9'] })
    nets.push({ name: 'SCL', pins: ['U1.20', 'U2.10', 'J2.9'] })
    doc = await run(doc, k, 'connect', { nets })
    k.build(doc)
    const grid = buildGrid(doc.pcb!, k.boardState(doc)!.board, {})
    expect(grid.N * grid.L).toBeGreaterThanOrEqual(ROOMS_CELLS)
    expect(grid.rooms).toBe(true)
    const { r, ms, problems } = route(doc, k)
    expect(r.unrouted).toEqual([])
    expect(problems.map((p) => p.message)).toEqual([])
    // Seconds with rooms; the plain grid search took far longer on boards like this.
    expect(ms).toBeLessThan(30_000)
  }, 120_000)
})
