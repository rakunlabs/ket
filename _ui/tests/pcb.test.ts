import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { fabFiles } from '../src/engine/pcb/fab'
import { routeBoard } from '../src/engine/pcb/router'

import './setup'

const fixture = (c: string) => JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))

const services: Ctx['services'] = {
  searchParts: async () => [],
  getPart: async (lcsc) => fixture(lcsc),
}

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

async function runSummary(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<{ doc: Doc; summary: string }> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  const r = applyOp(doc, { cmd, args: a })
  return { doc: r.doc, summary: (r as { summary?: string }).summary ?? '' }
}

async function query(doc: Doc, k: Kernel, cmd: string, args: unknown = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc), services }, parseArgs(def, args) as never)
}

describe('pcb', () => {
  it('builds a USB-C → 3.3 V board from real parts', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_parameters', { parameters: [{ name: 'board_w', expr: 40 }, { name: 'board_h', expr: 25 }] })
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 'board_w', h: 'board_h', r: 1 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: ['-board_w/2 + 4', 0], rotation: 270 })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [5, 0], value: 'AMS1117-3.3' })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', at: [14, 6], value: '10k' })
    const refs = doc.pcb!.components.map((c) => c.ref)
    expect(refs).toEqual(['J1', 'U1', 'R1'])
    expect(doc.pcb!.components[1].footprint.pins['3']).toBe('VIN')

    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN'], class: 'power' },
        { name: 'GND', pins: ['J1.GND', 'U1.GND', 'R1.2'], class: 'power' },
        { name: '3V3', pins: ['U1.VOUT', 'R1.1'] },
      ],
    })
    const gnd = doc.pcb!.nets.find((n) => n.name === 'GND')!
    // J1.GND is two pads (A1B12, B1A12).
    expect(gnd.pins).toEqual(['J1.A1B12', 'J1.B1A12', 'U1.1', 'R1.2'])
    const v3 = doc.pcb!.nets.find((n) => n.name === '3V3')!
    expect(v3.pins).toEqual(['U1.2', 'U1.4', 'R1.1'])

    await expect(run(doc, k, 'connect', { nets: [{ name: 'X', pins: ['U1.FOO'] }] })).rejects.toThrow(/no pin "FOO"; pins are: 1=GND, 2=VOUT, 3=VIN, 4=VOUT/)

    k.build(doc)
    const board = await query(doc, k, 'get_board')
    expect(board.components).toHaveLength(3)
    expect(board.routing.routed).toBe('0/3 nets')
    expect(board.routing.missing.length).toBeGreaterThan(0)

    const drc = await query(doc, k, 'run_drc')
    expect(drc.ok).toBe(false)
    expect(drc.unrouted.length).toBeGreaterThan(0)

    // Overlap is caught with names.
    const bad = await run(doc, k, 'move_component', { moves: [{ ref: 'R1', at: [5, 0] }] })
    k.build(bad)
    const drc2 = await query(bad, k, 'run_drc')
    expect(drc2.violations.some((v: { rule: string; message: string }) => v.rule === 'courtyard_overlap' && /U1 and R1/.test(v.message))).toBe(true)

    // Off the board.
    const off = await run(doc, k, 'move_component', { moves: [{ ref: 'R1', at: [30, 0] }] })
    k.build(off)
    expect((await query(off, k, 'run_drc')).by_rule.outside_board).toBeGreaterThan(0)

    // 3D: the board and part blocks are bodies.
    const build = k.build(doc)
    expect(build.bodies).toEqual(expect.arrayContaining(['board', 'part_J1', 'part_U1', 'part_R1']))
    const boardBody = build.features.find((f) => f.name === 'board')!
    expect(boardBody.bbox).toEqual([[-20, -12.5, 0], [20, 12.5, 1.6]])

    // A hand-routed 3V3 connection becomes routed.
    const st = k.boardState(doc)!
    const u2 = st.board.pads.find((p) => p.ref === 'U1' && p.pin === '2')!
    const r1 = st.board.pads.find((p) => p.ref === 'R1' && p.pin === '1')!
    const u4 = st.board.pads.find((p) => p.ref === 'U1' && p.pin === '4')!
    doc = await run(doc, k, 'add_track', { net: '3V3', points: [[u2.center.x, u2.center.y], [r1.center.x, u2.center.y], [r1.center.x, r1.center.y]] })
    doc = await run(doc, k, 'add_track', { net: '3V3', points: [[u4.center.x, u4.center.y], [u4.center.x, -4], [u2.center.x, -4], [u2.center.x, u2.center.y]] })
    k.build(doc)
    const after = await query(doc, k, 'get_board')
    expect(after.nets.find((n: { name: string }) => n.name === '3V3').routed).toBe(true)

    // Autoroute keeps the hand-drawn 3V3 and routes the rest around it.
    const auto = await run(doc, k, 'autoroute', {})
    expect(auto.pcb!.tracks.filter((t) => t.net === '3V3').slice(0, 2)).toEqual(doc.pcb!.tracks.filter((t) => t.net === '3V3'))
    k.build(auto)
    expect((await query(auto, k, 'get_board')).routing.routed).toBe('3/3 nets')
    k.build(doc)

    const files = fabFiles(doc.pcb!, k.boardState(doc)!.board)
    expect(Object.keys(files).sort()).toEqual(
      ['board-B_Cu.gbl', 'board-B_Mask.gbs', 'board-B_Paste.gbp', 'board-B_Silkscreen.gbo', 'board-Edge_Cuts.gm1', 'board-F_Cu.gtl', 'board-F_Mask.gts', 'board-F_Paste.gtp', 'board-F_Silkscreen.gto', 'board-PTH.drl', 'board-NPTH.drl', 'bom.csv', 'cpl.csv'].sort(),
    )
    expect(files['board-F_Cu.gtl']).toMatch(/%FSLAX46Y46\*%[\s\S]*G36\*[\s\S]*M02\*/)
    expect(files['board-F_Paste.gtp']).toContain('%TF.FileFunction,Paste,Top*%')
    // SMD pads get paste, the USB-C shell's through-hole legs do not.
    const smd = k.boardState(doc)!.board.pads.filter((p) => !p.drill && p.layers.includes('F.Cu'))
    expect(files['board-F_Paste.gtp'].match(/G36\*/g)!.length).toBeGreaterThanOrEqual(smd.length)
    expect(files['board-B_Paste.gbp']).not.toContain('G36*')
    expect(files['bom.csv']).toContain('"AMS1117-3.3","U1"')
    expect(files['cpl.csv']).toContain('"J1","-16.000mm","0.000mm","Top","270.0"')
  }, 60_000)

  it('autoroutes a board in TypeScript and the result passes DRC', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 25, r: 1 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: [-16, 0], rotation: 270, edge: true })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [5, 0], value: 'AMS1117-3.3' })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', at: [14, 6], value: '10k' })
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN'], class: 'power' },
        { name: 'GND', pins: ['J1.GND', 'U1.GND', 'R1.2'], class: 'power' },
        { name: '3V3', pins: ['U1.VOUT', 'R1.1'] },
      ],
    })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { timeout: 120 })
    expect(doc.pcb!.tracks.length).toBeGreaterThan(0)
    // Power copper is at the class width wherever it fits; it necks down only between the connector's fine-pitch pads.
    const vbus = doc.pcb!.tracks.filter((t) => t.net === 'VBUS')
    const len = (t: (typeof vbus)[number]) => t.points.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - t.points[i][0], p[1] - t.points[i][1]), 0)
    const wide = vbus.filter((t) => t.width >= 0.5).reduce((s, t) => s + len(t), 0)
    expect(wide / vbus.reduce((s, t) => s + len(t), 0)).toBeGreaterThan(0.25)
    expect(vbus.every((t) => t.width >= 0.25)).toBe(true)
    k.build(doc)
    const board = await query(doc, k, 'get_board')
    expect(board.routing.routed).toBe('3/3 nets')
    const drc = await query(doc, k, 'run_drc')
    expect(drc.violations.filter((v: { rule: string }) => v.rule !== 'silk' && v.rule !== 'silkscreen')).toEqual([])
  }, 300_000)

  it('autoroutes with smooth tracks: few corners, no wiggles, clean DRC', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 25, r: 1 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: [-16, 0], rotation: 270, edge: true })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [5, 0], value: 'AMS1117-3.3' })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', at: [14, 6], value: '10k' })
    doc = await run(doc, k, 'add_component', { lcsc: 'C2286', at: [14, -6], value: 'LED' })
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN'], class: 'power' },
        { name: 'GND', pins: ['J1.GND', 'U1.GND', 'D1.1'], class: 'power' },
        { name: '3V3', pins: ['U1.VOUT', 'R1.1'] },
        { name: 'LED', pins: ['R1.2', 'D1.2'] },
      ],
    })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', {})
    k.build(doc)
    expect((await query(doc, k, 'get_board')).routing.routed).toBe('4/4 nets')
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
    // Wiggles: a turn of more than 120° (going back), or segments under 0.2 mm between two turns.
    let corners = 0
    const wiggles: string[] = []
    for (const [ti, t] of doc.pcb!.tracks.entries()) {
      for (let i = 1; i + 1 < t.points.length; i++) {
        const [a, b, c] = [t.points[i - 1], t.points[i], t.points[i + 1]]
        const u = [b[0] - a[0], b[1] - a[1]]
        const v = [c[0] - b[0], c[1] - b[1]]
        const turn = Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * (180 / Math.PI)
        if (turn > 1) corners++
        if (turn > 120) wiggles.push(`track ${ti + 1} turns back ${turn.toFixed(0)}° at ${b}`)
        if (Math.hypot(...u) < 0.2 && i > 1 && i + 2 < t.points.length) wiggles.push(`track ${ti + 1} has a ${Math.hypot(...u).toFixed(3)} mm step at ${a}`)
      }
    }
    expect(wiggles).toEqual([])
    expect(corners).toBeLessThan(30)

    // "Redo this area": reroute only what is in a box; other nets keep their copper.
    const keep = JSON.stringify(doc.pcb!.tracks.filter((t) => t.net === '3V3'))
    const again = await run(doc, k, 'autoroute', { region: [[-16, -4], [-12, 4]] })
    expect(JSON.stringify(again.pcb!.tracks.filter((t) => t.net === '3V3'))).toBe(keep)
    k.build(again)
    expect((await query(again, k, 'get_board')).routing.routed).toBe('4/4 nets')
    expect({ drc: (await query(again, k, 'run_drc')).violations.map((v: any) => v.message), stage: 'region' }).toEqual({ drc: [], stage: 'region' })

    // Again with no nets on a routed board: nothing is laid twice over existing copper.
    const half = await run(again, k, 'unroute', { nets: ['LED'] })
    k.build(half)
    const rest = JSON.stringify(half.pcb!.tracks)
    const fill = await run(half, k, 'autoroute', {})
    expect(JSON.stringify(fill.pcb!.tracks.filter((t) => t.net !== 'LED'))).toBe(rest)
    k.build(fill)
    expect({ drc: (await query(fill, k, 'run_drc')).violations.map((v: any) => v.message), stage: 'fill' }).toEqual({ drc: [], stage: 'fill' })

    // A net with a pour is left to it: its stubs and vias into the plane stay as they are.
    const withPour = await run(again, k, 'add_zone', { net: 'GND', layer: 'B.Cu' })
    k.build(withPour)
    const gndBefore = JSON.stringify(withPour.pcb!.tracks.filter((t) => t.net === 'GND'))
    expect(gndBefore).not.toBe('[]')
    const opened = await run(withPour, k, 'unroute', { nets: ['LED', 'GND'] })
    k.build(opened)
    const refill = await run(opened, k, 'autoroute', {})
    expect(refill.pcb!.tracks.some((t) => t.net === 'GND')).toBe(false)
    expect(refill.pcb!.tracks.some((t) => t.net === 'LED')).toBe(true)

    // Moving a part with unroute: a poured net loses only the copper on that part's pads.
    const moving = await run(withPour, k, 'fanout', { net: 'GND', reach: 3 }).catch(() => withPour)
    k.build(moving)
    const gndAway = moving.pcb!.tracks.filter((t) => t.net === 'GND' && !t.points.some((q) => Math.hypot(q[0] - 14, q[1] + 6) < 2.5))
    const movedR = await run(moving, k, 'move_component', { moves: [{ ref: 'D1', at: [14, -8] }], unroute: true })
    for (const t of gndAway) expect(movedR.pcb!.tracks).toContainEqual(t)
    expect(movedR.pcb!.tracks.some((t) => t.net === 'LED')).toBe(false)
    k.build(again)

    // A net with a pour is reached through it from the whole board: a region leaves it alone.
    const poured = await run(doc, k, 'add_zone', { net: 'GND', layer: 'B.Cu' })
    k.build(poured)
    const keepPoured = JSON.stringify(poured.pcb!.tracks.filter((t) => t.net === 'GND'))
    const area = await run(poured, k, 'autoroute', { region: [[-16, -4], [-12, 4]] })
    expect(area.pcb!.tracks.some((t) => t.net === 'GND')).toBe(true)
    expect(JSON.stringify(area.pcb!.tracks.filter((t) => t.net === 'GND'))).toBe(keepPoured)
    k.build(doc)
    // A hand-drawn wiggly track gets straightened and made as wide as fits.
    let hand = await run(again, k, 'unroute', { nets: ['LED'] })
    k.build(hand)
    const st = k.boardState(hand)!
    const r2 = st.board.pads.find((p) => p.ref === 'R1' && p.pin === '2')!
    const d2 = st.board.pads.find((p) => p.ref === 'D1' && p.pin === '2')!
    const zig: [number, number][] = [[r2.center.x, r2.center.y]]
    for (let i = 1; i < 12; i++) {
      const f = i / 12
      zig.push([r2.center.x + (d2.center.x - r2.center.x) * f + (i % 2 ? 0.15 : -0.15), r2.center.y + (d2.center.y - r2.center.y) * f])
    }
    zig.push([d2.center.x, d2.center.y])
    hand = await run(hand, k, 'add_track', { net: 'LED', points: zig, width: 0.2 })
    k.build(hand)
    const tidy = await run(hand, k, 'tidy_tracks', { nets: ['LED'], width: 0.4 })
    const led = tidy.pcb!.tracks.filter((t) => t.net === 'LED')
    expect(led.reduce((s, t) => s + t.points.length - 2, 0)).toBeLessThan(3)
    expect(led.some((t) => t.width >= 0.4)).toBe(true)
    k.build(tidy)
    expect({ drc: (await query(tidy, k, 'run_drc')).violations.map((v: any) => v.message), stage: 'tidy' }).toEqual({ drc: [], stage: 'tidy' })
    expect((await query(tidy, k, 'get_board')).routing.routed).toBe('4/4 nets')
  }, 300_000)

  it('routes a crowded board octilinear, all nets, clean DRC (own router)', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 30, r: 1 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: [-16, 0], rotation: 270, edge: true })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [0, 0], value: 'AMS1117-3.3' })
    for (let i = 0; i < 6; i++) {
      doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: `R${i + 1}`, at: [10, -10 + i * 4] })
      doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: `R${i + 7}`, at: [16, -10 + i * 4], rotation: 90 })
    }
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
    const nets = [
      { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN'], class: 'power' },
      { name: 'GND', pins: ['J1.GND', 'U1.GND', 'R1.1', 'R12.2'], class: 'power' },
      { name: '3V3', pins: ['U1.VOUT', 'R7.1', 'R2.1'] },
      { name: 'CC1', pins: ['J1.CC1', 'R3.1'] },
      { name: 'CC2', pins: ['J1.CC2', 'R4.1'] },
      // Crossed on purpose: R1↔R12, R2↔R11, ...
      ...Array.from({ length: 6 }, (_, i) => ({ name: `X${i}`, pins: [`R${i + 1}.2`, `R${12 - i}.1`] })),
    ]
    doc = await run(doc, k, 'connect', { nets })
    k.build(doc)
    const def = command('autoroute')!
    const prep: any = await def.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(def, {}) as never)
    expect(prep.result.unrouted).toEqual([])
    doc = applyOp(doc, { cmd: 'autoroute', args: prep }).doc
    k.build(doc)
    expect((await query(doc, k, 'get_board')).routing.routed).toBe('11/11 nets')
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
    // Every segment is 0/45/90°, except the short stub into an off-grid pad centre.
    const off: string[] = []
    for (const t of doc.pcb!.tracks)
      for (let i = 1; i < t.points.length; i++) {
        const [a, b] = [t.points[i - 1], t.points[i]]
        const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
        const dev = Math.abs(ang - Math.round(ang / 45) * 45)
        if (dev > 0.5 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.2) off.push(`${t.net} ${a} → ${b} at ${ang.toFixed(1)}°`)
      }
    expect(off).toEqual([])
    // Power at its class width almost everywhere.
    const power = doc.pcb!.tracks.filter((t) => t.net === 'VBUS' || t.net === 'GND')
    const len = (t: (typeof power)[number]) => t.points.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - t.points[i][0], p[1] - t.points[i][1]), 0)
    expect(power.filter((t) => t.width >= 0.5).reduce((s, t) => s + len(t), 0) / power.reduce((s, t) => s + len(t), 0)).toBeGreaterThan(0.9)
  }, 300_000)

  it('drills footprint holes (hot-swap socket switch pins) in the board', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 24 } } })
    // A Kailh MX socket on the back for a key centred on the origin.
    doc = await run(doc, k, 'add_component', { lcsc: 'C2803348', ref: 'K1', at: [-0.635, 3.81], side: 'bottom' })
    k.build(doc)
    const st = k.boardState(doc)!
    const r = (v: number) => Math.round(v * 1000) / 1000
    // The MX pins: (-3.81, 2.54) and (2.54, 5.08) from the key centre.
    expect(st.board.holes.map((h) => [r(h.at.x), r(h.at.y), h.d, h.ref])).toEqual([
      [-3.81, 2.54, 3, 'K1'],
      [2.54, 5.08, 3, 'K1'],
    ])
    expect(fabFiles(doc.pcb!, st.board)['board-NPTH.drl'].match(/X-3\.8100Y2\.5400/g)).toHaveLength(1)
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
  }, 60_000)

  it('says which copper a moved part leaves behind, and removes it on request', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-6, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [6, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R3', at: [0, 6] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }, { name: 'B', pins: ['R2.2', 'R3.1'] }] })
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [[-5, 0], [5, 0]] })
    doc = await run(doc, k, 'add_track', { net: 'B', layer: 'F.Cu', width: 0.25, points: [[7, 0], [7, 6], [1, 6]] })
    const def = command('move_component')!
    const kept = applyOp(doc, { cmd: 'move_component', args: parseArgs(def, { moves: [{ ref: 'R1', at: [-6, -5] }] }) })
    expect(kept.doc.pcb!.tracks).toHaveLength(2)
    expect(kept.summary).toMatch(/1 tracks\/vias of A were routed to the old position/)
    const cut = applyOp(doc, { cmd: 'move_component', args: parseArgs(def, { moves: [{ ref: 'R1', at: [-6, -5] }], unroute: true }) })
    expect(cut.doc.pcb!.tracks.map((t) => t.net)).toEqual(['B'])
    // A change that is not a move leaves the copper alone.
    const note = applyOp(doc, { cmd: 'move_component', args: parseArgs(def, { moves: [{ ref: 'R1', note: 'pull-up' }], unroute: true }) })
    expect(note.doc.pcb!.tracks).toHaveLength(2)
    expect(note.summary).toBe('moved R1')
  }, 60_000)

  it('places generic footprints by name and routes them', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow4', at: [-10, 0], rotation: 90, pin_names: { 1: 'VCC', 2: 'SDA', 3: 'SCL', 4: 'GND' } })
    doc = await run(doc, k, 'add_component', { footprint_name: 'soic8', at: [4, 0], value: 'EEPROM' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [4, 6], value: '4k7' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [8, -5], value: '100nF' })
    const [j, u, r, c] = doc.pcb!.components
    expect(c.ref).toBe('C1')
    expect([j.ref, u.ref, r.ref]).toEqual(['J1', 'U1', 'R1'])
    expect(j.footprint.pads.every((p) => p.layer === 'through' && p.drill)).toBe(true)
    expect(j.footprint.pins['2']).toBe('SDA')
    expect(u.footprint.pads).toHaveLength(8)
    expect(r.footprint.pads).toHaveLength(2)
    await expect(run(doc, k, 'add_component', { footprint_name: 'nosuchthing9', at: [0, 0] })).rejects.toThrow(/families are/)
    await expect(run(doc, k, 'add_component', { at: [0, 0] })).rejects.toThrow(/lcsc .* or footprint_name/)
    doc = await run(doc, k, 'connect', {
      nets: [
        // Branching nets: four pins on VCC, six on GND.
        { name: 'VCC', pins: ['J1.VCC', 'U1.8', 'R1.1', 'C1.1'] },
        { name: 'GND', pins: ['J1.GND', 'U1.4', 'C1.2', 'U1.1', 'U1.2', 'U1.3'] },
        { name: 'SDA', pins: ['J1.SDA', 'U1.5', 'R1.2'] },
        { name: 'SCL', pins: ['J1.SCL', 'U1.6'] },
      ],
    })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', {})
    k.build(doc)
    expect((await query(doc, k, 'get_board')).routing.routed).toBe('4/4 nets')
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
    const files = fabFiles(doc.pcb!, k.boardState(doc)!.board)
    expect(files['bom.csv']).toContain('EEPROM')
    // Bare solder pads are copper only: not in the BOM or the placement file.
    doc = await run(doc, k, 'add_component', { footprint_name: 'smtpad_w2_h1.5', ref: 'TP1', at: [-10, -7] })
    expect(doc.pcb!.components.find((c) => c.ref === 'TP1')!.dnp).toBe(true)
    k.build(doc)
    const f2 = fabFiles(doc.pcb!, k.boardState(doc)!.board)
    expect(f2['bom.csv']).not.toContain('TP1')
    expect(f2['cpl.csv']).not.toContain('TP1')
    expect(f2['cpl.csv']).toContain('U1')
  }, 300_000)

  it('places parts automatically: shorter ratsnest, no overlap, then routes clean', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 34, h: 24 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C165948', ref: 'J1', at: [-13, 0], rotation: 270, edge: true })
    // Everything else dumped in a corner, overlapping.
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [10, 8], value: 'AMS1117-3.3' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0805', at: [10, 8], value: '10uF' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0805', at: [10, 8], value: '22uF' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [10, 8], value: '1k' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', at: [10, 8], value: 'LED' })
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.5 })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'VBUS', pins: ['J1.VBUS', 'U1.VIN', 'C1.1'], class: 'power' },
        { name: 'GND', pins: ['J1.GND', 'U1.GND', 'C1.2', 'C2.2', 'D1.2'], class: 'power' },
        { name: '3V3', pins: ['U1.VOUT', 'C2.1', 'R1.1'] },
        { name: 'LED', pins: ['R1.2', 'D1.1'] },
      ],
    })
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).by_rule.courtyard_overlap).toBeGreaterThan(0)
    const placed = await run(doc, k, 'auto_place', {})
    expect(placed.pcb!.components.find((c) => c.ref === 'J1')!.at).toEqual([-13, 0])
    k.build(placed)
    const drc = await query(placed, k, 'run_drc')
    expect(drc.violations.filter((v: { rule: string }) => v.rule !== 'unrouted')).toEqual([])
    const routed = await run(placed, k, 'autoroute', {})
    k.build(routed)
    expect((await query(routed, k, 'get_board')).routing.routed).toBe('4/4 nets')
    expect((await query(routed, k, 'run_drc')).violations).toEqual([])
  }, 300_000)

  it('pours copper that keeps clearance and connects its net', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 26 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', ref: 'U1', at: [0, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R1', at: [12, 6] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R2', at: [-12, -6] })
    doc = await run(doc, k, 'connect', {
      nets: [
        { name: 'GND', pins: ['U1.GND', 'R1.2', 'R2.2'] },
        { name: '3V3', pins: ['U1.VOUT', 'R1.1'] },
      ],
    })
    k.build(doc)
    expect((await query(doc, k, 'get_board')).routing.routed).toBe('0/2 nets')

    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'F.Cu' })
    k.build(doc)
    const board = await query(doc, k, 'get_board')
    expect(board.zones).toHaveLength(1)
    expect(board.zones[0].area).toBeGreaterThan(700)
    // The pour ties all GND pads together; 3V3 is still open.
    expect(board.nets.find((n: { name: string }) => n.name === 'GND').routed).toBe(true)
    expect(board.nets.find((n: { name: string }) => n.name === '3V3').routed).toBe(false)

    const drc = await query(doc, k, 'run_drc')
    expect(drc.by_rule.short ?? 0).toBe(0)
    expect(drc.by_rule.clearance ?? 0).toBe(0)

    // The fill stays clear of other nets' pads.
    const st = k.boardState(doc)!
    const { overlaps, offset } = await import('../src/engine/pcb/poly')
    for (const p of st.board.pads.filter((x) => x.net !== 'GND')) {
      for (const reg of st.zones[0].regions) expect(overlaps(reg, offset([p.outline], 0.19))).toBe(false)
    }

    const files = fabFiles(doc.pcb!, st.board, st.zones)
    expect(files['board-F_Cu.gtl']).toContain('%LPC*%')

    doc = await run(doc, k, 'remove_zones', { net: 'GND' })
    expect(doc.pcb!.zones).toEqual([])
    await expect(run(doc, k, 'remove_zones', {})).rejects.toThrow(/give numbers/)
    expect((await runSummary(doc, k, 'remove_zones', { net: 'GND' })).summary).toMatch(/no pour on net "GND"/)
    await expect(run(doc, k, 'add_zone', { net: 'NOPE', layer: 'F.Cu' })).rejects.toThrow(/no net "NOPE"/)

    // A pour with a small clearance still keeps the other net's (larger) class clearance, as DRC asks.
    doc = await run(doc, k, 'set_net_class', { name: 'wide', clearance: 0.5 })
    doc = await run(doc, k, 'connect', { nets: [{ name: '3V3', class: 'wide', pins: ['U1.VOUT'] }] })
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'F.Cu', clearance: 0.25 })
    k.build(doc)
    const st2 = k.boardState(doc)!
    for (const p of st2.board.pads.filter((x) => x.net === '3V3'))
      for (const reg of st2.zones[0].regions) expect(overlaps(reg, offset([p.outline], 0.49))).toBe(false)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: { message: string }) => v.message.startsWith('zone'))).toEqual([])
  }, 60_000)

  it('stitches pours on two layers with vias that keep clearance', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    // R1's GND pad is on top, R2's on the bottom: only stitching joins them.
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R1', at: [-8, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R2', at: [8, 0], side: 'bottom' })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'GND', pins: ['R1.2', 'R2.2'] }, { name: 'SIG', pins: ['R1.1', 'R2.1'] }] })
    await expect(run(doc, k, 'stitch_vias', {})).rejects.toThrow(/two layers/)
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'F.Cu' })
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'B.Cu' })
    k.build(doc)
    doc = await run(doc, k, 'stitch_vias', { pitch: 4 })
    const n = doc.pcb!.vias.length
    expect(n).toBeGreaterThan(5)
    k.build(doc)
    expect((await query(doc, k, 'get_board')).nets.find((x: { name: string }) => x.name === 'GND').routed).toBe(true)
    // Again: replaces, not adds.
    doc = await run(doc, k, 'stitch_vias', { pitch: 4 })
    expect(doc.pcb!.vias.length).toBe(n)
    doc = await run(doc, k, 'autoroute', {})
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
  }, 120_000)

  it('stitches a board with planes on three layers', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 60, h: 30 } }, layers: 4 })
    // Pours on three layers around parts on both sides. (The slow case, a real 4-layer board where it
    // took minutes, needs that board's copper: its fix was measured on it, 1.7 s and a clean DRC.)
    const pins: string[] = []
    for (let i = 0; i < 18; i++)
      for (let j = 0; j < 6; j++) {
        const ref = `R${i * 6 + j + 1}`
        doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref, at: [-26 + i * 3, -10 + j * 4], side: (i + j) % 2 ? 'bottom' : 'top' })
        pins.push(`${ref}.2`)
      }
    doc = await run(doc, k, 'connect', { nets: [{ name: 'GND', pins }, { name: 'S', pins: pins.map((p) => p.replace('.2', '.1')) }] })
    for (const layer of ['F.Cu', 'In1.Cu', 'B.Cu']) doc = await run(doc, k, 'add_zone', { net: 'GND', layer })
    k.build(doc)
    const st = k.boardState(doc)!
    const { fillZones, stitchPoints } = await import('../src/engine/pcb/zones')
    const fills = fillZones(doc.pcb!, st.board, { floating: true })
    expect(fills.every((f) => f.area > 500)).toBe(true)
    const t = Date.now()
    const pts = stitchPoints(doc.pcb!, st.board, fills, 'GND', { pitch: 3, diameter: 0.6, drill: 0.3, clearance: 0.2 })
    expect(Date.now() - t).toBeLessThan(5000)
    expect(pts.length).toBeGreaterThan(20)
  }, 120_000)

  it('stitches a small pour island the grid misses', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [2.4, 2.4] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [-9, -6], side: 'bottom' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R3', at: [-9, 6] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'GND', pins: ['R1.2', 'R2.2', 'R3.2'] }, { name: 'S', pins: ['R1.1', 'R3.1'] }] })
    // A closed loop of another net on top fences R1 into an island that lies between the 5 mm grid points.
    const loop = [[0.6, 0.6], [4.4, 0.6], [4.4, 4.4], [0.6, 4.4], [0.6, 0.6]]
    doc = await run(doc, k, 'add_track', { net: 'S', layer: 'F.Cu', width: 0.2, points: loop })
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'F.Cu' })
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'B.Cu' })
    k.build(doc)
    // Both the outer top fill (R3) and the island (R1) are kept: two regions on F.Cu.
    expect(k.boardState(doc)!.zones.find((z) => z.layer === 'F.Cu')!.regions.length).toBe(2)
    doc = await run(doc, k, 'stitch_vias', { pitch: 5 })
    k.build(doc)
    const inside = doc.pcb!.vias.filter((v) => v.at[0] > 0.6 && v.at[0] < 4.4 && v.at[1] > 0.6 && v.at[1] < 4.4)
    expect(inside.length).toBeGreaterThan(0)
    expect((await query(doc, k, 'get_board')).nets.find((x: { name: string }) => x.name === 'GND').routed).toBe(true)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule !== 'unrouted')).toEqual([])
  }, 120_000)

  it('routes the rest of a net when one pin is walled in, and names that pin', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 20 } }, layers: 2 })
    for (const [ref, x, y] of [['R1', -12, 0], ['R2', 0, 6], ['R3', 12, 0], ['R4', 0, -6]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, y] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'P', pins: ['R1.1', 'R2.1', 'R3.1', 'R4.1'] }] })
    // A keep-out on both layers around R4: no track or via can reach its pads.
    doc = await run(doc, k, 'add_keepout', { name: 'cage', rect: { at: [0, -6], w: 6, h: 5 }, forbid: ['tracks', 'vias'] })
    k.build(doc)
    const started = Date.now()
    doc = await run(doc, k, 'autoroute', { timeout: 30 })
    // The walled pin is found unreachable at once, not after the whole budget.
    expect(Date.now() - started).toBeLessThan(15_000)
    const pcb = doc.pcb!
    expect(pcb.tracks.filter((t) => t.net === 'P').length).toBeGreaterThan(0)
    k.build(doc)
    const st = k.boardState(doc)!
    // R1, R2 and R3 are joined; only R4 is left.
    const lines = st.ratsnest.lines.filter((l) => l.net === 'P')
    expect(lines).toHaveLength(1)
    expect([lines[0].from, lines[0].to]).toContain('R4.1')
    expect(st.ratsnest.unrouted).toContain('P')
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => ['short', 'clearance', 'keepout'].includes(v.rule))).toEqual([])
    const op = command('autoroute')!
    const prep = (await op.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(op, { nets: ['P'], timeout: 30 }) as never)) as { result: { unrouted: string[]; partial: Record<string, string[]>; blocked: Record<string, string[]> } }
    expect(prep.result.unrouted).toEqual(['P'])
    expect(prep.result.partial).toEqual({ P: ['R4.1'] })
    // It says which pin is walled in, so the next step is not a blind retry.
    expect(prep.result.blocked.P.join(' ')).toMatch(/R4\.1 is walled in \([\d.]+ mm² free/)
    const summary = applyOp(doc, { cmd: 'autoroute', args: prep as never }).summary
    expect(summary).toContain('routed except P (R4.1)')
    expect(summary).toContain('blocked: P: R4.1 is walled in')
    expect(prep.result.blocked.P.join(' ')).toContain('keepout cage')
  }, 120_000)

  it('allows small vias and close via holes only under the multilayer fab rules', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 6 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R1', at: [8, -6] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'B', pins: ['R1.2'] }] })
    doc = await run(doc, k, 'set_net_class', { name: 'fine', track: 0.1, clearance: 0.1, via_drill: 0.2, via_diameter: 0.35 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', class: 'fine', pins: ['R1.1'] }] })
    // Two A vias whose holes are 0.3 mm apart edge to edge.
    doc = await run(doc, k, 'add_via', { net: 'A', at: [0, 0] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [0.5, 0] })
    k.build(doc)
    const std = (await query(doc, k, 'run_drc')).violations.map((v: any) => v.rule)
    expect(std).toContain('via')
    expect(std).toContain('hole_to_hole')
    doc = await run(doc, k, 'set_board', { rules: 'jlcpcb-multilayer' })
    k.build(doc)
    const ml = (await query(doc, k, 'run_drc')).violations.filter((v: any) => ['via', 'hole_to_hole', 'drill'].includes(v.rule))
    expect(ml).toEqual([])
    // Still below the multilayer limits: 0.1 mm holes are not allowed on this 1.6 mm board.
    doc = await run(doc, k, 'set_net_class', { name: 'fine', via_drill: 0.1, via_diameter: 0.2 })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [5, 5] })
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations.some((v: any) => v.rule === 'via')).toBe(true)
    // Two layers cannot take the multilayer limits.
    await expect(run(doc, k, 'set_board', { layers: 2, rules: 'jlcpcb-multilayer' })).rejects.toThrow(/4 or more/)
  }, 120_000)

  it('puts a via in the pad only when asked, on a multilayer board, and reports open ones', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 6 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [0, 0] })
    // Walls of another net all round R1.1 on every layer: no stub leaves it.
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R2', at: [5, 5] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'GND', pins: ['R1.1', 'R2.1'] }, { name: 'W', pins: ['R2.2'] }] })
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'In1.Cu' })
    doc = await run(doc, k, 'set_net_class', { name: 'default', via_drill: 0.2, via_diameter: 0.4, clearance: 0.1, track: 0.1 })
    k.build(doc)
    const p1 = k.boardState(doc)!.board.pads.find((p) => p.ref === 'R1' && p.pin === '1')!
    const [x, y] = [p1.center.x, p1.center.y]
    // A ring of W just outside the pad on F.Cu (the stub's layer): no stub leaves the pad.
    const ox = p1.outline.map((q) => q.x)
    const oy = p1.outline.map((q) => q.y)
    const [x0, x1, y0, y1] = [Math.min(...ox) - 0.2, Math.max(...ox) + 0.2, Math.min(...oy) - 0.2, Math.max(...oy) + 0.2]
    doc = await run(doc, k, 'add_track', { net: 'W', layer: 'F.Cu', width: 0.1, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] })
    k.build(doc)
    await expect(run(doc, k, 'fanout', { net: 'GND', pins: ['R1.1'], reach: 1 })).rejects.toThrow(/no via within/)
    // Not on the standard rules.
    await expect(run(doc, k, 'fanout', { net: 'GND', pins: ['R1.1'], reach: 1, via_in_pad: true })).rejects.toThrow(/jlcpcb-multilayer/)
    doc = await run(doc, k, 'set_board', { rules: 'jlcpcb-multilayer' })
    k.build(doc)
    doc = await run(doc, k, 'fanout', { net: 'GND', pins: ['R1.1'], reach: 1, via_in_pad: true })
    const via = doc.pcb!.vias.at(-1)!
    expect(via.in_pad).toBe(true)
    expect(via.at).toEqual([x, y])
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'via_in_pad')).toEqual([])
    // An open via in a small pad is reported.
    const k2 = k.boardState(doc)!.board.pads.find((p) => p.ref === 'R2' && p.pin === '1')!
    doc = await run(doc, k, 'add_via', { net: 'GND', at: [k2.center.x, k2.center.y] })
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'via_in_pad')).toHaveLength(1)
  }, 120_000)

  it('names the pads already joined on each side of a missing connection', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 2 })
    for (const [ref, x] of [['R1', -8], ['R2', -4], ['R3', 6]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1', 'R3.1'] }] })
    k.build(doc)
    const [p1, p2] = ['R1.2', 'R2.1'].map((id) => k.boardState(doc)!.board.pads.find((p) => `${p.ref}.${p.pin}` === id)!)
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', points: [[p1.center.x, p1.center.y], [p2.center.x, p2.center.y]] })
    k.build(doc)
    const line = k.boardState(doc)!.ratsnest.lines.find((l) => l.net === 'A')!
    expect(line.islands!.flat().sort()).toEqual(['R1.2', 'R2.1', 'R3.1'])
    const pr = (await query(doc, k, 'get_problems', { domain: 'pcb' })).problems.find((x: any) => x.rule === 'unrouted')
    expect(pr.message).toContain('or join any pad of each side')
    expect(pr.message).toContain('R1.2')
  }, 60_000)

  it('clears other nets copper a moved part lands on when unrouting', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 2 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-8, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [8, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'B', pins: ['R2.1', 'R2.2'] }] })
    // A B track and a B via where R1 is going.
    // R1.1 lands at x = -2.825 (0603 pads 1.65 mm apart): a B track runs right through it.
    doc = await run(doc, k, 'add_track', { net: 'B', layer: 'F.Cu', points: [[-2.8, -3], [-2.8, 3]] })
    doc = await run(doc, k, 'add_via', { net: 'B', at: [4, 4] })
    doc = await run(doc, k, 'add_track', { net: 'B', layer: 'F.Cu', points: [[-10, 6], [10, 6]] })
    // A stitching via of B where R1.2 lands (x = -1.175).
    doc = await run(doc, k, 'add_zone', { net: 'B', layer: 'B.Cu' })
    doc = { ...doc, pcb: { ...doc.pcb!, vias: [...doc.pcb!.vias, { net: 'B', at: [-1.175, 0], drill: 0.3, diameter: 0.6, stitch: true }] } }
    k.build(doc)
    const r = await runSummary(doc, k, 'move_component', { moves: [{ ref: 'R1', at: [-2, 0] }], unroute: true })
    expect(r.summary).toContain('of B under the new pads')
    expect(r.doc.pcb!.tracks).toHaveLength(1)
    expect(r.doc.pcb!.tracks[0].points[0]).toEqual([-10, 6])
    expect(r.doc.pcb!.vias).toHaveLength(1)
    k.build(r.doc)
    expect((await query(r.doc, k, 'run_drc')).violations.filter((v: any) => ['short', 'clearance'].includes(v.rule))).toEqual([])
  }, 60_000)

  it('sizes add_via from the board default class, or as given', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 6 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R1', at: [0, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }] })
    doc = await run(doc, k, 'set_net_class', { name: 'default', via_drill: 0.2, via_diameter: 0.4 })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [5, 5] })
    expect(doc.pcb!.vias.at(-1)).toMatchObject({ drill: 0.2, diameter: 0.4 })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [8, 5], drill: 0.15, diameter: 0.25 })
    expect(doc.pcb!.vias.at(-1)).toMatchObject({ drill: 0.15, diameter: 0.25 })
    await expect(run(doc, k, 'add_via', { net: 'A', at: [8, 8], drill: 0.4, diameter: 0.3 })).rejects.toThrow(/smaller than its diameter/)
    // A filled via-in-pad on a signal pad: refused on standard rules, clean on multilayer ones.
    k.build(doc)
    const p1 = k.boardState(doc)!.board.pads.find((p) => p.ref === 'R1' && p.pin === '1')!
    const at: [number, number] = [p1.center.x, p1.center.y]
    await expect(run(doc, k, 'add_via', { net: 'A', at, drill: 0.15, diameter: 0.25, in_pad: true })).rejects.toThrow(/jlcpcb-multilayer/)
    doc = await run(doc, k, 'set_board', { rules: 'jlcpcb-multilayer' })
    doc = await run(doc, k, 'add_via', { net: 'A', at, drill: 0.15, diameter: 0.25, in_pad: true })
    expect(doc.pcb!.vias.at(-1)!.in_pad).toBe(true)
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'via_in_pad')).toEqual([])
  }, 60_000)

  it('keeps new vias a drill-to-drill distance from the vias already there', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 2 })
    for (const [ref, x, y] of [['R1', -8, 0], ['R2', 8, 0]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, y] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1', 'R2.2'] }, { name: 'B', pins: ['R1.2', 'R2.1'] }] })
    // Rows of foreign vias 0.9 mm apart (legal among themselves): a B via squeezed between two
    // of them keeps copper clearance but its hole would come too close to theirs.
    for (let x = -6; x <= 6; x += 0.9) for (const y of [-1.4, 1.4]) doc = await run(doc, k, 'add_via', { net: 'A', at: [x, y] })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { nets: ['B'], timeout: 20 })
    k.build(doc)
    const holes = (await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'hole_to_hole')
    expect(holes).toEqual([])
  }, 120_000)

  it('keeps the larger clearance of an existing net with a wide class', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 12 } }, layers: 2 })
    for (const [ref, x, y] of [['R1', -10, 0], ['R2', 10, 0], ['R3', -10, -3], ['R4', 10, -3]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, y] })
    doc = await run(doc, k, 'set_net_class', { name: 'wide', clearance: 0.6, track: 0.2 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'W', class: 'wide', pins: ['R1.2', 'R2.1'] }, { name: 'S', pins: ['R3.2', 'R4.1'] }] })
    // W runs straight across; S has to pass it no closer than W's 0.6 mm.
    doc = await run(doc, k, 'add_track', { net: 'W', layer: 'F.Cu', width: 0.2, points: [[-9.2, 0], [9.2, 0]] })
    doc = await run(doc, k, 'add_track', { net: 'W', layer: 'F.Cu', width: 0.2, points: [[0, 0], [0, -5]] })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { nets: ['S'], timeout: 20 })
    k.build(doc)
    expect(doc.pcb!.tracks.some((t) => t.net === 'S')).toBe(true)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'clearance' || v.rule === 'short')).toEqual([])
  }, 120_000)

  it('necks a class-width track down where it passes too close to a foreign pad', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 20, h: 10 } }, layers: 2 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [0, 0] })
    doc = await run(doc, k, 'set_net_class', { name: 'rail', track: 0.4, clearance: 0.2 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'B', class: 'rail', pins: ['R1.2'] }] })
    k.build(doc)
    const board = k.boardState(doc)!.board
    const pad = board.pads.find((p) => p.net === 'A')!
    const top = Math.max(...pad.outline.map((q) => q.y))
    const cls = board.netClass.get('B')!
    // 20 µm inside the clearance at class width, as a grid-routed track can end up.
    const y = top + cls.clearance + cls.track / 2 - 0.02
    const { widenTracks } = await import('../src/engine/pcb/autoroute')
    const out = widenTracks([{ net: 'B', layer: 'F.Cu', width: cls.track, points: [[-8, y], [8, y]] }], board)
    expect(out).toHaveLength(1)
    expect(out[0].width).toBeLessThan(cls.track)
    expect(top + cls.clearance).toBeLessThanOrEqual(y - out[0].width / 2 + 1e-6)
  }, 60_000)

  it('keeps tracks the hole-to-copper distance from unplated holes', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 12 } }, layers: 2 })
    for (const [ref, x] of [['R1', -10], ['R2', 10]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }] })
    // Right on the straight line: the track has to bend around with 0.25 mm, not the 0.2 mm class clearance.
    doc = await run(doc, k, 'add_mounting_hole', { holes: [{ at: [0, 0], d: 1 }] })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { timeout: 20 })
    k.build(doc)
    const v = (await query(doc, k, 'run_drc')).violations
    expect(v.filter((x: any) => x.rule === 'hole_to_copper')).toEqual([])
    expect(doc.pcb!.tracks.length).toBeGreaterThan(0)
  }, 120_000)

  it('routes a net with a pour to the pour: a stub and a via per pin, not pin to pin', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 20 } }, layers: 4 })
    const at = [[-15, 6], [0, 6], [15, 6], [-15, -6], [0, -6], [15, -6]] as const
    for (const [i, [x, y]] of at.entries()) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: `C${i + 1}`, at: [x, y] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VCC', pins: at.map((_, i) => `C${i + 1}.1`) }] })
    // A power plane on an inner layer that nothing touches yet.
    doc = await run(doc, k, 'add_zone', { net: 'VCC', layer: 'In2.Cu' })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { nets: ['VCC'], timeout: 30 })
    k.build(doc)
    const pcb = doc.pcb!
    // One via per pin into the plane, and only short stubs: far less copper than joining six pins 15 mm apart.
    expect(pcb.vias.filter((v) => v.net === 'VCC')).toHaveLength(6)
    const length = pcb.tracks.filter((t) => t.net === 'VCC').reduce((s, t) => s + t.points.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - t.points[i][0], q[1] - t.points[i][1]), 0), 0)
    expect(length).toBeLessThan(12)
    expect((await query(doc, k, 'get_board')).nets.find((x: { name: string }) => x.name === 'VCC').routed).toBe(true)
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
    // Routing it again: the pour is held only by the vias being replaced. It still counts as the pour.
    doc = await run(doc, k, 'autoroute', { nets: ['VCC'], timeout: 30 })
    k.build(doc)
    expect(doc.pcb!.vias.filter((v) => v.net === 'VCC')).toHaveLength(6)
    expect((await query(doc, k, 'get_board')).nets.find((x: { name: string }) => x.name === 'VCC').routed).toBe(true)
  }, 120_000)

  it('keeps the vias of one net a drill-to-drill distance apart', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 4 })
    // Pins of one net on both sides, close together, joining a plane on In2. (A guard: the case that
    // put two vias of a net 0.1 mm apart was seen on a QFN-128 board and is not reproduced this small.)
    for (const [i, x] of [-0.6, 0.6].entries()) doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: `C${i + 1}`, at: [x, 0], rotation: 90 })
    for (const [i, x] of [-0.6, 0.6].entries()) doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: `D${i + 1}`, at: [x, 0], rotation: 90, side: 'bottom' })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VCC', pins: ['C1.1', 'C2.1', 'D1.1', 'D2.1'] }] })
    doc = await run(doc, k, 'add_zone', { net: 'VCC', layer: 'In2.Cu' })
    k.build(doc)
    doc = await run(doc, k, 'autoroute', { nets: ['VCC'], timeout: 30 })
    k.build(doc)
    const vias = doc.pcb!.vias.filter((v) => v.net === 'VCC')
    expect(vias.length).toBeGreaterThan(0)
    for (const [i, a] of vias.entries()) for (const c of vias.slice(i + 1)) expect(Math.hypot(a.at[0] - c.at[0], a.at[1] - c.at[1]) - 0.3).toBeGreaterThanOrEqual(0.5 - 1e-6)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => v.rule === 'hole_to_hole')).toEqual([])
  }, 120_000)

  it('fans pins out to their plane with short stubs and vias, and says which it could not', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 4 })
    const at = [[-8, 4], [-4, 4], [0, 4], [4, 4], [8, 4]] as const
    for (const [i, [x, y]] of at.entries()) doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: `C${i + 1}`, at: [x, y] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'C9', at: [12, -6], side: 'bottom' })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VCC', pins: [...at.map((_, i) => `C${i + 1}.1`), 'C9.1'] }, { name: 'GND', pins: ['C9.2'] }] })
    // A GND pour on the bottom is in the way of every via: it refills around them, no obstacle.
    doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'B.Cu' })
    // The plane covers the left of the board only: C9 is outside it.
    doc = await run(doc, k, 'add_zone', { net: 'VCC', layer: 'In2.Cu', polygon: [[-15, -10], [9.5, -10], [9.5, 10], [-15, 10]] })
    k.build(doc)
    const op = command('fanout')!
    const prep = (await op.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(op, { net: 'VCC' }) as never)) as never
    const r = applyOp(doc, { cmd: 'fanout', args: prep })
    doc = r.doc
    expect(r.summary).toMatch(/fanned out 5 pin\(s\) of VCC/)
    expect(r.summary).toMatch(/C9\.1 \(no via within 1\.6 mm: not over the VCC pour/)
    k.build(doc)
    const pcb = doc.pcb!
    expect(pcb.vias.filter((v) => v.net === 'VCC')).toHaveLength(5)
    for (const t of pcb.tracks.filter((x) => x.net === 'VCC')) expect(Math.hypot(t.points[1][0] - t.points[0][0], t.points[1][1] - t.points[0][1])).toBeLessThanOrEqual(1.6 + 1e-6)
    // The five are one net through the plane; only C9 is left.
    const lines = k.boardState(doc)!.ratsnest.lines.filter((l) => l.net === 'VCC')
    expect(lines).toHaveLength(1)
    expect([lines[0].from, lines[0].to]).toContain('C9.1')
    expect((await query(doc, k, 'run_drc')).violations).toEqual([])
    // Again: the fanned-out pads are joined now, nothing more is added.
    await expect(op.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(op, { net: 'VCC' }) as never)).rejects.toThrow(/C9\.1/)
  }, 120_000)

  it('fans a QFN pin out with a dogleg when there is no room for a via beside it', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 4 })
    // Fine-pitch rules, as a 0.4 mm QFN needs.
    doc = await run(doc, k, 'set_net_class', { name: 'default', track: 0.13, clearance: 0.1, via_diameter: 0.5, via_drill: 0.3 })
    doc = await run(doc, k, 'add_component', { footprint_name: 'qfn48_p0.4mm', ref: 'U1', at: [0, 0] })
    k.build(doc)
    const pads = k.boardState(doc)!.board.pads.filter((p) => p.ref === 'U1')
    // A pin in the middle of the bottom row, and its neighbours on other nets.
    const row = pads.filter((p) => Math.abs(p.center.y - Math.min(...pads.map((q) => q.center.y))) < 0.01).sort((a, c) => a.center.x - c.center.x)
    const mid = row[Math.floor(row.length / 2)]
    const others = row.filter((p) => p !== mid)
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VCC', pins: [`U1.${mid.pin}`] }, ...others.map((p, i) => ({ name: `S${i}`, pins: [`U1.${p.pin}`] }))] })
    // A via of another net straight out of the pin: the straight way is taken, the dogleg goes round it.
    doc = await run(doc, k, 'add_via', { net: 'S0', at: [mid.center.x, mid.center.y - 1.3] })
    // Under the body (an exposed pad, or BGA balls on the far side): no vias there.
    doc = await run(doc, k, 'add_keepout', { name: 'body', rect: { at: [0, 0], w: 4.2, h: 4.2 }, forbid: ['vias'] })
    doc = await run(doc, k, 'add_zone', { net: 'VCC', layer: 'In2.Cu' })
    k.build(doc)
    const op = command('fanout')!
    const prep = (await op.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(op, { net: 'VCC', reach: 2.5 }) as never)) as never
    doc = applyOp(doc, { cmd: 'fanout', args: prep }).doc
    k.build(doc)
    const stub = doc.pcb!.tracks.find((t) => t.net === 'VCC')!
    // Out of the row first, then on: three points.
    expect(stub.points).toHaveLength(3)
    expect(stub.points[1][0]).toBeCloseTo(mid.center.x, 3)
    expect((await query(doc, k, 'run_drc')).violations.filter((v: any) => ['clearance', 'short', 'hole_to_hole'].includes(v.rule))).toEqual([])
  }, 120_000)

  it('accepts a thin bridge between two neighbouring pins of one net as a neck', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 2 })
    doc = await run(doc, k, 'set_net_class', { name: 'default', track: 0.13, clearance: 0.1, via_diameter: 0.5, via_drill: 0.3 })
    doc = await run(doc, k, 'set_net_class', { name: 'rail', track: 0.3, clearance: 0.13 })
    doc = await run(doc, k, 'add_component', { footprint_name: 'qfn48_p0.4mm', ref: 'U1', at: [0, 0] })
    k.build(doc)
    const pads = k.boardState(doc)!.board.pads.filter((p) => p.ref === 'U1')
    const row = pads.filter((p) => Math.abs(p.center.y - Math.min(...pads.map((q) => q.center.y))) < 0.01).sort((a, c) => a.center.x - c.center.x)
    const [a, c] = [row[4], row[5]]
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VDD', class: 'rail', pins: [`U1.${a.pin}`, `U1.${c.pin}`] }] })
    doc = await run(doc, k, 'add_track', { net: 'VDD', layer: 'F.Cu', width: 0.15, points: [[a.center.x, a.center.y], [c.center.x, c.center.y]] })
    k.build(doc)
    const v = (await query(doc, k, 'run_drc')).violations
    expect(v.filter((x: any) => x.rule === 'track_width')).toEqual([])
    // A thin track of the class in open space is still reported.
    doc = await run(doc, k, 'add_track', { net: 'VDD', layer: 'F.Cu', width: 0.15, points: [[c.center.x, c.center.y - 3], [c.center.x + 5, c.center.y - 3]] })
    k.build(doc)
    expect((await query(doc, k, 'run_drc')).violations.filter((x: any) => x.rule === 'track_width')).toHaveLength(1)
  }, 120_000)

  it('routes a net whose only way round goes far outside the pads', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 60, h: 30 } }, layers: 2 })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R1', at: [-2, 0] })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R2', at: [2, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.2', 'R2.1'] }, { name: 'W', pins: ['R1.1'] }] })
    // A U-shaped wall of another net on both layers: open only 12 mm away to the right, far
    // outside the pads' box plus the router's first margins.
    const wall = [[-1, 9], [-1, -9], [13, -9], [13, 9]]
    const cup = [[1, -9], [1, 12], [-4, 12], [-4, -12], [16, -12], [16, 12], [11, 12], [11, -6], [3, -6], [3, 12]]
    for (const layer of ['F.Cu', 'B.Cu']) {
      doc = await run(doc, k, 'add_track', { net: 'W', layer, width: 0.3, points: wall })
      doc = await run(doc, k, 'add_track', { net: 'W', layer, width: 0.3, points: cup })
    }
    k.build(doc)
    const t = Date.now()
    doc = await run(doc, k, 'autoroute', { nets: ['A'], timeout: 60 })
    k.build(doc)
    expect((await query(doc, k, 'get_board')).routing.routed).toBe('1/1 nets')
    expect(Date.now() - t).toBeLessThan(30_000)
  }, 120_000)

  it('names the track that walls a pin in', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 2 })
    for (const [ref, x, y] of [['R1', 0, 0], ['R2', 10, 0], ['R3', -10, 6], ['R4', -10, -6]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, y] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1', 'R2.1'] }, { name: 'F', pins: ['R3.1', 'R4.1'] }] })
    // A ring of F on both layers around R1: track 1 (top) and track 2 (bottom).
    const ring = [[-3, -2.5], [3, -2.5], [3, 2.5], [-3, 2.5], [-3, -2.5]]
    // A track of A comes first in the document: rerouting A drops it from the router's copy, and the
    // ring must still be called by its own numbers (2 and 3), not by their place in that copy.
    doc = await run(doc, k, 'add_track', { net: 'A', layer: 'F.Cu', width: 0.25, points: [[9, 4], [11, 4]] })
    doc = await run(doc, k, 'add_track', { net: 'F', layer: 'F.Cu', width: 0.25, points: ring })
    doc = await run(doc, k, 'add_track', { net: 'F', layer: 'B.Cu', width: 0.25, points: ring })
    k.build(doc)
    const op = command('autoroute')!
    const prep = (await op.prepare!({ doc, kernel: localKernel(k, doc), services }, parseArgs(op, { nets: ['A'], timeout: 20 }) as never)) as { result: { unrouted: string[]; blocked: Record<string, string[]> } }
    expect(prep.result.unrouted).toEqual(['A'])
    const why = prep.result.blocked.A.join(' ')
    expect(why).toMatch(/R1\.1 is walled in/)
    expect(why).toContain('track 2 (F, F.Cu)')
    expect(why).toContain('track 3 (F, B.Cu)')
    // Those numbers are the ones get_copper and edit_copper use.
    const copper = await query(doc, k, 'get_copper', { tracks: [2, 3] })
    expect(copper.objects.map((o: { net: string; layer: string }) => `${o.net} ${o.layer}`)).toEqual(['F F.Cu', 'F B.Cu'])
  }, 120_000)

  it('reports fully blocked and unattempted nets as unrouted', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 24, h: 16 } } })
    for (const [ref, x] of [['R1', -7], ['R2', 7]] as const) doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref, at: [x, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1', 'R2.1'] }, { name: 'B', pins: ['R1.2', 'R2.2'] }] })
    doc = await run(doc, k, 'add_keepout', { name: 'cage', rect: { at: [7, 0], w: 5, h: 5 }, forbid: ['tracks', 'vias'] })
    k.build(doc)
    const board = k.boardState(doc)!.board
    for (const budget of [0, 5_000]) {
      const r = routeBoard(doc.pcb!, board, { budget })
      expect(r.tracks).toEqual([])
      expect(r.vias).toEqual([])
      expect(r.unrouted).toEqual(['A', 'B'])
      expect(r.partial.size).toBe(0)
    }
  }, 60_000)

  it('exports vendor models to STEP', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 20, h: 15 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', ref: 'U1', at: [2, 1], rotation: 90 })
    k.build(doc)
    const blocks = await k.export('step', ['part_U1'])
    const obj = readFileSync(new URL('./fixtures/sot223.obj', import.meta.url), 'utf8')
    const detail = await k.export('step', ['board', 'part_U1'], { U1: obj })
    expect(detail.size).toBeGreaterThan(blocks.size * 50)
    const text = await detail.text()
    expect(text).toContain('ADVANCED_FACE')
    // The model sits on the board where the part is (x from 2-3.3 to 2+3.3 after the 90° turn).
    const xs = [...text.matchAll(/CARTESIAN_POINT\('',\(([-\d.E+]+),([-\d.E+]+),([-\d.E+]+)\)\)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
    const zs = xs.map((p) => p[2])
    expect(Math.max(...zs)).toBeGreaterThan(2.5)
    expect(Math.max(...zs)).toBeLessThan(4)
  }, 120_000)

  it('keeps schematic wires and splits automatic nets when they go', async () => {
    const { schematic } = await import('../src/engine/pcb/schematic')
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    for (const [ref, x] of [['R1', -8], ['R2', 0], ['R3', 8]] as const) doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref, at: [x, 0] })

    // A chain R1.2 — R2.1 — R3.1: one net, two wires, no labels needed.
    doc = await run(doc, k, 'wire_pins', { pins: ['R1.2', 'R2.1', 'R3.1'] })
    expect(doc.pcb!.wires).toHaveLength(2)
    let sch = schematic(doc.pcb!)
    expect(sch.wires).toHaveLength(2)
    expect(sch.symbols.find((s) => s.ref === 'R1')!.labels['2']).toBe(false)
    expect(sch.wires[0].path[0]).toEqual([sch.symbols[0].x + 20, sch.symbols[0].y])

    // Bend points are kept.
    doc = await run(doc, k, 'wire_pins', { pins: ['R1.2', 'R2.1'], points: [[100, 60], [100, 80]] })
    sch = schematic(doc.pcb!)
    const bent = sch.wires.find((w) => w.routed)!.path
    expect(bent).toContainEqual([100, 60])
    expect(bent).toContainEqual([100, 80])
    for (let i = 1; i < bent.length; i++) expect(bent[i][0] === bent[i - 1][0] || bent[i][1] === bent[i - 1][1]).toBe(true)
    // Every wire is orthogonal and leaves its pin outwards.
    for (const w of sch.wires) for (let i = 1; i < w.path.length; i++) expect(w.path[i][0] === w.path[i - 1][0] || w.path[i][1] === w.path[i - 1][1]).toBe(true)

    // Removing the middle wire splits the automatic net in two.
    doc = await run(doc, k, 'remove_wires', { wires: [['R2.1', 'R3.1']] })
    expect(doc.pcb!.nets.map((n) => n.pins.sort())).toEqual([['R1.2', 'R2.1']])
    doc = await run(doc, k, 'wire_pins', { pins: ['R2.2', 'R3.2'], net: 'OUT' })
    doc = await run(doc, k, 'wire_pins', { pins: ['R3.2', 'R1.1'] })
    // On a named net only the drawing goes; labels come back.
    doc = await run(doc, k, 'remove_wires', { wires: [['R1.1', 'R3.2']] })
    expect(doc.pcb!.nets.find((n) => n.name === 'OUT')!.pins).toContain('R1.1')
    expect(schematic(doc.pcb!).symbols.find((s) => s.ref === 'R1')!.labels['1']).toBe(true)

    // Wires follow the netlist: disconnecting a pin drops its wires.
    doc = await run(doc, k, 'disconnect', { pins: ['R2.2'] })
    expect(doc.pcb!.wires!.some((w) => w.a === 'R2.2' || w.b === 'R2.2')).toBe(false)
    await expect(run(doc, k, 'remove_wires', { wires: [['R1.1', 'R3.1']] })).rejects.toThrow(/no wire between/)
  })

  it('prices the BOM and flags stock problems', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', ref: 'U1', at: [0, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R1', at: [8, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R2', at: [-8, 0] })
    let asked: Record<string, number> = {}
    const svc = {
      ...services,
      offers: async (parts: Record<string, number>) => {
        asked = parts
        return [
          { lcsc: 'C6186', mpn: 'AMS1117-3.3', basic: false, stock: 8, min: 5, step: 5, unit: 0.12, order: 10, checked: '2026-11-10T00:00:00Z' },
          { lcsc: 'C25804', mpn: '0603WAF1002T5E', basic: true, stock: 100000, min: 100, step: 100, unit: 0.0005, order: 100, checked: '2026-11-10T00:00:00Z' },
        ]
      },
    }
    const def = command('check_bom')!
    const r = (await def.run!({ doc, kernel: localKernel(k, doc), services: svc }, parseArgs(def, { boards: 10 }) as never)) as any
    expect(asked).toEqual({ C6186: 10, C25804: 20 })
    expect(r.totals.extended_parts).toBe(1)
    expect(r.totals.extended_fees_usd).toBe(3)
    expect(r.totals.parts_usd).toBeCloseTo(1.2 + 0.05, 2)
    expect(r.lines.find((l: any) => l.lcsc === 'C25804').order).toBe(100)
    expect(r.problems.join('\n')).toMatch(/only 8 in stock, 10 needed/)
  })

  it('wires pins like a schematic does', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R1', at: [-5, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C25804', ref: 'R2', at: [5, 0] })
    doc = await run(doc, k, 'add_component', { lcsc: 'C6186', ref: 'U1', at: [0, 6] })

    doc = await run(doc, k, 'wire_pins', { pins: ['R1.2', 'R2.1'] })
    expect(doc.pcb!.nets).toEqual([{ name: 'N1', pins: ['R1.2', 'R2.1'] }])
    // A loose pin joins the net of the other one.
    doc = await run(doc, k, 'wire_pins', { pins: ['U1.GND', 'R1.1'] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'GND', pins: ['U1.GND'] }] })
    doc = await run(doc, k, 'add_track', { net: 'N1', layer: 'F.Cu', width: 0.25, points: [[-4, 0], [4, 0]] })
    // Two nets merge; the named one wins and the copper follows.
    doc = await run(doc, k, 'wire_pins', { pins: ['R2.1', 'U1.GND'] })
    const names = doc.pcb!.nets.map((n) => n.name)
    expect(names).toContain('GND')
    expect(names).not.toContain('N1')
    expect(doc.pcb!.tracks[0].net).toBe('GND')

    doc = await run(doc, k, 'rename_net', { from: 'GND', to: 'VSS' })
    expect(doc.pcb!.tracks[0].net).toBe('VSS')
    await expect(run(doc, k, 'rename_net', { from: 'NOPE', to: 'X' })).rejects.toThrow(/no net "NOPE"/)
  })

  it('takes the outline from a sketch and follows its parameters', async () => {
    const k = new Kernel()
    let doc = emptyDoc()
    doc = await run(doc, k, 'set_parameters', { parameters: [{ name: 'w', expr: 30 }] })
    doc = await run(doc, k, 'sketch', { name: 'outline', plane: 'XY' })
    doc = await run(doc, k, 'add_to_sketch', { sketch: 'outline', shapes: [{ kind: 'rect', prefix: 'o', w: 'w', h: 20 }, { kind: 'circle', prefix: 'cut', r: 3, center: [8, 0] }] })
    doc = await run(doc, k, 'set_board', { outline: { sketch: 'outline' } })
    let build = k.build(doc)
    expect(build.features.find((f) => f.name === 'board')!.bbox).toEqual([[-15, -10, 0], [15, 10, 1.6]])
    const st = k.boardState(doc)!
    expect(st.board.cutouts).toHaveLength(1)
    doc = await run(doc, k, 'set_parameters', { parameters: [{ name: 'w', expr: 50 }] })
    build = k.build(doc)
    expect(build.features.find((f) => f.name === 'board')!.bbox![1][0]).toBe(25)
  }, 60_000)
})
