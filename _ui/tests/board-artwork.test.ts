import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc, type Op } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { bitmapRegions, boardStyle, resolveArtwork, textRegions } from '../src/engine/pcb/artwork'
import { fabFiles } from '../src/engine/pcb/fab'
import { area } from '../src/engine/pcb/poly'
import { readProjectFile, writeProjectFile } from '../src/engine/project-file'
import { boardCopper, disposeCopper } from '../src/lib/board3d'

import './setup'

async function prepared(doc: Doc, cmd: string, args: unknown): Promise<Op> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(new Kernel(), doc) }, a as never)
  return { cmd, args: a }
}

async function run(doc: Doc, cmd: string, args: unknown): Promise<Doc> {
  return applyOp(doc, await prepared(doc, cmd, args)).doc
}

function board(doc: Doc, drc = false) {
  const kernel = new Kernel()
  kernel.build(doc)
  return kernel.boardState(doc, { drc })!
}

type Pt = { x: number; y: number }

function inside(p: Pt, ring: Pt[]): boolean {
  let r = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]
    const b = ring[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r
  }
  return r
}

/**
 * Whether (x, y) is ink in a Gerber layer, read as the spec defines it: every
 * contour of a G36 region is filled (a second contour is not a hole), and
 * objects are applied in order, dark (%LPD) adding and clear (%LPC) removing.
 * Lines (D01 with an aperture) are ignored: only regions are drawn here.
 */
function inkAt(gerber: string, x: number, y: number): boolean {
  let dark = true
  let ink = false
  let contours: Pt[][] | undefined
  for (const line of gerber.split('\n')) {
    if (line === '%LPD*%') dark = true
    else if (line === '%LPC*%') dark = false
    else if (line === 'G36*') contours = []
    else if (line === 'G37*') {
      if (contours!.some((c) => inside({ x, y }, c))) ink = dark
      contours = undefined
    } else if (contours) {
      const m = line.match(/^X(-?\d+)Y(-?\d+)D0([12])\*$/)
      if (!m) continue
      const p = { x: +m[1] / 1e6, y: +m[2] / 1e6 }
      if (m[3] === '2') contours.push([p])
      else contours.at(-1)!.push(p)
    }
  }
  return ink
}

/** A point well inside a ring (and outside its holes): the centre of the widest horizontal span at a few heights. */
function interior(ring: Pt[], holes: Pt[][] = []): Pt {
  const ys = ring.map((p) => p.y)
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  let best = { x: 0, y: 0, w: -1 }
  for (let k = 1; k < 20; k++) {
    const y = y0 + ((y1 - y0) * k) / 20 + 1e-7
    const xs: number[] = []
    for (const r of [ring, ...holes])
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[i]
        const b = r[j]
        if (a.y > y !== b.y > y) xs.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)
      }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > best.w) best = { x: (xs[i] + xs[i + 1]) / 2, y, w: xs[i + 1] - xs[i] }
  }
  return best
}

const ring = ['###', '#.#', '###']

describe('PCB colors and printed artwork', () => {
  it('keeps old boards green with white ink and supports all mask choices', async () => {
    let doc = await run(emptyDoc(), 'set_board', {})
    expect(boardStyle(doc.pcb!)).toMatchObject({ mask: 'green', silk: 'white' })
    for (const mask of ['green', 'black', 'white', 'blue', 'red', 'purple', 'yellow']) {
      doc = await run(doc, 'set_board_style', { mask, silk: 'black' })
      expect(doc.pcb!.style).toEqual({ mask, silk: 'black' })
    }
    doc = await run(doc, 'set_board_style', { mask: 'blue' })
    expect(doc.pcb!.style).toEqual({ mask: 'blue', silk: 'black' })
    const kernel = new Kernel()
    const build = kernel.build(doc)
    expect(kernel.meshes(build).find((mesh) => mesh.name === 'board')?.color).toBe('#1b467e')
    await expect(run(doc, 'set_board_style', { mask: 'orange' })).rejects.toThrow()
    await expect(run(emptyDoc(), 'set_board_style', { mask: 'blue' })).rejects.toThrow(/no board/)
  })

  it('converts logos to normalized polygons without filling their holes', () => {
    const regions = bitmapRegions(ring)
    expect(regions).toHaveLength(1)
    expect(regions[0]).toHaveLength(2)
    expect(regions.flat(1).reduce((sum, poly) => sum + area(poly), 0)).toBeCloseTo(8 / 9)
    expect(() => bitmapRegions(['..'])).toThrow(/no printable pixels/)
    expect(() => bitmapRegions(['##', '#'])).toThrow(/rectangular/)
    expect(() => bitmapRegions(['XX'])).toThrow(/using #/)
    expect(() => bitmapRegions(['#'.repeat(257)])).toThrow(/256/)
  })

  it('prepares font outlines and replays editable project files without font or image I/O', async () => {
    const text = await textRegions('O')
    expect(text.some((region) => region.length > 1)).toBe(true)
    const ops: Op[] = [{ cmd: 'set_board', args: {} }]
    let doc = applyOp(emptyDoc(), ops[0]).doc
    ops.push(await prepared(doc, 'add_board_artwork', { name: 'label', text: 'Ket v1.0', at: [0, 5], width: 12 }))
    doc = applyOp(doc, ops[1]).doc
    ops.push(await prepared(doc, 'add_board_artwork', { name: 'logo', bitmap: ring, at: [0, -5], width: 4, side: 'bottom' }))
    doc = applyOp(doc, ops[2]).doc
    expect(readProjectFile(writeProjectFile(ops)).doc).toEqual(doc)
    const result = await command('get_board')!.run!({ doc, kernel: localKernel(new Kernel(), doc) }, {}) as any
    expect(result.style.mask).toBe('green')
    expect(result.artwork.map((a: { name: string }) => a.name)).toEqual(['label', 'logo'])
    expect(board(doc).board.artwork).toHaveLength(2)
    await expect(run(doc, 'add_board_artwork', { name: 'bad', text: 'A', bitmap: ['#'], at: [0, 0], width: 1 })).rejects.toThrow(/not both/)
  })

  it('preserves parametric placement, mirrors bottom artwork once and supports editing/removal', async () => {
    let doc = await run(emptyDoc(), 'set_board', {})
    doc = await run(doc, 'set_parameters', { parameters: [{ name: 'logo_w', expr: 6 }] })
    doc = await run(doc, 'add_board_artwork', { name: 'logo', bitmap: ['##', '#.'], at: [3, 4], width: 'logo_w' })
    const art = doc.pcb!.artwork![0]
    const top = resolveArtwork(art, new Map([['logo_w', 6]]))
    const bottom = resolveArtwork({ ...art, side: 'bottom' }, new Map([['logo_w', 6]]))
    top.regions[0][0].forEach((p, i) => {
      expect(bottom.regions[0][0][i].x).toBeCloseTo(6 - p.x)
      expect(bottom.regions[0][0][i].y).toBe(p.y)
    })
    const turned = resolveArtwork({ ...art, rotation: 90 }, new Map([['logo_w', 6]]))
    top.regions[0][0].forEach((p, i) => {
      expect(turned.regions[0][0][i].x).toBeCloseTo(3 - (p.y - 4))
      expect(turned.regions[0][0][i].y).toBeCloseTo(4 + (p.x - 3))
    })
    const original = JSON.stringify(doc)
    const moved = await run(doc, 'update_board_artwork', { name: 'logo', at: [-4, 3], side: 'bottom' })
    expect(JSON.stringify(doc)).toBe(original)
    expect(moved.pcb!.artwork![0].width).toBe('logo_w')
    expect(moved.pcb!.artwork![0].regions).toEqual(art.regions)
    await expect(run(doc, 'add_board_artwork', { name: 'logo', bitmap: ring, at: [0, 0], width: 2 })).rejects.toThrow(/already exists/)
    doc = await run(doc, 'add_board_artwork', { name: 'logo', text: 'NEW', at: [0, 0], width: 8, replace: true })
    expect(doc.pcb!.artwork![0].text).toBe('NEW')
    doc = await run(doc, 'remove_board_artwork', { names: ['logo'] })
    expect(doc.pcb!.artwork).toEqual([])
    await expect(run(doc, 'remove_board_artwork', { names: ['missing'] })).rejects.toThrow(/no board artwork/)
  })

  it('writes artwork only into its chosen Gerber legend layer, preserving holes and copper', async () => {
    let doc = await run(emptyDoc(), 'set_board', {})
    const before = fabFiles(doc.pcb!, board(doc).board)
    doc = await run(doc, 'add_board_artwork', { name: 'top_logo', bitmap: ring, at: [0, 0], width: 3 })
    let files = fabFiles(doc.pcb!, board(doc).board)
    const silk = files['board-F_Silkscreen.gto']
    // The ring's outline dark, its hole cleared: two regions of one contour each, the hole in clear polarity.
    expect(silk.match(/G36\*/g)).toHaveLength(2)
    expect(silk.match(/D02\*/g)).toHaveLength(2)
    expect(silk).toMatch(/%LPD\*%\nG36\*[^]*G37\*\n%LPC\*%\nG36\*[^]*G37\*\n%LPD\*%/)
    // Drawn as a viewer draws it: the centre of the ring is empty, the ring itself is ink.
    expect(inkAt(silk, 0, 0)).toBe(false)
    expect(inkAt(silk, 1.25, 0)).toBe(true)
    expect(files['board-B_Silkscreen.gbo']).toBe(before['board-B_Silkscreen.gbo'])
    expect(files['board-F_Cu.gtl']).toBe(before['board-F_Cu.gtl'])
    expect(files['board-F_Mask.gts']).toBe(before['board-F_Mask.gts'])
    doc = await run(doc, 'update_board_artwork', { name: 'top_logo', side: 'bottom' })
    files = fabFiles(doc.pcb!, board(doc).board)
    expect(files['board-F_Silkscreen.gto']).toBe(before['board-F_Silkscreen.gto'])
    expect(files['board-B_Silkscreen.gbo']).toContain('G36*')
  })

  it('keeps the counters of lettering open in Gerber and KiCad (0, 8, A, B, e, g)', async () => {
    let doc = await run(emptyDoc(), 'set_board', { outline: { rect: { w: 80, h: 30 } } })
    doc = await run(doc, 'add_board_artwork', { name: 'label', text: '08ABeg', at: [0, 0], width: 60 })
    const art = board(doc).board.artwork![0]
    const silk = fabFiles(doc.pcb!, board(doc).board)['board-F_Silkscreen.gto']
    const counters = art.regions.flatMap((r) => r.slice(1))
    // 0 one, 8 two, A one, B two, e one, g two (IBM Plex Mono).
    expect(counters.length).toBeGreaterThanOrEqual(9)
    for (const h of counters) {
      // The empty part of the counter: the 0 of this font has a dot inside it, which is a letter of its own.
      const islands = art.regions.filter((r) => inside(r[0][0], h)).map((r) => r[0])
      const c = interior(h, islands)
      expect(inkAt(silk, c.x, c.y)).toBe(false)
    }
    // Every letter is still ink beside its counter.
    for (const r of art.regions) {
      const p = interior(r[0], r.slice(1))
      expect(inkAt(silk, p.x, p.y)).toBe(true)
    }
    // KiCad: one filled polygon per letter, its counters cut in by a bridge (no separate filled hole outlines).
    const kicad = (await command('export_kicad')!.run!({ doc, kernel: localKernel(new Kernel(), doc), download: async () => '' }, {} as never)) as { notes: string[]; counts: { artwork_polygons: number } }
    expect(kicad.counts.artwork_polygons).toBe(art.regions.length)
    expect(kicad.notes.join('\n')).not.toMatch(/drawn as separate outlines/)
  })

  it('checks artwork against exposed pads, board edges and drilled holes', async () => {
    let doc = await run(emptyDoc(), 'set_board', {})
    doc = await run(doc, 'add_component', { footprint_name: '0603', ref: 'R1', at: [0, 0] })
    doc = await run(doc, 'add_mounting_hole', { holes: [{ at: [6, 0], d: 2 }] })
    doc = await run(doc, 'add_board_artwork', { name: 'pad_logo', bitmap: ['#'], at: [0, 0], width: 3 })
    doc = await run(doc, 'add_board_artwork', { name: 'edge_logo', bitmap: ['#'], at: [24, 0], width: 3 })
    doc = await run(doc, 'add_board_artwork', { name: 'hole_logo', bitmap: ['#'], at: [6, 0], width: 1 })
    const rules = board(doc, true).drc!
    expect(rules.some((v) => v.rule === 'silk_to_pad' && v.objects?.includes('pad_logo'))).toBe(true)
    expect(rules.some((v) => v.rule === 'silk_to_edge' && v.objects?.includes('edge_logo'))).toBe(true)
    expect(rules.some((v) => v.rule === 'silk_to_hole' && v.objects?.includes('hole_logo'))).toBe(true)
    // run_drc rules: only the artwork checks, as the board appearance panel asks.
    const k = new Kernel()
    k.build(doc)
    const def = command('run_drc')!
    const silk = (await def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, { rules: ['silk_'] }) as never)) as { violations: { rule: string }[]; unrouted?: string[] }
    expect(silk.violations.length).toBeGreaterThanOrEqual(3)
    expect(silk.violations.every((v) => v.rule.startsWith('silk_'))).toBe(true)
    expect(silk.unrouted).toBeUndefined()
    doc = await run(doc, 'update_board_artwork', { name: 'pad_logo', side: 'bottom' })
    expect(board(doc, true).drc!.some((v) => v.rule === 'silk_to_pad' && v.objects?.includes('pad_logo'))).toBe(false)
  })

  it('shows artwork on both 3D faces without leaking colors between projects', async () => {
    let doc = await run(emptyDoc(), 'set_board', {})
    doc = await run(doc, 'add_board_artwork', { name: 'top', bitmap: ring, at: [0, 0], width: 3 })
    doc = await run(doc, 'add_board_artwork', { name: 'bottom', bitmap: ring, at: [0, 0], width: 3, side: 'bottom' })
    const first = boardCopper(doc.pcb!, board(doc))
    const whiteInk = first.children.map((o) => (o as THREE.Mesh).material as THREE.MeshBasicMaterial)
    doc = await run(doc, 'set_board_style', { mask: 'white', silk: 'black' })
    const second = boardCopper(doc.pcb!, board(doc))
    expect(whiteInk.every((m) => m.color.getHexString() === 'f2f2ea')).toBe(true)
    expect(second.children.every((o) => ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHexString() === '20211e')).toBe(true)
    const boxes = second.children.map((o) => new THREE.Box3().setFromObject(o))
    expect(boxes.some((b) => b.min.z > 1.6)).toBe(true)
    expect(boxes.some((b) => b.max.z < 0)).toBe(true)
    disposeCopper(first); disposeCopper(second)
  })
})
