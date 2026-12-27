// Connectivity and design rule checks against a fab's published limits
// (JLCPCB standard by default). Every violation names the objects and the measured value
// so a model can fix it directly.

import { type Pcb, copperLayersOf, viaLayers } from '../doc'
import { type ResolvedBoard } from './board'
import { type Poly, distPointSeg, distPolyPoly, distSegPoly, distSegSeg, inside, polyArea } from './geometry'
import { area, circle, difference, inRegion, intersect, offset, overlaps, stroke } from './poly'
import { boardDrills } from './drills'
import { lengthViolations } from './lengths'
import { creepageViolations } from './creepage'
import { ipcSpacing, isOuterLayer, layerCopperUm, minTraceWidth, spacingColumn, traceCurrent, DEFAULT_TEMP_RISE } from './current'
import type { Teardrop } from './teardrops'
import type { ZoneFill } from './zones'

export const JLCPCB = {
  minTrack: 0.127,
  minClearance: 0.127,
  minViaDrill: 0.3,
  minViaDiameter: 0.5,
  minAnnular: 0.13,
  copperToEdge: 0.3,
  minHole: 0.3,
  holeToHole: 0.5,
  /** Part pin holes to any plated hole. */
  pinHoleToHole: 0.5,
  /** Unplated to unplated (JLCPCB same-net hole spacing). */
  npthToNpth: 0.254,
  /** Unplated hole to copper of any net. */
  holeToCopper: 0.25,
}

export type FabRules = typeof JLCPCB

/**
 * JLCPCB multilayer limits as published on their capabilities page (checked 2026-11): 0.15/0.25 mm
 * vias (annular ring 0.05; 0.2 mm or smaller holes cost extra), via hole to hole 0.2 mm, 0.09 mm
 * tracks and spacing. Pad holes (part pins) keep the standard 0.5 mm.
 */
export const JLCPCB_MULTILAYER: FabRules = {
  ...JLCPCB,
  minTrack: 0.09,
  minClearance: 0.09,
  minViaDrill: 0.15,
  minViaDiameter: 0.25,
  minAnnular: 0.05,
  minHole: 0.15,
  holeToHole: 0.2,
}

/**
 * PCBWay standard limits as published on their capabilities page (checked 2026-12): 0.1 mm tracks and
 * spacing, 0.15 mm annular ring, holes from 0.2 mm (0.15 to 0.2 mm costs extra), 11 mil between via
 * holes, 16 mil between pin holes, 0.25 mm from copper to a milled edge.
 */
export const PCBWAY: FabRules = {
  ...JLCPCB,
  minTrack: 0.1,
  minClearance: 0.1,
  minViaDrill: 0.2,
  minViaDiameter: 0.5,
  minAnnular: 0.15,
  copperToEdge: 0.25,
  minHole: 0.2,
  holeToHole: 0.28,
  pinHoleToHole: 0.406,
  npthToNpth: 0.28,
}

/** The fab limits a board is checked and routed against (set_board rules). */
export function fabRules(b: { rules?: string }): FabRules {
  return b.rules === 'jlcpcb-multilayer' ? JLCPCB_MULTILAYER : b.rules === 'pcbway' ? PCBWAY : JLCPCB
}

export interface Violation {
  rule: string
  message: string
  at?: [number, number]
  objects?: string[]
  measured?: number
  required?: number
  fix?: string
}

// ── Connectivity ──────────────────────────────────────────────────────

class DSU {
  p: number[]
  constructor(n: number) {
    this.p = Array.from({ length: n }, (_, i) => i)
  }
  find(i: number): number {
    while (this.p[i] !== i) i = this.p[i] = this.p[this.p[i]]
    return i
  }
  union(a: number, b: number) {
    this.p[this.find(a)] = this.find(b)
  }
}

export interface Ratsnest {
  /** Missing connections, one per pair of islands that should be joined. */
  lines: { net: string; a: [number, number]; b: [number, number]; from: string; to: string; islands?: [string[], string[]] }[]
  /** Nets fully connected / total nets with 2+ pins. */
  routed: number
  total: number
  unrouted: string[]
}

/**
 * Pads, track endpoints and vias of one net are joined when copper touches;
 * the ratsnest links the remaining islands with the shortest edges
 * (minimum spanning tree over island pairs).
 */
export function ratsnest(pcb: Pcb, b: ResolvedBoard, zones: ZoneFill[] = []): Ratsnest {
  const lines: Ratsnest['lines'] = []
  let routed = 0
  let total = 0
  const unrouted: string[] = []

  for (const net of pcb.nets) {
    const pads = b.pads.filter((p) => p.net === net.name)
    if (pads.length < 2) continue
    total++
    const tracks = pcb.tracks.filter((t) => t.net === net.name)
    const vias = pcb.vias.filter((v) => v.net === net.name)

    // Nodes: pads, then track segments, then vias.
    type Seg = { a: { x: number; y: number }; b: { x: number; y: number }; w: number; layer: string }
    const segs: Seg[] = []
    for (const t of tracks)
      for (let i = 0; i + 1 < t.points.length; i++)
        segs.push({ a: { x: t.points[i][0], y: t.points[i][1] }, b: { x: t.points[i + 1][0], y: t.points[i + 1][1] }, w: t.width, layer: t.layer })
    const n = pads.length + segs.length + vias.length
    const d = new DSU(n)
    const eps = 0.01

    const padTouchesSeg = (pi: number, s: Seg) => pads[pi].layers.includes(s.layer) && distSegPoly(s.a, s.b, pads[pi].outline) <= s.w / 2 + eps
    for (let i = 0; i < pads.length; i++) for (let j = i + 1; j < pads.length; j++) {
      if (pads[i].layers.some((layer) => pads[j].layers.includes(layer)) && distPolyPoly(pads[i].outline, pads[j].outline) <= eps) d.union(i, j)
    }
    for (let i = 0; i < pads.length; i++)
      for (let j = 0; j < segs.length; j++) if (padTouchesSeg(i, segs[j])) d.union(i, pads.length + j)
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++)
        if (segs[i].layer === segs[j].layer && distSegSeg(segs[i].a, segs[i].b, segs[j].a, segs[j].b) <= (segs[i].w + segs[j].w) / 2 + eps)
          d.union(pads.length + i, pads.length + j)
    vias.forEach((v, k) => {
      const vi = pads.length + segs.length + k
      const c = { x: v.at[0], y: v.at[1] }
      const vl = viaLayers(v, b.layers)
      segs.forEach((s, j) => {
        if (vl.includes(s.layer as never) && distPointSeg(c, s.a, s.b) <= v.diameter / 2 + s.w / 2 + eps) d.union(vi, pads.length + j)
      })
      pads.forEach((p, i) => {
        if (p.layers.some((l) => vl.includes(l as never)) && distSegPoly(c, c, p.outline) <= v.diameter / 2 + eps) d.union(vi, i)
      })
      vias.slice(k + 1).forEach((other, j) => {
        if (viaLayers(other, b.layers).some((l) => vl.includes(l)) && Math.hypot(c.x - other.at[0], c.y - other.at[1]) <= (v.diameter + other.diameter) / 2 + eps) d.union(vi, pads.length + segs.length + k + 1 + j)
      })
    })
    // Copper pours: everything a pour region touches is one island.
    for (const z of zones) {
      if (z.net !== net.name) continue
      for (const reg of z.regions) {
        let first = -1
        const join = (i: number) => {
          if (first < 0) first = i
          else d.union(first, i)
        }
        pads.forEach((p, i) => {
          if (p.layers.includes(z.layer) && (overlaps(reg, [p.outline]) || inRegion(p.center, reg))) join(i)
        })
        segs.forEach((s, j) => {
          if (s.layer === z.layer && overlaps(reg, stroke([s.a, s.b], s.w))) join(pads.length + j)
        })
        vias.forEach((v, k) => {
          if (!viaLayers(v, b.layers).includes(z.layer as never)) return
          if (inRegion({ x: v.at[0], y: v.at[1] }, reg) || overlaps(reg, stroke([{ x: v.at[0], y: v.at[1] }], v.diameter))) join(pads.length + segs.length + k)
        })
      }
    }

    const islands = new Map<number, number[]>()
    pads.forEach((_, i) => {
      const r = d.find(i)
      if (!islands.has(r)) islands.set(r, [])
      islands.get(r)!.push(i)
    })
    const groups = [...islands.values()]
    if (groups.length <= 1) {
      routed++
      continue
    }
    unrouted.push(net.name)

    // Prim's MST over islands, edge = closest pad pair.
    const inTree = new Set([0])
    while (inTree.size < groups.length) {
      let best: { d: number; i: number; j: number; pi: number; pj: number } | undefined
      for (const gi of inTree)
        for (let gj = 0; gj < groups.length; gj++) {
          if (inTree.has(gj)) continue
          for (const pi of groups[gi])
            for (const pj of groups[gj]) {
              const dd = Math.hypot(pads[pi].center.x - pads[pj].center.x, pads[pi].center.y - pads[pj].center.y)
              if (!best || dd < best.d) best = { d: dd, i: gi, j: gj, pi, pj }
            }
        }
      if (!best) break
      inTree.add(best.j)
      const pa = pads[best.pi]
      const pb = pads[best.pj]
      // The pads already joined on each side: any of them may be the easier one to connect (a pin
      // walled in on its own may share copper with a pad that has room for a via).
      const side = (g: number) => groups[g].map((i) => `${pads[i].ref}.${pads[i].pin}`)
      lines.push({ net: net.name, a: [pa.center.x, pa.center.y], b: [pb.center.x, pb.center.y], from: `${pa.ref}.${pa.pin}`, to: `${pb.ref}.${pb.pin}`, islands: [side(best.i), side(best.j)] })
    }
  }

  return { lines, routed, total, unrouted }
}

// ── DRC ───────────────────────────────────────────────────────────────

const f = (v: number) => v.toFixed(3)
const pt = (p: { x: number; y: number }): [number, number] => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]

export function drc(pcb: Pcb, b: ResolvedBoard, zones: ZoneFill[] = [], drops: Teardrop[] = []): Violation[] {
  const out: Violation[] = []
  const R = fabRules(pcb)

  for (const e of b.errors) out.push({ rule: 'board', message: e })
  if (b.outline.length < 3) {
    out.push({ rule: 'outline', message: 'the board has no outline; set_board with a rect or an XY sketch' })
    return out
  }

  // Outline edges as segments for copper-to-edge.
  const edges: [Poly[number], Poly[number]][] = []
  for (const poly of [b.outline, ...b.cutouts]) for (let i = 0; i < poly.length; i++) edges.push([poly[i], poly[(i + 1) % poly.length]])
  const distToEdge = (p: Poly) => Math.min(...edges.map(([a, c]) => distSegPoly(a, c, p)))
  const onBoard = (p: { x: number; y: number }) => inside(p, b.outline) && !b.cutouts.some((c) => inside(p, c))
  const drilled = boardDrills(pcb, b)
  const edgeDistance = (a: Poly[number], c: Poly[number], radius = 0) => Math.min(...edges.map(([p, q]) => distSegSeg(a, c, p, q))) - radius
  const segmentOnBoard = (a: Poly[number], c: Poly[number], radius = 0) => onBoard(a) && onBoard(c) && edgeDistance(a, c, radius) >= -1e-6
  const checkEdge = (id: string, a: Poly[number], c: Poly[number], radius: number) => {
    const distance = edgeDistance(a, c, radius)
    if (!segmentOnBoard(a, c, radius)) out.push({ rule: 'outside_board', message: `${id} copper leaves the board or crosses a cutout; move it inwards or reroute it`, at: pt(a), objects: [id], fix: 'Move or reroute the object so its full copper area lies inside the board.' })
    else if (distance < R.copperToEdge - 1e-6) out.push({ rule: 'copper_to_edge', message: `${id} copper is ${f(distance)} mm from the board edge; keep ${R.copperToEdge}`, at: pt(a), objects: [id], measured: distance, required: R.copperToEdge, fix: 'Move or reroute the object inwards by the missing edge clearance.' })
  }

  // Custom silk must stay clear of the edge and exposed mask openings.
  // Vias are tented, so they are not exposed pads. Fine line/gap fidelity
  // is still a manufacturer DFM check, not certified by these polygons.
  const silkPads = b.artwork?.length ? b.pads.map((p) => ({ p, keepout: offset([p.outline], 0.2) })) : []
  for (const art of b.artwork ?? []) {
    const objects = [art.name], layer = art.side === 'top' ? 'F.Cu' : 'B.Cu'
    if (art.regions.some((r) => !r[0].every(onBoard) || distToEdge(r[0]) < 0.2 - 1e-6 || b.cutouts.some((cutout) => overlaps(r, [cutout]))))
      out.push({ rule: 'silk_to_edge', message: `${art.name} silkscreen is off the board or within 0.2 mm of an edge/cutout; move it inwards or reduce its width`, at: art.at, objects })
    for (const { p, keepout } of silkPads) {
      if (p.layers.includes(layer) && art.regions.some((r) => overlaps(r, keepout)))
        out.push({ rule: 'silk_to_pad', message: `${art.name} silkscreen is within 0.2 mm of exposed pad ${p.ref}.${p.pin}; move the artwork or reduce its width`, at: art.at, objects: [...objects, `${p.ref}.${p.pin}`] })
    }
    if (b.holes.some((hole) => art.regions.some((r) => overlaps(r, [circle(hole.at, hole.d / 2 + 0.2)]))))
      out.push({ rule: 'silk_to_hole', message: `${art.name} silkscreen reaches a drilled hole; keep 0.2 mm from its edge`, at: art.at, objects })
  }

  // Components on the board and courtyards apart.
  for (const c of b.components) {
    if (c.edge) {
      const off = b.pads.filter((p) => p.ref === c.ref && !p.outline.every(onBoard))
      if (off.length) out.push({ rule: 'outside_board', message: `${c.ref} pads ${off.map((p) => p.pin).join(', ')} are off the board; move it inwards`, at: pt(c.at), objects: [c.ref] })
    } else if (!c.courtyard.every(onBoard)) {
      out.push({ rule: 'outside_board', message: `${c.ref} sticks out of the board outline (mark edge connectors with edge: true)`, at: pt(c.at), objects: [c.ref] })
    }
  }
  for (let i = 0; i < b.components.length; i++)
    for (let j = i + 1; j < b.components.length; j++) {
      const a = b.components[i]
      const c = b.components[j]
      if (a.side !== c.side) continue
      if (distPolyPoly(a.courtyard, c.courtyard) === 0) {
        out.push({ rule: 'courtyard_overlap', message: `${a.ref} and ${c.ref} overlap (courtyards touch); move one of them`, at: pt(a.at), objects: [a.ref, c.ref] })
      }
    }

  // Track widths and clearance between copper of different nets.
  // A neck: a thin run where the class width does not fit, because at that
  // width it would come within clearance of another net's pad (a power
  // track passing between fine-pitch pads). A thin track in open space is
  // still reported.
  // A run between two pads of its own net (a bridge between neighbouring pins of a fine-pitch part)
  // is a neck too: the class width would cover the gap to the pin next to them.
  const neck = (t: Pcb['tracks'][number], cls: { track: number; clearance: number }) =>
    t.points.slice(1).some((p, i) => {
      const a = { x: t.points[i][0], y: t.points[i][1] }
      const c = { x: p[0], y: p[1] }
      if (b.pads.some((pad) => pad.net !== t.net && pad.layers.includes(t.layer) && distSegPoly(a, c, pad.outline) < cls.track / 2 + cls.clearance)) return true
      const own = b.pads.filter((pad) => pad.net === t.net && pad.layers.includes(t.layer))
      return own.some((pa) => inside(a, pa.outline)) && own.some((pc) => inside(c, pc.outline))
    })
  const NECK_MAX = 2
  const trackLength = (t: Pcb['tracks'][number]) => t.points.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - t.points[i][0], p[1] - t.points[i][1]), 0)
  type Cu = { kind: 'pad' | 'track' | 'via'; id: string; net?: string; layers: string[]; poly?: Poly; seg?: [{ x: number; y: number }, { x: number; y: number }]; w?: number; c?: { x: number; y: number }; r?: number }
  const cu: Cu[] = []
  for (const p of b.pads) cu.push({ kind: 'pad', id: `${p.ref}.${p.pin}`, net: p.net, layers: p.layers, poly: p.outline })
  pcb.tracks.forEach((t, ti) => {
    const cls = b.netClass.get(t.net)
    if (t.width < R.minTrack - 1e-9) out.push({ rule: 'track_width', message: `track ${ti + 1} (${t.net}) is ${f(t.width)} mm wide; the fab minimum is ${R.minTrack}`, at: t.points[0], objects: [`track ${ti + 1}`] })
    else if (cls && t.width < cls.track - 1e-9 && cls.name !== 'default' && !neck(t, cls))
      out.push({ rule: 'track_width', message: `track ${ti + 1} (${t.net}) is ${f(t.width)} mm; class ${cls.name} asks for ${cls.track}`, at: t.points[0] })
    for (let i = 0; i + 1 < t.points.length; i++) {
      const a = { x: t.points[i][0], y: t.points[i][1] }
      const c = { x: t.points[i + 1][0], y: t.points[i + 1][1] }
      cu.push({ kind: 'track', id: `track ${ti + 1}`, net: t.net, layers: [t.layer], seg: [a, c], w: t.width })
      checkEdge(`track ${ti + 1}`, a, c, t.width / 2)
    }
  })
  // Current capacity: the narrowest track of each net and layer against the IPC-2221 minimum.
  const narrowest = new Map<string, { ti: number; t: Pcb['tracks'][number] }>()
  pcb.tracks.forEach((t, ti) => {
    const cls = b.netClass.get(t.net)
    if (!cls?.current) return
    // A short neck where the class width does not fit beside a fine-pitch pad carries the current over
    // a millimetre or two; IPC-2221 widths are for runs. Longer thin runs are still measured.
    if (t.width < cls.track - 1e-9 && trackLength(t) <= NECK_MAX && neck(t, cls)) return
    const key = `${t.net}|${t.layer}`
    const old = narrowest.get(key)
    if (!old || t.width < old.t.width) narrowest.set(key, { ti, t })
  })
  for (const { ti, t } of narrowest.values()) {
    const cls = b.netClass.get(t.net)!
    const rise = cls.temp_rise ?? DEFAULT_TEMP_RISE
    const um = layerCopperUm(pcb, t.layer)
    const external = isOuterLayer(t.layer)
    const need = minTraceWidth(cls.current!, rise, um, external)
    if (t.width < need - 1e-3) {
      const carries = traceCurrent(t.width, rise, um, external)
      const wide = Math.ceil(need * 100) / 100
      out.push({
        rule: 'current_capacity',
        message: `track ${ti + 1} (${t.net}, class ${cls.name}) on ${t.layer} is ${f(t.width)} mm wide and carries about ${carries.toFixed(2)} A at ΔT ${rise} °C in ${um} µm ${external ? 'outer' : 'inner'} copper; ${cls.current} A needs ${f(need)} mm (IPC-2221)`,
        at: t.points[0],
        objects: [`track ${ti + 1}`, t.net],
        measured: t.width,
        required: need,
        fix: `Widen ${t.net} on ${t.layer} to ${wide} mm or more with tidy_tracks width or set_net_class track (then re-route), or add a pour for the net. Narrower necks at fine-pitch pads are short; check the narrowest run.`,
      })
    }
  }
  pcb.vias.forEach((v, vi) => {
    const c = { x: v.at[0], y: v.at[1] }
    checkEdge(`via ${vi + 1}`, c, c, v.diameter / 2)
    if (v.diameter < R.minViaDiameter - 1e-9) out.push({ rule: 'via', message: `via ${vi + 1} diameter ${f(v.diameter)} < ${R.minViaDiameter} mm`, at: v.at, objects: [`via ${vi + 1}`] })
    if (v.drill < R.minViaDrill - 1e-9) out.push({ rule: 'via', message: `via ${vi + 1} drill ${f(v.drill)} < ${R.minViaDrill} mm`, at: v.at })
    if ((v.diameter - v.drill) / 2 < R.minAnnular - 1e-9)
      out.push({ rule: 'via', message: `via ${vi + 1} annular ring ${f((v.diameter - v.drill) / 2)} < ${R.minAnnular} mm`, at: v.at })
    if (v.span) {
      const all = copperLayersOf(b.layers)
      const bad = v.span.filter((l) => !all.includes(l))
      if (bad.length) out.push({ rule: 'via', message: `via ${vi + 1} spans ${bad.join(', ')}, which a ${b.layers}-layer board does not have`, at: v.at, objects: [`via ${vi + 1}`] })
      else if (v.span[0] === v.span[1]) out.push({ rule: 'via', message: `via ${vi + 1} starts and ends on ${v.span[0]}; a via joins two layers`, at: v.at, objects: [`via ${vi + 1}`] })
    }
    cu.push({ kind: 'via', id: `via ${vi + 1}`, net: v.net, layers: viaLayers(v, b.layers), c, r: v.diameter / 2 })
    // A via drilled through a pad of its own net takes solder away from the joint unless the fab
    // fills and caps it. (A via next to a pad, its ring touching the pad's edge, is tented and stays.)
    const pad = b.pads.find((p) => p.net === v.net && !p.drill && inside(c, p.outline) && p.layers.some((l) => viaLayers(v, b.layers).includes(l as never)))
    // A large pad (a QFN's exposed pad) takes thermal vias by design: only pads small enough for the
    // via to starve the joint are reported.
    if (pad && Math.abs(polyArea(pad.outline)) <= 2) {
      const ok = v.in_pad && pcb.rules === 'jlcpcb-multilayer'
      if (!ok)
        out.push({
          rule: 'via_in_pad',
          message: v.in_pad
            ? `via ${vi + 1} is in pad ${pad.ref}.${pad.pin}: filled and capped vias need set_board rules jlcpcb-multilayer`
            : `via ${vi + 1} (${v.net}) is drilled through pad ${pad.ref}.${pad.pin}: solder wicks into an open via; move it off the pad, or mark it a filled via-in-pad (fanout via_in_pad on a multilayer board)`,
          at: v.at,
          objects: [`via ${vi + 1}`, `${pad.ref}.${pad.pin}`],
        })
    }
  })

  // Teardrops are copper of their net: they take part in clearance like a pad.
  drops.forEach((d, i) => cu.push({ kind: 'pad', id: `teardrop ${i + 1} (${d.joins})`, net: d.net, layers: [d.layer], poly: d.outline }))

  const shapeDist = (x: Cu, y: Cu): number => {
    // Reduce every shape to segments/points with a radius.
    const asSegs = (s: Cu): { a: { x: number; y: number }; b: { x: number; y: number }; r: number }[] | Poly => {
      if (s.kind === 'pad') return s.poly!
      if (s.kind === 'track') return [{ a: s.seg![0], b: s.seg![1], r: s.w! / 2 }]
      return [{ a: s.c!, b: s.c!, r: s.r! }]
    }
    const A = asSegs(x)
    const B = asSegs(y)
    const isPoly = (v: unknown): v is Poly => Array.isArray(v) && v.length > 0 && 'x' in (v[0] as object)
    if (isPoly(A) && isPoly(B)) return distPolyPoly(A, B)
    if (isPoly(A)) return Math.min(...(B as { a: never; b: never; r: number }[]).map((s) => distSegPoly(s.a, s.b, A) - s.r))
    if (isPoly(B)) return Math.min(...(A as { a: never; b: never; r: number }[]).map((s) => distSegPoly(s.a, s.b, B) - s.r))
    const sa = (A as { a: never; b: never; r: number }[])[0]
    const sb = (B as { a: never; b: never; r: number }[])[0]
    return distSegSeg(sa.a, sa.b, sb.a, sb.b) - sa.r - sb.r
  }

  const seen = new Set<string>()
  const refOf = (c: Cu) => (c.kind === 'pad' ? c.id.slice(0, c.id.indexOf('.')) : '')
  // Voltage spacing (IPC-2221B Table 6-1) between nets whose classes give a voltage (unset = 0 V):
  // on every layer both share, by the difference of their voltages; the strictest layer counts.
  const coated = !!pcb.conformal_coating
  const voltOf = (net?: string) => b.netClass.get(net ?? '')?.voltage ?? 0
  const hvSpacing = (na: string | undefined, nb: string | undefined, la: string[], lb: string[]): { need: number; dv: number; layer: string; column: string } | undefined => {
    const va = voltOf(na)
    const vb = voltOf(nb)
    if (!va && !vb) return undefined
    const dv = Math.abs(va - vb)
    let best: { need: number; dv: number; layer: string; column: string } | undefined
    for (const l of la) {
      if (!lb.includes(l)) continue
      const column = spacingColumn(l, coated)
      const need = ipcSpacing(dv, column)
      if (!best || need > best.need) best = { need, dv, layer: l, column }
    }
    return best
  }
  const maxVolt = Math.max(0, ...[...b.classes.values()].map((c) => c.voltage ?? 0))
  const hvReach = maxVolt ? Math.max(...(['B1', 'B2', 'B4', 'A6'] as const).map((c) => ipcSpacing(maxVolt, c))) : 0
  const hvMessage = (s: { dv: number; layer: string; column: string }) =>
    `IPC-2221B Table 6-1 spacing for ${s.dv} V on ${s.layer} (column ${s.column}); mains safety creepage/clearance (IEC 62368-1 and similar) usually needs more and must be checked by a human`
  const hvFix = 'Move the copper apart (move_component, edit_copper, autoroute again), or add a slot in the board between the nets. Check the class voltages are the peak working voltages.'
  // Boxes, and a sort along x: a pair whose boxes are further apart than any clearance cannot clash.
  const reach = Math.max(R.minClearance, hvReach, ...[...b.classes.values()].map((c) => c.clearance)) + 0.01
  const boxOf = (c: Cu): [number, number, number, number] => {
    if (c.poly) {
      const xs = c.poly.map((q) => q.x)
      const ys = c.poly.map((q) => q.y)
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    }
    if (c.seg) {
      const r = c.w! / 2
      return [Math.min(c.seg[0].x, c.seg[1].x) - r, Math.min(c.seg[0].y, c.seg[1].y) - r, Math.max(c.seg[0].x, c.seg[1].x) + r, Math.max(c.seg[0].y, c.seg[1].y) + r]
    }
    return [c.c!.x - c.r!, c.c!.y - c.r!, c.c!.x + c.r!, c.c!.y + c.r!]
  }
  const boxes = cu.map(boxOf)
  const order = cu.map((_, i) => i).sort((p, q) => boxes[p][0] - boxes[q][0])
  for (let oi = 0; oi < order.length; oi++)
    for (let oj = oi + 1; oj < order.length; oj++) {
      const [i, j] = [order[oi], order[oj]]
      // Sorted by left edge: once the next one starts past this one's right edge plus reach, so do all after it.
      if (boxes[j][0] > boxes[i][2] + reach) break
      if (boxes[j][1] > boxes[i][3] + reach || boxes[i][1] > boxes[j][3] + reach) continue
      const x = cu[Math.min(i, j)]
      const y = cu[Math.max(i, j)]
      if (x.net && x.net === y.net) continue
      // Pads within one footprint are spaced by the manufacturer's land
      // pattern; checking them against the board default only adds noise.
      if (x.kind === 'pad' && y.kind === 'pad' && refOf(x) === refOf(y) && !x.id.startsWith('teardrop')) continue
      if (!x.layers.some((l) => y.layers.includes(l))) continue
      const base = Math.max(b.netClass.get(x.net ?? '')?.clearance ?? R.minClearance, b.netClass.get(y.net ?? '')?.clearance ?? R.minClearance, R.minClearance)
      const hv = hvSpacing(x.net, y.net, x.layers, y.layers)
      const need = Math.max(base, hv?.need ?? 0)
      const d = shapeDist(x, y)
      // 5 µm of tolerance absorbs rounding in footprints and router output.
      if (d < need - 0.005) {
        const key = [x.id, y.id].sort().join('|')
        if (seen.has(key)) continue
        seen.add(key)
        const where = x.kind === 'pad' ? x.poly![0] : x.kind === 'track' ? x.seg![0] : x.c!
        const byVoltage = d > 0 && hv && hv.need > base
        out.push({
          rule: d <= 0 ? 'short' : byVoltage ? 'hv_clearance' : 'clearance',
          message:
            d <= 0
              ? `${x.id} (${x.net ?? 'no net'}) touches ${y.id} (${y.net ?? 'no net'}): short circuit`
              : byVoltage
                ? `${x.id} (${x.net ?? 'no net'}) is ${f(d)} mm from ${y.id} (${y.net ?? 'no net'}); needs ${f(need)}: ${hvMessage(hv)}`
                : `${x.id} (${x.net ?? 'no net'}) is ${f(d)} mm from ${y.id} (${y.net ?? 'no net'}); needs ${f(need)}`,
          at: pt(where),
          objects: [x.id, y.id],
          ...(byVoltage ? { measured: d, required: need, fix: hvFix } : {}),
        })
      }
    }

  // Pours: report a zone that ended up empty, and pours whose copper
  // touches another net (should never happen; guards the fill).
  for (const z of zones) {
    if (!z.regions.length) out.push({ rule: 'zone', message: `zone ${z.index + 1} (${z.net} on ${z.layer}) fills nothing: it touches no ${z.net} copper or is blocked; check its polygon and the ${z.net} pads on ${z.layer}` })
    const rings = z.regions.flatMap((r) => r)
    const material = [b.outline, ...b.cutouts.map((c) => area(c) > 0 ? [...c].reverse() : c)]
    if (rings.length && difference(rings, offset(material, -R.copperToEdge)).some((r) => Math.abs(area(r)) > 1e-6))
      out.push({ rule: 'copper_to_edge', message: `zone ${z.index + 1} (${z.net}) leaves the board or is within ${R.copperToEdge} mm of an edge/cutout; increase its edge clearance`, objects: [`zone ${z.index + 1}`], required: R.copperToEdge })
    // The pour's edges in a grid of cells: copper only looks at the edges in the cells it covers.
    const cell = 1
    const grid = new Map<string, [Poly[number], Poly[number]][]>()
    for (const reg of z.regions)
      for (const ring of reg)
        for (let k = 0; k < ring.length; k++) {
          const [e0, e1] = [ring[k], ring[(k + 1) % ring.length]]
          for (let gx = Math.floor(Math.min(e0.x, e1.x) / cell); gx <= Math.floor(Math.max(e0.x, e1.x) / cell); gx++)
            for (let gy = Math.floor(Math.min(e0.y, e1.y) / cell); gy <= Math.floor(Math.max(e0.y, e1.y) / cell); gy++) {
              const key = `${gx},${gy}`
              if (!grid.has(key)) grid.set(key, [])
              grid.get(key)!.push([e0, e1])
            }
        }
    const regionBoxes = z.regions.map((reg) => {
      const xs = reg[0].map((q) => q.x)
      const ys = reg[0].map((q) => q.y)
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number]
    })
    for (const [ci, copper] of cu.entries()) {
      if (copper.net === z.net || !copper.layers.includes(z.layer) || !rings.length) continue
      const base = Math.max(b.netClass.get(z.net)?.clearance ?? R.minClearance, b.netClass.get(copper.net ?? '')?.clearance ?? R.minClearance, R.minClearance)
      const hv = hvSpacing(z.net, copper.net, [z.layer], copper.layers)
      const need = Math.max(base, hv?.need ?? 0)
      const cb = boxes[ci]
      const near = z.regions.filter((_, ri) => {
        const rb = regionBoxes[ri]
        return !(rb[0] > cb[2] + need || cb[0] > rb[2] + need || rb[1] > cb[3] + need || cb[1] > rb[3] + need)
      })
      if (!near.length) continue
      // Inside the pour's material (inside an outline, outside its holes): a clash.
      const probe = copper.poly ? copper.poly[0] : copper.seg ? copper.seg[0] : copper.c!
      let gap = near.some((reg) => inside(probe, reg[0]) && !reg.slice(1).some((h) => inside(probe, h))) ? 0 : Infinity
      if (gap > 0) {
        // Else the distance to the nearest pour edge within reach.
        const pts = copper.poly ?? (copper.seg ? [copper.seg[0], copper.seg[1]] : [copper.c!])
        const r = copper.poly ? 0 : copper.seg ? copper.w! / 2 : copper.r!
        const segs = pts.length === 1 ? [[pts[0], pts[0]]] : copper.poly ? pts.map((q, k) => [q, pts[(k + 1) % pts.length]]) : [[pts[0], pts[1]]]
        const seen = new Set<[Poly[number], Poly[number]]>()
        for (let gx = Math.floor((cb[0] - need) / cell); gx <= Math.floor((cb[2] + need) / cell); gx++)
          for (let gy = Math.floor((cb[1] - need) / cell); gy <= Math.floor((cb[3] + need) / cell); gy++)
            for (const e of grid.get(`${gx},${gy}`) ?? []) {
              if (seen.has(e)) continue
              seen.add(e)
              for (const [s0, s1] of segs) gap = Math.min(gap, distSegSeg(s0, s1, e[0], e[1]) - r)
            }
      }
      if (gap < need - 0.005) {
        const byVoltage = gap > 0 && hv && hv.need > base
        out.push({
          rule: byVoltage ? 'hv_clearance' : 'clearance',
          message: `zone ${z.index + 1} (${z.net}) is too close to ${copper.id} (${copper.net ?? 'no net'}); keep ${f(need)} mm${byVoltage ? `: ${hvMessage(hv)}` : ''}`,
          objects: [`zone ${z.index + 1}`, copper.id],
          required: need,
          at: pt(copper.poly?.[0] ?? copper.seg?.[0] ?? copper.c!),
          ...(byVoltage ? { fix: `Refill the zone with a larger clearance (zone clearance ≥ ${f(need)} mm), or move the copper away. ${hvFix}` } : {}),
        })
      }
    }
  }

  // Copper to board edge.
  for (const p of b.pads) {
    const d = distToEdge(p.outline)
    if (!p.outline.every(onBoard) || b.cutouts.some((c) => overlaps([p.outline], [c])))
      out.push({ rule: 'outside_board', message: `pad ${p.ref}.${p.pin} copper leaves the board or crosses a cutout; move the component inwards`, at: pt(p.center), objects: [`${p.ref}.${p.pin}`] })
    else if (d < R.copperToEdge - 1e-6)
      out.push({ rule: 'copper_to_edge', message: `pad ${p.ref}.${p.pin} is ${f(d)} mm from the board edge; keep ${R.copperToEdge}`, at: pt(p.center), objects: [`${p.ref}.${p.pin}`] })
  }

  // Keep-outs: copper or parts where they are not allowed.
  for (const k of b.keepouts) {
    const ring = [k.polygon]
    const id = `keepout ${k.name}`
    const on = (layers: string[]) => layers.some((l) => k.layers.includes(l))
    if (k.forbid.has('tracks'))
      pcb.tracks.forEach((t, ti) => {
        if (!on([t.layer])) return
        for (let i = 0; i + 1 < t.points.length; i++) {
          const seg = stroke([{ x: t.points[i][0], y: t.points[i][1] }, { x: t.points[i + 1][0], y: t.points[i + 1][1] }], t.width)
          if (overlaps(seg, ring)) {
            out.push({ rule: 'keepout', message: `track ${ti + 1} (${t.net}) runs through ${id}, which forbids tracks on ${t.layer}; reroute it around (autoroute keeps out) or move the keep-out`, at: t.points[i], objects: [`track ${ti + 1}`, id], fix: 'Reroute the track around the keep-out.' })
            return
          }
        }
      })
    if (k.forbid.has('vias'))
      pcb.vias.forEach((v, vi) => {
        if (!viaLayers(v, b.layers).some((l) => k.layers.includes(l))) return
        if (overlaps([circle({ x: v.at[0], y: v.at[1] }, v.diameter / 2)], ring)) out.push({ rule: 'keepout', message: `via ${vi + 1} (${v.net}) is inside ${id}, which forbids vias; move it out`, at: v.at, objects: [`via ${vi + 1}`, id], fix: 'Move the via out of the keep-out.' })
      })
    if (k.forbid.has('pours'))
      for (const z of zones) {
        if (!k.layers.includes(z.layer)) continue
        if (overlaps(z.regions.flatMap((r) => r), ring)) out.push({ rule: 'keepout', message: `zone ${z.index + 1} (${z.net} on ${z.layer}) fills into ${id}`, objects: [`zone ${z.index + 1}`, id] })
      }
    if (k.forbid.has('parts'))
      for (const c of b.components) {
        const layer = c.side === 'bottom' ? 'B.Cu' : 'F.Cu'
        if (!k.layers.includes(layer) && !k.layers.some((l) => l.startsWith('In'))) continue
        if (overlaps([c.courtyard], ring)) out.push({ rule: 'keepout', message: `${c.ref} sits in ${id}, which forbids parts on the ${c.side}; move it out (move_component, or auto_place keeps out)`, at: [c.at.x, c.at.y], objects: [c.ref, id], fix: 'Move the part out of the keep-out.' })
      }
  }

  // Unplated holes to copper (tracks, vias, pours): the drill wanders, copper must stay back.
  for (const h of b.holes) {
    const c = h.at
    const need = R.holeToCopper
    for (const x of cu) {
      if (x.kind === 'pad' && h.ref && x.id.startsWith(`${h.ref}.`)) continue
      const d = x.kind === 'track' ? distPointSeg(c, x.seg![0], x.seg![1]) - x.w! / 2 : x.kind === 'via' ? Math.hypot(c.x - x.c!.x, c.y - x.c!.y) - x.r! : distSegPoly(c, c, x.poly!)
      const gap = d - h.d / 2
      if (gap < need - 0.005) out.push({ rule: 'hole_to_copper', message: `${x.id} is ${f(gap)} mm from the ${f(h.d)} mm hole at [${f(c.x)}, ${f(c.y)}]; keep ${need}`, at: pt(c), objects: [x.id], measured: gap, required: need, fix: 'Move the copper back from the hole or move the hole.' })
    }
    for (const z of zones) {
      const rings = z.regions.flatMap((r) => r)
      if (rings.length && intersect(rings, [circle(c, h.d / 2 + need - 0.005, 32)]).some((r) => Math.abs(area(r)) > 1e-6))
        out.push({ rule: 'hole_to_copper', message: `zone ${z.index + 1} (${z.net}) is closer than ${need} mm to the hole at [${f(c.x)}, ${f(c.y)}]`, objects: [`zone ${z.index + 1}`], required: need })
    }
  }

  out.push(...lengthViolations(pcb, b))
  out.push(...creepageViolations(pcb, b, zones, drops))

  // Holes.
  const holes = drilled.map((h) => ({ ...h, c: h.at, npth: !h.plated }))
  for (const h of holes) if (h.d < R.minHole - 1e-9) out.push({ rule: 'drill', message: `${h.id} drill ${f(h.d)} < ${R.minHole} mm`, at: pt(h.c) })
  for (const h of holes) if (!segmentOnBoard(h.from, h.to, h.d / 2)) out.push({ rule: 'outside_board', message: `${h.id} drilled hole/slot leaves the board; move it inwards`, at: pt(h.c), objects: [h.id] })
  for (let i = 0; i < holes.length; i++)
    for (let j = i + 1; j < holes.length; j++) {
      const a = holes[i]
      const c = holes[j]
      const gap = distSegSeg(a.from, a.to, c.from, c.to) - a.d / 2 - c.d / 2
      // Two unplated holes only need the drill web (like same-net holes):
      // the MX switch pegs and hot-swap pin holes sit 0.47 mm apart by design.
      // Via to via may come as close as the fab's via hole spacing; a part's pin hole keeps the standard.
      const vias = a.id.startsWith('via ') && c.id.startsWith('via ')
      const keep = a.npth && c.npth ? R.npthToNpth : vias ? R.holeToHole : R.pinHoleToHole
      if (gap < keep - 1e-6 && !(a.id.split('.')[0] === c.id.split('.')[0] && a.id.includes('.')))
        out.push({ rule: 'hole_to_hole', message: `${a.id} and ${c.id} are ${f(gap)} mm apart; keep ${keep}`, at: pt(a.c) })
    }

  return out
}
