// The router's output on fixed boards, byte for byte: refactoring the router
// must not change a single track. With a budget it never reaches, the router
// is deterministic. Regenerate after an intended change with
// KET_UPDATE_GOLDEN=1 pnpm exec vitest run tests/router-golden.test.ts
import { readFileSync, writeFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { fillZones } from '../src/engine/pcb/zones'
import { type RouterOptions, routeBoard } from '../src/engine/pcb/router'

import './setup'

const fixture = (c: string) => JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))
const services: Ctx['services'] = { searchParts: async () => [], getPart: async (lcsc) => fixture(lcsc) }

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

type Case = { name: string; build: (k: Kernel) => Promise<Doc>; opts?: (doc: Doc, k: Kernel) => RouterOptions }

const cases: Case[] = [
  {
    name: 'crowded usb-c regulator',
    async build(k) {
      let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 30, r: 1 } } })
      doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: [-16, 0], rotation: 270, edge: true })
      doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [0, 0], value: 'AMS1117-3.3' })
      for (let i = 0; i < 6; i++) {
        doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: `R${i + 1}`, at: [10, -10 + i * 4] })
        doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: `R${i + 7}`, at: [16, -10 + i * 4], rotation: 90 })
      }
      doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
      return run(doc, k, 'connect', {
        nets: [
          { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN'], class: 'power' },
          { name: 'GND', pins: ['J1.GND', 'U1.GND', 'R1.1', 'R12.2'], class: 'power' },
          { name: '3V3', pins: ['U1.VOUT', 'R7.1', 'R2.1'] },
          { name: 'CC1', pins: ['J1.CC1', 'R3.1'] },
          { name: 'CC2', pins: ['J1.CC2', 'R4.1'] },
          ...Array.from({ length: 6 }, (_, i) => ({ name: `X${i}`, pins: [`R${i + 1}.2`, `R${12 - i}.1`] })),
        ],
      })
    },
  },
  {
    name: 'generic footprints, branching nets',
    async build(k) {
      let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
      doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow4', at: [-10, 0], rotation: 90, pin_names: { 1: 'VCC', 2: 'SDA', 3: 'SCL', 4: 'GND' } })
      doc = await run(doc, k, 'add_component', { footprint_name: 'soic8', at: [4, 0] })
      doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [4, 6], value: '4k7' })
      doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [8, -5], value: '100nF' })
      return run(doc, k, 'connect', {
        nets: [
          { name: 'VCC', pins: ['J1.VCC', 'U1.8', 'R1.1', 'C1.1'] },
          { name: 'GND', pins: ['J1.GND', 'U1.4', 'C1.2', 'U1.1', 'U1.2', 'U1.3'] },
          { name: 'SDA', pins: ['J1.SDA', 'U1.5', 'R1.2'] },
          { name: 'SCL', pins: ['J1.SCL', 'U1.6'] },
        ],
      })
    },
  },
  {
    name: 'walled-in pin (partial, blocked notes)',
    async build(k) {
      let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 20 } }, layers: 2 })
      for (const [ref, x, y] of [['R1', -12, 0], ['R2', 0, 6], ['R3', 12, 0], ['R4', 0, -6]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, y] })
      doc = await run(doc, k, 'connect', { nets: [{ name: 'P', pins: ['R1.1', 'R2.1', 'R3.1', 'R4.1'] }] })
      return run(doc, k, 'add_keepout', { name: 'cage', rect: { at: [0, -6], w: 6, h: 5 }, forbid: ['tracks', 'vias'] })
    },
  },
  {
    name: 'four layers with a plane and existing copper',
    async build(k) {
      let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 20 } }, layers: 4 })
      const at = [[-15, 6], [0, 6], [15, 6], [-15, -6], [0, -6], [15, -6]] as const
      for (const [i, [x, y]] of at.entries()) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: `C${i + 1}`, at: [x, y] })
      doc = await run(doc, k, 'connect', { nets: [{ name: 'VCC', pins: at.map((_, i) => `C${i + 1}.1`) }, { name: 'S', pins: ['C1.2', 'C6.2'] }, { name: 'T', pins: ['C3.2', 'C4.2'] }] })
      doc = await run(doc, k, 'add_track', { net: 'S', layer: 'F.Cu', width: 0.25, points: [[-14.2, 6], [-10, 2]] })
      return run(doc, k, 'add_zone', { net: 'VCC', layer: 'In2.Cu' })
    },
    opts(doc, k) {
      const st = k.boardState(doc)!
      return { pours: fillZones(doc.pcb!, st.board, { floating: true }) as never }
    },
  },
  {
    name: 'way round far outside the pads',
    async build(k) {
      let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 60, h: 30 } }, layers: 2 })
      doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R1', at: [-2, 0] })
      doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R2', at: [2, 0] })
      doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }, { name: 'W', pins: ['R1.1'] }] })
      const wall = [[-1, 9], [-1, -9], [13, -9], [13, 9]]
      const cup = [[1, -9], [1, 12], [-4, 12], [-4, -12], [16, -12], [16, 12], [11, 12], [11, -6], [3, -6], [3, 12]]
      for (const layer of ['F.Cu', 'B.Cu']) {
        doc = await run(doc, k, 'add_track', { net: 'W', layer, width: 0.3, points: wall })
        doc = await run(doc, k, 'add_track', { net: 'W', layer, width: 0.3, points: cup })
      }
      return doc
    },
  },
]

const GOLDEN = new URL('./fixtures/router-golden.json', import.meta.url)

describe('router golden output', () => {
  it('routes the fixed boards exactly as before', async () => {
    const out: Record<string, unknown> = {}
    for (const c of cases) {
      const k = new Kernel()
      const doc = await c.build(k)
      k.build(doc)
      const board = k.boardState(doc)!.board
      const r = routeBoard(doc.pcb!, board, { budget: 1e9, ...c.opts?.(doc, k) })
      out[c.name] = { tracks: r.tracks, vias: r.vias, unrouted: r.unrouted, partial: [...r.partial], blocked: [...r.blocked], iterations: r.iterations }
    }
    if (process.env.KET_UPDATE_GOLDEN) writeFileSync(GOLDEN, JSON.stringify(out, null, 1) + '\n')
    const want = JSON.parse(readFileSync(GOLDEN, 'utf8'))
    for (const c of cases) expect(out[c.name], c.name).toEqual(want[c.name])
  }, 600_000)
})
