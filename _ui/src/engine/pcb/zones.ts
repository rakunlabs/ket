// Copper pour fill. For each zone, in priority order:
//   area   = zone polygon (or the board) ∩ (board outline − edge clearance)
//   avoid  = every copper item of other nets on the layer, grown by the
//            clearance; holes and cut-outs too; earlier zones of other nets
//   fill   = area − avoid
// Same-net pads get thermal relief: a gap ring with four spokes, so they
// solder well; same-net tracks and vias join solidly. Islands that touch
// no copper of the net are dropped (they would float).

import { type P, type Pcb, type Zone, copperLayersOf, viaLayers } from '../doc'
import type { ResolvedBoard } from './board'
import { DEFAULT_CLASS } from './board'
import { ipcSpacing, spacingColumn } from './current'
import { teardrops } from './teardrops'

/** Unplated hole to copper, mm (JLCPCB). */
const HOLE_TO_COPPER = 0.255
import { type Ring, area, circle, difference, inRegion, intersect, offset, overlaps, pointIn, polygons, stroke, union, unionRegions } from './poly'

export interface ZoneFill {
  index: number
  net: string
  layer: string
  /** Regions: [outer, ...holes]. */
  regions: Ring[][]
  area: number
  /** Islands removed because they touched no copper of the net. */
  dropped: number
}

/** floating: keep islands that touch no copper of the net yet (what a pour would be once something joins it). */
export function fillZones(pcb: Pcb, b: ResolvedBoard, opts: { floating?: boolean } = {}): ZoneFill[] {
  // Higher priority first: later zones keep clear of the earlier ones' fill, so the higher one wins (as in KiCad).
  const zones = (pcb.zones ?? []).map((z, i) => ({ z, i })).sort((a, c) => (c.z.priority ?? 0) - (a.z.priority ?? 0))
  const fills: ZoneFill[] = []
  if (b.outline.length < 3) return fills

  // Teardrops are the same for every zone: worked out once.
  const drops = teardrops(pcb, b)
  for (const { z, i } of zones) {
    const cls = b.netClass.get(z.net) ?? DEFAULT_CLASS
    // 5 µm of margin keeps polygonized curves clear of the true distance.
    const clearance = Math.max(z.clearance ?? cls.clearance, 0.127) + 0.005
    const edge = z.edge ?? 0.3
    // Copper of another net keeps the larger of the two clearances (as DRC checks it), e.g. a pair class,
    // and the IPC-2221 voltage spacing when the classes give voltages.
    const zv = cls.voltage ?? 0
    const column = spacingColumn(z.layer, pcb.conformal_coating)
    const hvClear = (net?: string) => {
      const v = net ? b.netClass.get(net)?.voltage ?? 0 : 0
      return zv || v ? ipcSpacing(Math.abs(zv - v), column) + 0.005 : 0
    }
    const clear = (net?: string) => Math.max(clearance, (net ? b.netClass.get(net)?.clearance ?? 0 : 0) + 0.005, hvClear(net))

    let areaRings: Ring[] = offset([b.outline], -edge)
    if (z.polygon?.length) areaRings = intersect(areaRings, [z.polygon.map(([x, y]) => ({ x, y }))])

    const avoid: Ring[] = []
    const same: Ring[] = []
    for (const p of b.pads) {
      if (!p.layers.includes(z.layer)) continue
      if (p.net === z.net) same.push(p.outline)
      else avoid.push(...offset([p.outline], clear(p.net)))
    }
    for (const t of pcb.tracks) {
      if (t.layer !== z.layer) continue
      const pts = t.points.map(([x, y]) => ({ x, y }))
      if (t.net === z.net) same.push(...stroke(pts, t.width))
      else avoid.push(...stroke(pts, t.width + 2 * clear(t.net)))
    }
    // Teardrops are copper of their net: other nets' pours keep clearance from them.
    for (const d of drops) {
      if (d.layer !== z.layer) continue
      if (d.net === z.net) same.push(d.outline)
      else avoid.push(...offset([d.outline], clear(d.net)))
    }
    for (const v of pcb.vias) {
      const c = { x: v.at[0], y: v.at[1] }
      // A blind or buried via is not on the layers outside its span (not even drilled there).
      if (!viaLayers(v, b.layers).includes(z.layer)) continue
      if (v.net === z.net) same.push(circle(c, v.diameter / 2))
      else avoid.push(circle(c, v.diameter / 2 + clear(v.net)))
    }
    // Copper keeps the fab's hole-to-copper distance from unplated holes (JLCPCB 0.25 mm), more than the net clearance.
    for (const h of b.holes) avoid.push(circle(h.at, h.d / 2 + Math.max(clearance, HOLE_TO_COPPER), 32))
    for (const c of b.cutouts) avoid.push(...offset([c], edge))
    for (const k of b.keepouts) if (k.forbid.has('pours') && k.layers.includes(z.layer)) avoid.push(...union([k.polygon]))
    for (const p of b.pads) if (p.drill && (p.net !== z.net || p.drillPlated === false)) avoid.push(...stroke(p.drillSlot ?? [p.center], p.drill + clearance * 2))
    const earlier: Ring[] = []
    for (const f of fills) {
      if (f.layer !== z.layer || f.net === z.net) continue
      for (const reg of f.regions) earlier.push(...offset(reg, Math.max(clearance, hvClear(f.net))))
    }

    // Every avoid shape is oriented (outer CCW, holes CW): a track that closes a loop keeps its hole,
    // so the copper inside the loop can still be poured.
    // (Unioned on their own first: one flat union of thousands of overlapping rings leaves slivers that
    // make later offsets of the fill very slow.)
    const otherNets = unionRegions([...unionRegions(avoid), ...(earlier.length ? unionRegions(earlier) : [])])
    // Thermal gaps are cut separately so spokes can cross them.
    const gaps: Ring[] = []
    const spokes: Ring[] = []
    const thermal = z.thermal === false ? undefined : (z.thermal ?? { gap: Math.max(clearance, 0.25), spoke: Math.max(cls.track, 0.3) })
    if (thermal) {
      for (const p of b.pads) {
        if (p.net !== z.net || !p.layers.includes(z.layer)) continue
        gaps.push(...offset([p.outline], thermal.gap))
        const xs = p.outline.map((q) => q.x)
        const ys = p.outline.map((q) => q.y)
        const rx = (Math.max(...xs) - Math.min(...xs)) / 2 + thermal.gap + 0.05
        const ry = (Math.max(...ys) - Math.min(...ys)) / 2 + thermal.gap + 0.05
        const c = p.center
        spokes.push(...stroke([{ x: c.x - rx, y: c.y }, { x: c.x + rx, y: c.y }], thermal.spoke))
        spokes.push(...stroke([{ x: c.x, y: c.y - ry }, { x: c.x, y: c.y + ry }], thermal.spoke))
      }
    }

    let fill = difference(areaRings, unionRegions([...otherNets, ...union(gaps)]))
    if (spokes.length) {
      const spokeCu = difference(intersect(union(spokes), areaRings), otherNets)
      fill = unionRegions([...fill, ...spokeCu])
    }

    // Keep islands that touch same-net copper.
    const regions = polygons(fill)
    const keep: Ring[][] = []
    let dropped = 0
    for (const reg of regions) {
      const touches = same.some((s) => overlaps(reg, [s]) || inRegion(s[0], reg))
      if (touches || opts.floating) keep.push(reg)
      else dropped++
    }
    fills.push({
      index: i,
      net: z.net,
      layer: z.layer,
      regions: keep,
      area: Math.round(keep.reduce((s, reg) => s + area(reg[0]) + reg.slice(1).reduce((h, r) => h + area(r), 0), 0) * 100) / 100,
      dropped,
    })
  }

  return fills
}

export type { Zone }

/**
 * Stitching vias for a net's pours: points on a grid where the net's fill is
 * on two or more layers, each with clearance to every other net's copper (the
 * fill already keeps it, so the via must lie inside the fill shrunk by its
 * radius plus the zone clearance), holes, pads and existing vias.
 */
export function stitchPoints(pcb: Pcb, b: ResolvedBoard, fills: ZoneFill[], net: string, opts: { pitch: number; diameter: number; drill: number; clearance: number; holeToHole?: number }): [number, number][] {
  const layers = [...new Set(fills.filter((f) => f.net === net).map((f) => f.layer))]
  if (layers.length < 2) return []
  // The net's own fill per layer. A via fits on it where it is inside the fill and at least its radius
  // (plus a hair) from the fill edge: measured on the edges near the point instead of shrinking the
  // polygon, which takes minutes on a plane with tens of thousands of edge points.
  const inset = opts.diameter / 2 + 0.05
  const inner = layers.map((l) => fills.filter((f) => f.net === net && f.layer === l).flatMap((f) => f.regions))
  const xs = b.outline.map((p) => p.x)
  const ys = b.outline.map((p) => p.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const r = opts.diameter / 2
  const keep = r + opts.clearance
  const busy: { x: number; y: number; r: number; own?: boolean }[] = [
    ...b.holes.map((h) => ({ x: h.at.x, y: h.at.y, r: Math.max(h.d / 2 + keep, h.d / 2 + opts.drill / 2 + (opts.holeToHole ?? 0.5) + 0.01) })),
    ...pcb.vias.map((v) => ({ x: v.at[0], y: v.at[1], r: v.diameter / 2 + (v.net === net ? opts.pitch * 0.4 : keep), own: v.net === net })),
  ]
  const padBoxes = b.pads.map((p) => {
    const pxs = p.outline.map((q) => q.x)
    const pys = p.outline.map((q) => q.y)
    return [Math.min(...pxs) - keep, Math.min(...pys) - keep, Math.max(...pxs) + keep, Math.max(...pys) + keep]
  })
  const drilled = b.pads.filter((p) => p.drill)
  const nearPad = (x: number, y: number) =>
    padBoxes.some((q) => x > q[0] && x < q[2] && y > q[1] && y < q[3]) || drilled.some((p) => Math.hypot(p.center.x - x, p.center.y - y) < p.drill! / 2 + opts.drill / 2 + (opts.holeToHole ?? 0.5) + 0.01)
  // A through via is copper on every layer: where the net has no fill it must keep clear of the
  // other nets' tracks and pours there (pads, vias and holes are checked on all layers anyway).
  const every = copperLayersOf(b.layers) as string[]
  const boxOf = (ring: Ring) => {
    const rx = ring.map((q) => q.x)
    const ry = ring.map((q) => q.y)
    return [Math.min(...rx), Math.min(...ry), Math.max(...rx), Math.max(...ry)]
  }
  const inBox = (p: { x: number; y: number }, q: number[]) => p.x >= q[0] && p.x <= q[2] && p.y >= q[1] && p.y <= q[3]
  // Other nets' fill edges per layer in 1 mm cells: a via only needs the edges near it (a plane on an
  // inner layer has tens of thousands of edge points).
  const CELL = 1
  type Edge = [number, number, number, number]
  const cellKey = (i: number, j: number) => i * 100003 + j
  const edgeGrid = (regions: Ring[][]) => {
    const grid = new Map<number, Edge[]>()
    for (const reg of regions)
      for (const ring of reg)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]
          const c = ring[(i + 1) % ring.length]
          const e: Edge = [a.x, a.y, c.x, c.y]
          for (let gx = Math.floor(Math.min(a.x, c.x) / CELL); gx <= Math.floor(Math.max(a.x, c.x) / CELL); gx++)
            for (let gy = Math.floor(Math.min(a.y, c.y) / CELL); gy <= Math.floor(Math.max(a.y, c.y) / CELL); gy++) {
              const k = cellKey(gx, gy)
              const list = grid.get(k)
              if (list) list.push(e)
              else grid.set(k, [e])
            }
        }
    return grid
  }
  const ownEdges = inner.map((regs) => edgeGrid(regs))
  const foreign = every.map((l) => {
    const regions = fills.filter((f) => f.net !== net && f.layer === l).flatMap((f) => f.regions)
    return {
      segs: pcb.tracks.filter((t) => t.net !== net && t.layer === l).flatMap((t) => t.points.slice(1).map((q, i) => ({ a: t.points[i], b: q, w: t.width }))),
      fills: regions.map((reg) => ({ reg, box: boxOf(reg[0]) })),
      edges: edgeGrid(regions),
    }
  })
  const distSeg = (p: P, a: [number, number], c: [number, number]) => {
    const dx = c[0] - a[0]
    const dy = c[1] - a[1]
    const L = dx * dx + dy * dy
    const t = L ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L)) : 0
    return Math.hypot(p.x - a[0] - t * dx, p.y - a[1] - t * dy)
  }
  const ringDist = (p: P, ring: Ring) => {
    let m = Infinity
    for (let i = 0; i < ring.length; i++) m = Math.min(m, distSeg(p, [ring[i].x, ring[i].y], [ring[(i + 1) % ring.length].x, ring[(i + 1) % ring.length].y]))
    return m
  }
  const clearOn = (p: P, li: number) => {
    const f = foreign[li]
    for (const sg of f.segs) {
      const m = keep + sg.w / 2
      if (p.x < Math.min(sg.a[0], sg.b[0]) - m || p.x > Math.max(sg.a[0], sg.b[0]) + m || p.y < Math.min(sg.a[1], sg.b[1]) - m || p.y > Math.max(sg.a[1], sg.b[1]) + m) continue
      if (distSeg(p, sg.a, sg.b) < m) return false
    }
    if (nearEdge(f.edges, p, keep)) return false
    // Clear of every edge: inside a foreign fill only if inside one of its regions.
    for (const { reg, box } of f.fills) if (inBox(p, box) && inRegion(p, reg)) return false
    return true
  }
  const boxes = inner.map((regs) => regs.map((reg) => boxOf(reg[0])))
  const nearEdge = (grid: Map<number, Edge[]>, p: P, d: number) => {
    for (let gx = Math.floor((p.x - d) / CELL); gx <= Math.floor((p.x + d) / CELL); gx++)
      for (let gy = Math.floor((p.y - d) / CELL); gy <= Math.floor((p.y + d) / CELL); gy++)
        for (const e of grid.get(cellKey(gx, gy)) ?? []) if (distSeg(p, [e[0], e[1]], [e[2], e[3]]) < d) return true
    return false
  }
  const inFill = (p: P, i: number) => inner[i].some((reg, k) => inBox(p, boxes[i][k]) && inRegion(p, reg)) && !nearEdge(ownEdges[i], p, inset)
  /** Fill of the net on two or more layers there, and clear of other nets on the rest. */
  const fits = (p: P, spacing: number) => {
    if (busy.some((c) => Math.hypot(c.x - p.x, c.y - p.y) < (c.own ? c.r - opts.pitch * 0.4 + spacing : c.r))) return false
    if (nearPad(p.x, p.y)) return false
    let on = 0
    for (const [i] of layers.entries()) if (inFill(p, i)) on++
    if (on < 2) return false
    if (b.keepouts.some((k) => k.forbid.has('vias') && (pointIn(p, k.polygon) || ringDist(p, k.polygon) < r))) return false
    return every.every((l, li) => {
      const mine = layers.indexOf(l)
      return (mine >= 0 && inFill(p, mine)) || clearOn(p, li)
    })
  }
  const out: [number, number][] = []
  const g = opts.pitch
  const add = (p: P) => {
    out.push([p.x, p.y])
    busy.push({ x: p.x, y: p.y, r: r + g * 0.4, own: true })
  }
  for (let y = Math.ceil(y0 / g) * g; y <= y1; y += g)
    for (let x = Math.ceil(x0 / g) * g; x <= x1; x += g) {
      const p = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }
      if (fits(p, g * 0.4)) add(p)
    }
  // Islands the grid missed (a pour around a decoupling cap, cut off by tracks): one via each,
  // at the first place that fits on a fine grid, so their pads reach the rest of the net.
  const fine = 0.25
  const holeDist = (opts.holeToHole ?? 0.5) + opts.drill
  for (const [i] of layers.entries())
    for (const [k, reg] of inner[i].entries()) {
      const box = boxes[i][k]
      const has = (q: { x: number; y: number }) => inBox(q, box) && inRegion(q, reg)
      if (busy.some((c) => c.own && has(c))) continue
      // Small islands only: a large fill the grid left without a via has no room for one anywhere.
      if ((box[2] - box[0]) * (box[3] - box[1]) > 4 * g * g) continue
      search: for (let y = Math.ceil(box[1] / fine) * fine; y <= box[3]; y += fine)
        for (let x = Math.ceil(box[0] / fine) * fine; x <= box[2]; x += fine) {
          const p = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }
          if (!has(p) || !fits(p, holeDist - r + 0.01)) continue
          add(p)
          break search
        }
    }
  return out
}
