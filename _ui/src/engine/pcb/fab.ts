// Fabrication outputs: Gerber X2 (RS-274X) per layer, Excellon drill,
// JLCPCB-style BOM and CPL. Regions are emitted as G36/G37 polygons, tracks
// as stroked lines with round apertures.

import { type Pcb, copperLayersOf, viaLayers } from '../doc'
import type { ResolvedBoard } from './board'
import type { Poly } from './geometry'
import type { Teardrop } from './teardrops'
import type { ZoneFill } from './zones'
import { bboxOf, polyArea, rot } from './geometry'
import { boardDrills } from './drills'
import { offset, polygons, unionRegions } from './poly'
import { artworkRings } from './artwork'

const fmt = (mm: number) => Math.round(mm * 1e6).toString() // 4.6 format, mm

class Gerber {
  private apertures = new Map<string, number>()
  private body: string[] = []
  private next = 10
  private attrs = ''

  constructor(
    private func: string,
    private filePolarity: 'Positive' | 'Negative' = 'Positive',
  ) {}

  private ap(def: string): number {
    let d = this.apertures.get(def)
    if (d === undefined) {
      d = this.next++
      this.apertures.set(def, d)
    }
    return d
  }

  /** Dark (add) or clear (subtract) polarity for following objects. */
  polarity(dark: boolean) {
    this.body.push(dark ? '%LPD*%' : '%LPC*%')
  }

  /**
   * One filled contour. A Gerber region with several contours draws every
   * one of them dark (D02 starts a new contour, not a hole), so holes are
   * made with clear polarity: polarity(false), region(hole), polarity(true).
   */
  region(poly: Poly) {
    if (poly.length < 3) return
    this.body.push('G36*')
    this.body.push(`X${fmt(poly[0].x)}Y${fmt(poly[0].y)}D02*`)
    for (const p of poly.slice(1)) this.body.push(`X${fmt(p.x)}Y${fmt(p.y)}D01*`)
    this.body.push(`X${fmt(poly[0].x)}Y${fmt(poly[0].y)}D01*`)
    this.body.push('G37*')
  }

  line(points: [number, number][], width: number) {
    if (points.length < 2) return
    this.body.push(`D${this.ap(`C,${width.toFixed(4)}`)}*`)
    this.body.push(`X${fmt(points[0][0])}Y${fmt(points[0][1])}D02*`)
    for (const p of points.slice(1)) this.body.push(`X${fmt(p[0])}Y${fmt(p[1])}D01*`)
  }

  flash(x: number, y: number, d: number) {
    this.body.push(`D${this.ap(`C,${d.toFixed(4)}`)}*`)
    this.body.push(`X${fmt(x)}Y${fmt(y)}D03*`)
  }

  /** One region with holes. */
  fill(rings: Poly[]) {
    this.polarity(true)
    this.region(rings[0])
    if (rings.length < 2) return
    this.polarity(false)
    for (const h of rings.slice(1)) this.region(h)
    this.polarity(true)
  }

  /** Net and component pin of the following objects (X2 object attributes). */
  attr(net?: string, pin?: [string, string]) {
    const lines = [...(net ? [`%TO.N,${escapeX2(net)}*%`] : []), ...(pin ? [`%TO.C,${escapeX2(pin[0])}*%`, `%TO.P,${pin.map(escapeX2).join(',')}*%`] : [])]
    const key = lines.join()
    if (key === this.attrs) return
    if (this.attrs) this.body.push('%TD*%')
    this.body.push(...lines)
    this.attrs = key
  }

  toString(): string {
    const head = [
      `%TF.GenerationSoftware,ket,ket,1*%`,
      `%TF.FileFunction,${this.func}*%`,
      `%TF.FilePolarity,${this.filePolarity}*%`,
      '%FSLAX46Y46*%',
      '%MOMM*%',
      '%LPD*%',
      'G01*',
      'G75*',
    ]
    for (const [def, d] of this.apertures) head.push(`%ADD${d}${def}*%`)
    return [...head, ...this.body, 'M02*', ''].join('\n')
  }
}

/** Solder mask opening around a pad, mm on every side. */
const MASK_MARGIN = 0.05

/** Characters with a meaning in Gerber attributes, written as \\uXXXX. */
const escapeX2 = (s: string) => s.replace(/[*%,\\]|[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/**
 * Regions with holes, largest first. A hole is cleared, which also clears
 * copper drawn there before: what lies inside a hole (a pour in another
 * pour, an island) has to come after it.
 */
const nested = (regions: Poly[][]) => regions.map((r) => ({ r, size: Math.abs(polyArea(r[0])) })).sort((a, c) => c.size - a.size).map((x) => x.r)

/** Pads larger than this (mm²) get a windowpane stencil opening. */
const PASTE_SPLIT_AREA = 4
/** Share of a large pad's area that gets paste (IPC-7525: 50-80 %). */
const PASTE_LARGE_COVER = 0.6
/** Largest window side of a windowpane opening, mm. */
const PASTE_CELL = 1.6

/**
 * Stencil openings of one SMD pad: the pad itself, or for an exposed/thermal
 * pad a grid of windows covering about 60 % of it, so the part does not float
 * on a thick paste layer and voids can escape.
 */
export function pasteApertures(outline: Poly): Poly[] {
  const area = Math.abs(polyArea(outline))
  const bb = bboxOf(outline)
  const w = bb.maxX - bb.minX
  const h = bb.maxY - bb.minY
  // Windowpane only for rectangular pads; round or odd shapes keep 1:1.
  if (area < PASTE_SPLIT_AREA || area < 0.9 * w * h) return [outline]
  const nx = Math.max(2, Math.ceil(w / PASTE_CELL))
  const ny = Math.max(2, Math.ceil(h / PASTE_CELL))
  const k = Math.sqrt(PASTE_LARGE_COVER)
  const cw = (w / nx) * k
  const ch = (h / ny) * k
  const out: Poly[] = []
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const cx = bb.minX + (w / nx) * (i + 0.5)
      const cy = bb.minY + (h / ny) * (j + 0.5)
      out.push([
        { x: cx - cw / 2, y: cy - ch / 2 },
        { x: cx + cw / 2, y: cy - ch / 2 },
        { x: cx + cw / 2, y: cy + ch / 2 },
        { x: cx - cw / 2, y: cy + ch / 2 },
      ])
    }
  }
  return out
}

export interface FabFiles {
  [name: string]: string
}

export function fabFiles(pcb: Pcb, b: ResolvedBoard, zones: ZoneFill[] = [], drops: Teardrop[] = []): FabFiles {
  const files: FabFiles = {}
  const copper = copperLayersOf(b.layers)
  const fn: Record<string, [string, string]> = {
    'F.Cu': ['board-F_Cu.gtl', 'Copper,L1,Top'],
    'In1.Cu': ['board-In1_Cu.g2', 'Copper,L2,Inr'],
    'In2.Cu': ['board-In2_Cu.g3', 'Copper,L3,Inr'],
    'In3.Cu': ['board-In3_Cu.g4', 'Copper,L4,Inr'],
    'In4.Cu': ['board-In4_Cu.g5', 'Copper,L5,Inr'],
    'B.Cu': ['board-B_Cu.gbl', `Copper,L${copper.length},Bot`],
  }

  for (const layer of copper) {
    const g = new Gerber(fn[layer][1])
    const outer = layer === 'F.Cu' || layer === 'B.Cu'
    // Pours first, then the rest dark on top.
    const pours = new Map<string, Poly[]>()
    for (const z of zones) if (z.layer === layer) pours.set(z.net, [...(pours.get(z.net) ?? []), ...z.regions.flat()])
    // Overlapping pours of a net are one shape, or the holes of one would clear the other.
    const regions = [...pours].flatMap(([net, rings]) => polygons(unionRegions(rings)).map((r) => ({ net, r })))
    const netOf = new Map(regions.map((x) => [x.r, x.net]))
    for (const r of nested(regions.map((x) => x.r))) {
      g.attr(netOf.get(r))
      g.fill(r)
    }
    g.polarity(true)
    for (const p of b.pads) {
      if (!p.layers.includes(layer)) continue
      g.attr(p.net, outer ? [p.ref, p.pin] : undefined)
      g.region(p.outline)
    }
    for (const t of pcb.tracks) {
      if (t.layer !== layer) continue
      g.attr(t.net)
      g.line(t.points, t.width)
    }
    for (const d of drops) {
      if (d.layer !== layer) continue
      g.attr(d.net)
      g.region(d.outline)
    }
    for (const v of pcb.vias) {
      if (!viaLayers(v, b.layers).includes(layer)) continue
      g.attr(v.net)
      g.flash(v.at[0], v.at[1], v.diameter)
    }
    files[fn[layer][0]] = g.toString()
  }

  for (const [side, file, func] of [
    ['F.Cu', 'board-F_Mask.gts', 'Soldermask,Top'],
    ['B.Cu', 'board-B_Mask.gbs', 'Soldermask,Bot'],
  ] as const) {
    const g = new Gerber(func, 'Negative')
    for (const p of b.pads) if (p.layers.includes(side)) for (const r of offset([p.outline], MASK_MARGIN)) if (polyArea(r) > 0) g.region(r)
    files[file] = g.toString()
  }

  // Solder paste (stencil): SMD pads only; through-hole pads get no paste.
  for (const [side, file, func] of [
    ['F.Cu', 'board-F_Paste.gtp', 'Paste,Top'],
    ['B.Cu', 'board-B_Paste.gbp', 'Paste,Bot'],
  ] as const) {
    const g = new Gerber(func)
    for (const p of b.pads) {
      if (p.drill || !p.layers.includes(side)) continue
      for (const a of pasteApertures(p.outline)) g.region(a)
    }
    files[file] = g.toString()
  }

  for (const [side, file, func] of [
    ['top', 'board-F_Silkscreen.gto', 'Legend,Top'],
    ['bottom', 'board-B_Silkscreen.gbo', 'Legend,Bot'],
  ] as const) {
    const g = new Gerber(func)
    // Artwork first: a letter's counter (the hole of an O, A, 8) is cleared with clear polarity, the way the
    // pours do it. Several contours inside one G36 region are drawn filled by many viewers and fabs. Footprint
    // silk is drawn afterwards so a counter never clears it.
    for (const r of nested(polygons(artworkRings(b, side)))) g.fill(r)
    g.polarity(true)
    for (const c of b.components) {
      if (c.side !== side) continue
      for (const [x1, y1, x2, y2, w] of c.footprint.silk) {
        const m = (x: number, y: number): [number, number] => {
          const q = rot({ x: c.side === 'bottom' ? -x : x, y }, c.rotation)
          return [c.at.x + q.x, c.at.y + q.y]
        }
        g.line([m(x1, y1), m(x2, y2)], Math.max(w, 0.12))
      }
    }
    files[file] = g.toString()
  }

  const edge = new Gerber('Profile,NP')
  // A panel also mills each board's outline (mouse bites) and marks its V-scores.
  const panel = b as ResolvedBoard & { panelRouted?: Poly[]; panelVscore?: [{ x: number; y: number }, { x: number; y: number }][] }
  for (const poly of [b.outline, ...b.cutouts, ...(panel.panelRouted ?? [])]) edge.line([...poly, poly[0]].map((p) => [p.x, p.y]), 0.1)
  files['board-Edge_Cuts.gm1'] = edge.toString()
  if (panel.panelVscore?.length) {
    const v = new Gerber('Vcut,NP')
    for (const [a, c] of panel.panelVscore) v.line([[a.x, a.y], [c.x, c.y]], 0.1)
    files['board-V_Cut.gm2'] = v.toString()
  }

  // Separate PTH/NPTH files: plating is machine-readable, not just a comment.
  // G85 slots carry both tool-center endpoints, already mirrored/rotated.
  // Blind and buried vias: one plated file per layer pair, as fabs expect (X2 FileFunction span).
  const spans = [...new Set(boardDrills(pcb, b).flatMap((h) => (h.span ? [h.span.join('-')] : [])))]
  for (const key of spans) {
    const [from, to] = key.split('-').map(Number)
    const hits = boardDrills(pcb, b).filter((h) => h.span?.join('-') === key)
    const tools = new Map<string, number>()
    for (const h of hits) if (!tools.has(h.d.toFixed(4))) tools.set(h.d.toFixed(4), tools.size + 1)
    const kind = from === 1 || to === b.layers ? 'Blind' : 'Buried'
    const drl = ['M48', `; #@! TF.FileFunction,Plated,${from},${to},${kind}`, '; FILE_FORMAT=4:4', 'FMAT,2', 'METRIC,TZ']
    for (const [d, tool] of tools) drl.push(`T${tool}C${d}`)
    drl.push('%', 'G90', 'G05')
    for (const [d, tool] of tools) {
      drl.push(`T${tool}`)
      for (const h of hits.filter((h) => h.d.toFixed(4) === d)) drl.push(`X${h.at.x.toFixed(4)}Y${h.at.y.toFixed(4)}`)
    }
    drl.push('T0', 'M30', '')
    files[`board-${kind}-L${from}-L${to}.drl`] = drl.join('\n')
  }

  for (const plated of [true, false]) {
    const hits = boardDrills(pcb, b).filter((h) => h.plated === plated && !h.span)
    const tools = new Map<string, number>()
    for (const h of hits) if (!tools.has(h.d.toFixed(4))) tools.set(h.d.toFixed(4), tools.size + 1)
    const drl = ['M48', `; #@! TF.FileFunction,${plated ? 'Plated' : 'NonPlated'},1,${b.layers},${plated ? 'PTH' : 'NPTH'}`, '; FILE_FORMAT=4:4', 'FMAT,2', 'METRIC,TZ']
    for (const [d, tool] of tools) drl.push(`T${tool}C${d}`)
    drl.push('%', 'G90', 'G05')
    const xy = (p: { x: number; y: number }) => `X${p.x.toFixed(4)}Y${p.y.toFixed(4)}`
    for (const [d, tool] of tools) {
      drl.push(`T${tool}`)
      for (const h of hits.filter((h) => h.d.toFixed(4) === d)) {
        const slot = Math.hypot(h.to.x - h.from.x, h.to.y - h.from.y) > 1e-9
        drl.push(slot ? `${xy(h.from)}G85${xy(h.to)}` : xy(h.at))
        if (slot) drl.push('G05')
      }
    }
    drl.push('T0', 'M30', '')
    files[plated ? 'board-PTH.drl' : 'board-NPTH.drl'] = drl.join('\n')
  }

  // BOM grouped by LCSC part, CPL per placement (JLCPCB column names).
  const csv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const groups = new Map<string, typeof b.components>()
  const fitted = b.components.filter((c) => !c.dnp)
  for (const c of fitted) {
    const k = c.lcsc || `${c.mpn}|${c.package}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(c)
  }
  files['bom.csv'] = [
    'Comment,Designator,Footprint,LCSC Part #',
    ...[...groups.values()].map((cs) => [cs[0].value ?? cs[0].mpn ?? '', cs.map((c) => c.ref).join(','), cs[0].package ?? cs[0].footprint.name, cs[0].lcsc].map(csv).join(',')),
  ].join('\n') + '\n'
  files['cpl.csv'] = [
    'Designator,Mid X,Mid Y,Layer,Rotation',
    ...fitted.map((c) => [c.ref, `${c.at.x.toFixed(3)}mm`, `${c.at.y.toFixed(3)}mm`, c.side === 'bottom' ? 'Bottom' : 'Top', (((c.rotation % 360) + 360) % 360).toFixed(1)].map(csv).join(',')),
  ].join('\n') + '\n'

  return files
}
