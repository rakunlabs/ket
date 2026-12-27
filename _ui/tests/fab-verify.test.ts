import { readFileSync } from 'node:fs'
import { constants, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { zipStored } from '../src/engine/model-files'
import { fabFiles } from '../src/engine/pcb/fab'
import { type FabDesign, verifyFab } from '../src/engine/pcb/fab-check'
import { gerberImage, macroExpr, readExcellon, readGerber } from '../src/engine/pcb/gerber-read'
import { panelize } from '../src/engine/pcb/panel'
import { area } from '../src/engine/pcb/poly'
import { readProjectFile } from '../src/engine/project-file'
import type { Services } from '../src/engine/registry'
import './setup'

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc) }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

function design(doc: Doc, k: Kernel): FabDesign {
  k.build(doc)
  const st = k.boardState(doc)!
  return { pcb: doc.pcb!, board: st.board, zones: st.zones, drops: st.teardrops, unrouted: st.ratsnest.unrouted }
}
const filesOf = (d: FabDesign) => fabFiles(d.pcb, d.board, d.zones, d.drops)
const gerber = (...body: string[]) => ['%FSLAX46Y46*%', '%MOMM*%', ...body, 'M02*'].join('\n')
const inked = (text: string) => gerberImage(readGerber(text).objects).reduce((s, r) => s + area(r), 0)

/** A V pour inside a GND pour, a narrow-pitch part, a track with a via, artwork with counters. */
async function board(k: Kernel) {
  let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 30 } }, teardrops: true })
  for (const [ref, x] of [['J1', -4], ['J2', 4]] as const) doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow2', ref, at: [x, 0] })
  doc = await run(doc, k, 'add_component', { footprint_name: 'pinrow2', ref: 'J3', at: [-14, 0] })
  doc = await run(doc, k, 'add_component', { footprint_name: 'soic8', ref: 'U1', at: [0, 9], rotation: 30 })
  doc = await run(doc, k, 'connect', { nets: [{ name: 'V', pins: ['J1.1', 'J2.1'] }, { name: 'GND', pins: ['J1.2', 'J2.2', 'J3.1'] }, { name: 'S_1', pins: ['U1.1', 'U1.8'] }] })
  doc = await run(doc, k, 'add_zone', { net: 'V', layer: 'F.Cu', priority: 5, polygon: [[-8, -3], [8, -3], [8, 3], [-8, 3]] })
  doc = await run(doc, k, 'add_zone', { net: 'GND', layer: 'F.Cu' })
  doc = await run(doc, k, 'add_mounting_hole', { holes: [{ at: [-17, 12], d: 3 }] })
  doc = await run(doc, k, 'add_via', { net: 'S_1', at: [12, 9] })
  doc = await run(doc, k, 'add_track', { net: 'S_1', layer: 'B.Cu', width: 0.25, points: [[12, 9], [15, 9], [15, 5]] })
  return run(doc, k, 'add_board_artwork', { name: 'rev', text: 'B80', at: [0, -11], width: 10 })
}

describe('reading fabrication files', () => {
  it('computes macro expressions without running code', () => {
    expect(macroExpr('$1x2-($2+1)/4', { 1: 3, 2: 7 })).toBe(4)
    expect(macroExpr('-.5+1', {})).toBe(0.5)
    expect(() => macroExpr('alert(1)', {})).toThrow(/aperture macro/)
  })

  it('reads apertures, macros, arcs, regions, polarity and repeats', () => {
    expect(inked(gerber('%ADD10R,2X1*%', 'D10*', 'X0Y0D03*'))).toBeCloseTo(2, 5)
    expect(inked(gerber('%ADD10O,3X1*%', 'D10*', 'X0Y0D03*'))).toBeCloseTo(2 + Math.PI / 4, 1)
    expect(inked(gerber('%AMRR*21,1,$1,$2,0,0,$3*%', '%ADD10RR,4X1X45*%', 'D10*', 'X0Y0D03*'))).toBeCloseTo(4, 4)
    // A square hole cleared in a square, repeated 3 × 2.
    const sq = (r: number) => ['G36*', `X-${r}Y-${r}D02*`, `X${r}Y-${r}D01*`, `X${r}Y${r}D01*`, `X-${r}Y${r}D01*`, `X-${r}Y-${r}D01*`, 'G37*']
    expect(inked(gerber('G01*', '%SRX3Y2I10J10*%', ...sq(2000000), '%LPC*%', ...sq(1000000), '%SR*%'))).toBeCloseTo(6 * 12, 4)
    // A full circle region.
    expect(inked(gerber('G75*', 'G36*', 'X5000000Y0D02*', 'G03*', 'X5000000Y0I-5000000J0D01*', 'G37*'))).toBeCloseTo(25 * Math.PI, 0)
    // Inches, trailing coordinates left as they are.
    expect(inked(['%FSLAX24Y24*%', '%MOIN*%', '%ADD10R,0.1X0.1*%', 'D10*', 'X10000Y0D03*', 'M02*'].join('\n'))).toBeCloseTo(6.4516, 3)
    expect(readGerber(gerber('%ADD10C,1*%', 'D10*', 'X0Y0D03*').replace('M02*', '')).warnings[0]).toMatch(/cut off/)
  })

  it('reads Excellon formats, slots and plating', () => {
    const r = readExcellon('M48\nINCH,TZ\nT1C0.0400\n%\nT1\nX10000Y5000\nX0Y0G85X10000Y0\nT0\nM30\n', 'x-NPTH.drl')
    expect(r.hits).toHaveLength(2)
    expect(r.hits[0].from.x).toBeCloseTo(25.4)
    expect(r.hits[0].d).toBeCloseTo(1.016)
    expect(r.hits[0].plated).toBe(false)
    expect(r.hits[1].to.x).toBeCloseTo(25.4)
  })
})

describe('verify fabrication files', () => {
  it('passes what Ket writes, also with pours in pours, and names nets', async () => {
    const k = new Kernel()
    const d = design(await board(k), k)
    const files = filesOf(d)
    expect(d.zones.map((z) => [z.net, z.regions.length > 0])).toEqual([['V', true], ['GND', true]])
    const r = verifyFab(files, d)
    expect(r.issues).toEqual([])
    expect(r.checked.nets).toBe(3)
    const pads = readGerber(files['board-F_Cu.gtl']).objects.filter((o) => o.pin === 'U1.1')
    expect(pads[0].net).toBe('S_1')
  }, 60_000)

  it('keeps the mask margin on long narrow pads', async () => {
    const k = new Kernel()
    const d = design(await board(k), k)
    const pad = d.board.pads.find((p) => p.ref === 'U1')!
    d.board.pads = [{ ...pad, outline: [{ x: 0, y: 0 }, { x: 1.5, y: 0 }, { x: 1.5, y: 0.3 }, { x: 0, y: 0.3 }] }]
    const ys = readGerber(filesOf(d)['board-F_Mask.gts']).objects.flatMap((o) => o.rings.flat()).map((p) => p.y)
    expect(Math.min(...ys)).toBeCloseTo(-0.05, 2)
    expect(Math.max(...ys)).toBeCloseTo(0.35, 2)
  }, 60_000)

  it('finds missing copper, shorts, opens, moved holes and lost layers', async () => {
    const k = new Kernel()
    const d = design(await board(k), k)
    const files = filesOf(d)
    const rules = (f: Record<string, string>) => verifyFab(f, d).issues.map((i) => i.rule)
    // A filled region over the gap between the two pours joins V and GND.
    const bridge = files['board-F_Cu.gtl'].replace('M02*', 'G36*\nX6000000Y2000000D02*\nX7000000Y2000000D01*\nX7000000Y5000000D01*\nX6000000Y5000000D01*\nX6000000Y2000000D01*\nG37*\nM02*')
    expect(rules({ ...files, 'board-F_Cu.gtl': bridge })).toEqual(expect.arrayContaining(['extra', 'short']))
    const cut = files['board-B_Cu.gbl'].replace(/X15000000Y9000000D01\*\n/, '')
    expect(rules({ ...files, 'board-B_Cu.gbl': cut })).toContain('missing')
    expect(rules({ ...files, 'board-PTH.drl': files['board-PTH.drl'].replace('X12.0000Y9.0000', 'X12.1000Y9.0000') }).filter((r) => r === 'drill')).toHaveLength(2)
    const { 'board-F_Mask.gts': _, ...rest } = files
    expect(verifyFab(rest, d).issues[0]).toMatchObject({ rule: 'missing_layer', layer: 'F.Mask' })
  }, 60_000)

  it('passes panels and a real board', async () => {
    const k = new Kernel()
    const d = design(await board(k), k)
    for (const method of ['vscore', 'mousebite'] as const) {
      const p = panelize(d.pcb, d.board, d.zones, d.drops, { nx: 2, ny: 2, method })
      const pd: FabDesign = { pcb: p.pcb, board: p.board, zones: p.zones, drops: p.teardrops, unrouted: p.pcb.nets.map((n) => n.name) }
      expect(verifyFab(filesOf(pd), pd).issues).toEqual([])
    }
    const { doc } = readProjectFile(readFileSync(new URL('./fixtures/boards/hexapod.ket', import.meta.url), 'utf8'))
    const h = design(doc, k)
    const r = verifyFab(filesOf(h), h)
    expect(r.issues).toEqual([])
  }, 120_000)
})

describe('fabrication file commands', () => {
  const query = async (doc: Doc, k: Kernel, cmd: string, args: unknown, extra: Partial<Ctx> = {}): Promise<any> => {
    const def = command(cmd)!
    return def.run!({ doc, kernel: localKernel(k, doc), ...extra }, parseArgs(def, args) as never)
  }
  const assets = (packages: Record<string, Record<string, string>>): Partial<Ctx> => ({
    services: { getAsset: async (url: string) => zipStored(packages[url]).arrayBuffer() } as unknown as Services,
  })
  const pixels = (b64: string) => {
    const b = Buffer.from(b64, 'base64')
    const w = b.readUInt32BE(16)
    const idat = b.subarray(b.indexOf('IDAT') + 4)
    const raw = inflateSync(idat, { finishFlush: constants.Z_SYNC_FLUSH })
    return { w, h: b.readUInt32BE(20), at: (x: number, y: number) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 4 + x * 4)] }
  }

  it('verify_fab and export_fab check the written files', async () => {
    const k = new Kernel()
    const doc = await board(k)
    expect(await query(doc, k, 'verify_fab', {})).toMatchObject({ ok: true })
    expect((await query(doc, k, 'export_fab', { force: true })).verified.ok).toBe(true)
    await expect(query(doc, k, 'verify_fab', { url: 'case.zip' })).rejects.toThrow(/upload_asset/)
  }, 60_000)

  it('render_fab draws the finished board and raw layers', async () => {
    const k = new Kernel()
    const doc = await board(k)
    const top = pixels((await query(doc, k, 'render_fab', { size: 400 })).images[0].data)
    expect([top.w, top.h]).toEqual([400, 304])
    const flat = pixels((await query(doc, k, 'render_fab', { layers: ['F.Cu'], area: [-7, -2, -5, 2], size: 256 })).images[0].data)
    // The V pour fills this window.
    expect(flat.at(64, 128)).toEqual([200, 88, 74])
    await expect(query(doc, k, 'render_fab', { layers: ['In1.Cu'] })).rejects.toThrow(/no In1.Cu in the files; they have/)
  }, 60_000)

  it('compare_fab finds what moved, also with another origin', async () => {
    const k = new Kernel()
    const doc = await board(k)
    const old = filesOf(design(doc, k))
    const url = 'ket:asset/1/old.zip'
    expect((await query(doc, k, 'compare_fab', { old_url: url }, assets({ [url]: old }))).same).toBe(true)
    let next = await run(doc, k, 'move_component', { moves: [{ ref: 'U1', at: [0.5, 9] }] })
    next = await run(next, k, 'add_mounting_hole', { holes: [{ at: [17, 12], d: 3 }] })
    const k2 = new Kernel()
    const r = await query(next, k2, 'compare_fab', { old_url: url }, assets({ [url]: old }))
    expect(r.parts).toEqual([expect.stringMatching(/^U1 moved 0.5 mm/)])
    expect(r.holes).toEqual([expect.stringMatching(/^added: 3 mm unplated at \[17, 12\]/)])
    expect(r.layers.map((l: { layer: string }) => l.layer)).toContain('F.Mask')
    expect(r.images.length).toBeGreaterThan(0)
    // The same board exported 100 mm to the right.
    const d = design(doc, k)
    const p = panelize(d.pcb, d.board, d.zones, d.drops, { nx: 1, ny: 1, method: 'vscore', rails: 0, railsOn: 'none' })
    const moved = fabFiles(p.pcb, p.board, p.zones, p.teardrops)
    const s = await query(doc, k, 'compare_fab', { old_url: url }, assets({ [url]: moved }))
    expect(s.offset).toEqual([-20, -15])
    expect(s.holes).toBeUndefined()
    expect(s.layers).toEqual([])
  }, 60_000)

  it('export_bitmap writes 1-bit PNGs at the size of the board', async () => {
    const k = new Kernel()
    const doc = await board(k)
    const saved: Blob[] = []
    const r = await query(doc, k, 'export_bitmap', { layers: ['F.Cu'], dpi: 600, margin: 0, mirror: ['F.Cu'] }, { download: async (n, b) => (saved.push(b), n) })
    expect(r.file).toBe('F_Cu-mirrored-600dpi.png')
    const b = Buffer.from(await saved[0].arrayBuffer())
    // The outline line is 0.1 mm wide, half of it outside the board.
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([Math.round((40.1 / 25.4) * 600), Math.round((30.1 / 25.4) * 600)])
    expect(b[24]).toBe(1)
    expect(b.readUInt32BE(b.indexOf('pHYs') + 4)).toBe(23622)
  }, 60_000)

  it('pcbway limits: its own ring and spacing, and a warning in the handoff', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { rules: 'pcbway' })
    doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-8, 0] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }] })
    doc = structuredClone(doc)
    doc.pcb!.vias.push({ net: 'A', at: [0, 0], diameter: 0.56, drill: 0.3 })
    const ring = (r: any) => r.violations.some((v: any) => /annular/.test(v.message))
    expect(ring(await query(doc, k, 'run_drc', {}))).toBe(true)
    doc.pcb!.rules = 'jlcpcb'
    const k2 = new Kernel()
    expect(ring(await query(doc, k2, 'run_drc', {}))).toBe(false)
    const quote = await query(doc, k2, 'manufacturing_quote', { manufacturer: 'pcbway' })
    expect(quote.warnings.join()).toMatch(/break PCBWay's standard limits/)
  }, 60_000)
})
