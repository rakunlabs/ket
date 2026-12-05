// Creepage: the shortest path along the board surface between copper of two
// nets on one outer layer. Unlike clearance (straight through air), it has to
// go around milled slots, board cutouts, unplated holes and stay on the board.
//
// The path is found on a visibility graph: its corners can only be vertices of
// the obstacles (cutout and hole polygons, concave corners of the outline);
// its first and last legs end on the nearest point of the copper. Obstacle
// polygons have their vertices on the true arcs and copper is circumscribed,
// so the measured path is never longer than the real one.

import { type NetClass, type Pcb, viaLayers } from '../doc'
import type { ResolvedBoard } from './board'
import type { Poly } from './geometry'
import { insideXY } from './geom2d'
import type { Teardrop } from './teardrops'
import type { ZoneFill } from './zones'

type P = { x: number; y: number }
/** A copper edge with the object it belongs to ("R1.2", "track 3", "zone 1"). */
export type CuEdge = { a: P; b: P; id: string }

/**
 * IEC 62368-1:2018 Table 17 (= IEC 60664-1 Table F.5), basic or supplementary
 * insulation, pollution degree 2, material group IIIa/IIIb (FR-4, CTI ≥ 175):
 * [working voltage V rms up to and including, minimum creepage mm].
 */
export const IEC62368_PD2_IIIB: [number, number][] = [
  [32, 0.53],
  [50, 1.2],
  [63, 1.25],
  [100, 1.4],
  [125, 1.5],
  [160, 1.6],
  [200, 2.0],
  [250, 2.5],
  [320, 3.2],
  [400, 4.0],
  [500, 5.0],
  [630, 6.3],
  [800, 8.0],
  [1000, 10.0],
]

/** Basic-insulation creepage (mm) for a working voltage (V rms or DC), next row up; undefined beyond 1000 V. */
export function iecCreepage(rms: number): number | undefined {
  return IEC62368_PD2_IIIB.find((r) => rms <= r[0] + 1e-9)?.[1]
}

export const CREEPAGE_NOTES = [
  'Creepage is the shortest path along the surface of one outer layer between the two nets\' copper, around milled slots, board cutouts, unplated holes and the board edge. Other copper on the way is not subtracted; inner layers and paths from one side to the other are not checked.',
  'creepage "ac" / "dc" on a net class: IEC 62368-1 Table 17, basic insulation, pollution degree 2, material group IIIa/IIIb (FR-4), at the voltage difference of the two classes (ac: class voltage is the peak of a sine, working voltage = peak / √2; dc: the voltage itself), taking the next row up without interpolation. Reinforced insulation (mains to touchable SELV) needs twice the basic value: give it in mm. Creepage must also be at least the required clearance.',
  'IEC 60664-1: a slot narrower than 1 mm (pollution degree 2) does not lengthen creepage; add_isolation_slot mills 1 mm or wider.',
  'A design aid, not a safety certification: a human must check creepage and clearance against the product\'s standard (IEC 62368-1, 60335-1, 61010-1 ...), its overvoltage category, altitude and the PCB material\'s CTI.',
]

/** The creepage two nets need, from the classes that ask for it; undefined when neither does or both are at the same voltage. */
export function creepageNeed(ca: NetClass | undefined, cb: NetClass | undefined): { mm: number; basis: string; error?: string } | undefined {
  const dv = Math.abs((ca?.voltage ?? 0) - (cb?.voltage ?? 0))
  if (!(dv > 0)) return undefined
  let best: { mm: number; basis: string; error?: string } | undefined
  for (const c of [ca, cb]) {
    if (!c?.creepage) continue
    let n: { mm: number; basis: string; error?: string }
    if (typeof c.creepage === 'number') n = { mm: c.creepage, basis: `class ${c.name} creepage ${c.creepage} mm` }
    else {
      const rms = c.creepage === 'ac' ? dv / Math.SQRT2 : dv
      const mm = iecCreepage(rms)
      const v = `${Math.round(rms * 10) / 10} V ${c.creepage === 'ac' ? 'rms' : 'DC'}`
      n = mm === undefined
        ? { mm: 0, basis: `class ${c.name}: ${v}`, error: `class ${c.name}: ${v} is beyond the built-in IEC 62368-1 table (up to 1000 V); give creepage in mm (set_net_class creepage)` }
        : { mm, basis: `IEC 62368-1 Table 17, basic, PD2, material group IIIa/b at ${v} (class ${c.name}, ${dv} V${c.creepage === 'ac' ? ' peak' : ''} difference)` }
    }
    if (!best || n.error || (!best.error && n.mm > best.mm)) best = n
  }
  return best
}

// ── The board surface ─────────────────────────────────────────────────

export interface Surface {
  outline: Poly
  holes: Poly[]
  /** Boundary edges: outline, cutouts, holes. */
  edges: [P, P][]
  /** Where a shortest path can turn: hole vertices and concave outline corners. */
  nodes: P[]
}

/** A milled slot (round ends, vertices on the arcs) as a polygon. */
export function slotPoly(from: [number, number], to: [number, number], width: number): Poly {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0])
  const r = width / 2
  const ring: Poly = []
  for (const [cx, cy, a0] of [[to[0], to[1], a - Math.PI / 2], [from[0], from[1], a + Math.PI / 2]] as const)
    for (let i = 0; i <= 8; i++) ring.push({ x: cx + r * Math.cos(a0 + (i / 8) * Math.PI), y: cy + r * Math.sin(a0 + (i / 8) * Math.PI) })
  return ring
}

const signedArea = (p: Poly) => p.reduce((s, q, i) => s + q.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * q.y, 0) / 2

export function boardSurface(b: ResolvedBoard, extra: Poly[] = []): Surface {
  const outline = signedArea(b.outline) < 0 ? [...b.outline].reverse() : b.outline
  const holes: Poly[] = [
    ...b.cutouts,
    ...b.holes.map((h) => Array.from({ length: 24 }, (_, i) => ({ x: h.at.x + (h.d / 2) * Math.cos((i / 24) * 2 * Math.PI), y: h.at.y + (h.d / 2) * Math.sin((i / 24) * 2 * Math.PI) }))),
    ...extra,
  ]
  const edges: [P, P][] = []
  for (const r of [outline, ...holes]) for (let i = 0; i < r.length; i++) edges.push([r[i], r[(i + 1) % r.length]])
  const nodes: P[] = []
  outline.forEach((q, i) => {
    const p = outline[(i + outline.length - 1) % outline.length]
    const n = outline[(i + 1) % outline.length]
    if ((q.x - p.x) * (n.y - q.y) - (q.y - p.y) * (n.x - q.x) < -1e-12) nodes.push(q)
  })
  for (const h of holes) {
    const s = Math.sign(signedArea(h))
    h.forEach((q, i) => {
      const p = h[(i + h.length - 1) % h.length]
      const n = h[(i + 1) % h.length]
      // Only the corners that stick out into the board can carry a path.
      if (s * ((q.x - p.x) * (n.y - q.y) - (q.y - p.y) * (n.x - q.x)) > 1e-12) nodes.push(q)
    })
  }
  return { outline, holes, edges, nodes: nodes.filter((q) => holes.every((h) => !insideXY(q.x, q.y, h) || onRing(q, h))) }
}

function distPS(p: P, a: P, b: P): { d: number; foot: P } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  const foot = { x: a.x + t * dx, y: a.y + t * dy }
  return { d: Math.hypot(p.x - foot.x, p.y - foot.y), foot }
}

function onBoundary(p: P, s: Surface): boolean {
  for (const [a, b] of s.edges) if (distPS(p, a, b).d < 1e-6) return true
  return false
}

const onRing = (p: P, r: Poly) => r.some((a, i) => distPS(p, a, r[(i + 1) % r.length]).d < 1e-6)
/** On the board: inside the outline and in no hole; a point on an edge counts unless another hole (an overlapping slot) covers it. */
const free = (p: P, s: Surface) => {
  if (!onBoundary(p, s)) return insideXY(p.x, p.y, s.outline) && !s.holes.some((h) => insideXY(p.x, p.y, h))
  if (!insideXY(p.x, p.y, s.outline) && !onRing(p, s.outline)) return false
  return !s.holes.some((h) => insideXY(p.x, p.y, h) && !onRing(p, h))
}

/** Whether the straight segment p–q stays on the board surface (it may run along an edge or touch a corner). */
export function visible(p: P, q: P, s: Surface): boolean {
  const dx = q.x - p.x
  const dy = q.y - p.y
  const L2 = dx * dx + dy * dy
  if (L2 < 1e-18) return free(p, s)
  const ts = [0, 1]
  const [x0, x1, y0, y1] = [Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.y, q.y), Math.max(p.y, q.y)]
  for (const [c, d] of s.edges) {
    if (Math.max(c.x, d.x) < x0 - 1e-9 || Math.min(c.x, d.x) > x1 + 1e-9 || Math.max(c.y, d.y) < y0 - 1e-9 || Math.min(c.y, d.y) > y1 + 1e-9) continue
    const ex = d.x - c.x
    const ey = d.y - c.y
    const eps = 1e-9 * Math.sqrt(L2) * Math.hypot(ex, ey) + 1e-15
    const o1 = dx * (c.y - p.y) - dy * (c.x - p.x)
    const o2 = dx * (d.y - p.y) - dy * (d.x - p.x)
    const o3 = ex * (p.y - c.y) - ey * (p.x - c.x)
    const o4 = ex * (q.y - c.y) - ey * (q.x - c.x)
    if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return false
    for (const [o, v] of [[o1, c], [o2, d]] as const) {
      if (Math.abs(o) > eps) continue
      const t = ((v.x - p.x) * dx + (v.y - p.y) * dy) / L2
      if (t > 0 && t < 1) ts.push(t)
    }
  }
  ts.sort((a, b) => a - b)
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i + 1] - ts[i] < 1e-9) continue
    const t = (ts[i] + ts[i + 1]) / 2
    if (!free({ x: p.x + t * dx, y: p.y + t * dy }, s)) return false
  }
  return true
}

// ── Copper of a net on a layer ────────────────────────────────────────

/** A capsule (track) or circle (via) with its vertices outside the true round ends. */
function capsule(a: P, b: P, r: number, n = 12): Poly {
  const R = r / Math.cos(Math.PI / (2 * n))
  const th = Math.hypot(b.x - a.x, b.y - a.y) < 1e-9 ? 0 : Math.atan2(b.y - a.y, b.x - a.x)
  const out: Poly = []
  for (const [c, a0] of [[b, th - Math.PI / 2], [a, th + Math.PI / 2]] as const)
    for (let i = 0; i <= n; i++) out.push({ x: c.x + R * Math.cos(a0 + (i / n) * Math.PI), y: c.y + R * Math.sin(a0 + (i / n) * Math.PI) })
  return out
}

const ringEdges = (r: Poly, id: string): CuEdge[] => r.map((q, i) => ({ a: q, b: r[(i + 1) % r.length], id }))

/** The outline edges of a net's copper on a layer: pads, tracks, vias, teardrops and its pours. */
export function netCopper(pcb: Pcb, b: ResolvedBoard, zones: ZoneFill[], drops: Teardrop[], net: string, layer: string): CuEdge[] {
  const out: CuEdge[] = []
  for (const p of b.pads) if (p.net === net && p.layers.includes(layer)) out.push(...ringEdges(p.outline, `${p.ref}.${p.pin}`))
  pcb.tracks.forEach((t, ti) => {
    if (t.net !== net || t.layer !== layer) return
    for (let i = 0; i + 1 < t.points.length; i++)
      out.push(...ringEdges(capsule({ x: t.points[i][0], y: t.points[i][1] }, { x: t.points[i + 1][0], y: t.points[i + 1][1] }, t.width / 2), `track ${ti + 1}`))
  })
  pcb.vias.forEach((v, vi) => {
    if (v.net !== net || !viaLayers(v, b.layers).includes(layer as never)) return
    const c = { x: v.at[0], y: v.at[1] }
    out.push(...ringEdges(capsule(c, c, v.diameter / 2), `via ${vi + 1}`))
  })
  drops.forEach((d, i) => {
    if (d.net === net && d.layer === layer) out.push(...ringEdges(d.outline, `teardrop ${i + 1}`))
  })
  for (const z of zones) if (z.net === net && z.layer === layer) for (const reg of z.regions) for (const r of reg) out.push(...ringEdges(r, `zone ${z.index + 1}`))
  return out
}

function bbox(E: CuEdge[]): [number, number, number, number] {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const e of E) for (const q of [e.a, e.b]) [x0, y0, x1, y1] = [Math.min(x0, q.x), Math.min(y0, q.y), Math.max(x1, q.x), Math.max(y1, q.y)]
  return [x0, y0, x1, y1]
}

/** Gap between two copper sets' boxes (0 when they overlap). */
export function boxGap(A: CuEdge[], B: CuEdge[]): number {
  const a = bbox(A)
  const b = bbox(B)
  return Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]))
}

// ── Shortest surface path ─────────────────────────────────────────────

export interface CreepagePath {
  /** Straight-line distance between the copper (through air or across a slot). */
  clearance: number
  /** Nearest points in a straight line and the objects they are on. */
  near: [P, P]
  near_ids: [string, string]
  /** Shortest path along the surface; Infinity when none shorter than the limit exists. */
  creepage: number
  path: P[]
  ids: [string, string]
}

type Cand = { d: number; p: P; q: P; ip: string; iq: string }

function crosses(a: P, b: P, c: P, d: P): boolean {
  const o = (p: P, q: P, r: P) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  return o(c, d, a) * o(c, d, b) < 0 && o(a, b, c) * o(a, b, d) < 0
}

/**
 * Shortest path along the surface from copper A to copper B. limit: paths at
 * least this long are not looked for (DRC passes the required creepage).
 */
export function surfacePath(A: CuEdge[], B: CuEdge[], s: Surface, limit = Infinity): CreepagePath | undefined {
  if (!A.length || !B.length) return undefined
  const near = (E: CuEdge[], other: CuEdge[]) => {
    if (!Number.isFinite(limit)) return E
    const [x0, y0, x1, y1] = bbox(other)
    return E.filter((e) => Math.max(e.a.x, e.b.x) >= x0 - limit && Math.min(e.a.x, e.b.x) <= x1 + limit && Math.max(e.a.y, e.b.y) >= y0 - limit && Math.min(e.a.y, e.b.y) <= y1 + limit)
  }
  const An = near(A, B)
  const Bn = near(B, A)
  if (!An.length || !Bn.length) return undefined

  // Direct segments: a vertex of one set to the nearest point of an edge of the other.
  const cands: Cand[] = []
  let short: Cand | undefined
  for (const ea of An)
    for (const eb of Bn) {
      if (!short && crosses(ea.a, ea.b, eb.a, eb.b)) short = { d: 0, p: ea.a, q: ea.a, ip: ea.id, iq: eb.id }
      const x = distPS(ea.a, eb.a, eb.b)
      cands.push({ d: x.d, p: ea.a, q: x.foot, ip: ea.id, iq: eb.id })
      const y = distPS(eb.a, ea.a, ea.b)
      cands.push({ d: y.d, p: y.foot, q: eb.a, ip: ea.id, iq: eb.id })
    }
  cands.sort((u, v) => u.d - v.d)
  const first = short ?? cands[0]
  const base = { clearance: first.d, near: [first.p, first.q] as [P, P], near_ids: [first.ip, first.iq] as [string, string] }
  if (short || visible(first.p, first.q, s)) return { ...base, creepage: first.d, path: [first.p, first.q], ids: [first.ip, first.iq] }

  // Around obstacles: Dijkstra over the obstacle corners that could be on a short enough path.
  const toSet = (v: P, E: CuEdge[]) => {
    const list = E.map((e) => ({ ...distPS(v, e.a, e.b), id: e.id })).sort((u, w) => u.d - w.d)
    const lower = list[0]?.d ?? Infinity
    for (const c of list) {
      if (c.d >= limit) break
      if (visible(v, c.foot, s)) return { lower, ...c }
    }
    return { lower, d: Infinity, foot: v, id: '' }
  }
  // A corner can only be on a path shorter than limit when its straight distances to both sides add up to less.
  const nodes = s.nodes
    .filter((v) => {
      const da = Math.min(...An.map((e) => distPS(v, e.a, e.b).d))
      const db = Math.min(...Bn.map((e) => distPS(v, e.a, e.b).d))
      return da + db < limit
    })
    .map((v) => ({ v, a: toSet(v, An), b: toSet(v, Bn) }))
  const N = nodes.length
  const dist = nodes.map((n) => n.a.d)
  const prev = new Array<number>(N).fill(-1)
  const done = new Array<boolean>(N).fill(false)
  let best = { d: Infinity, last: -1 }
  for (;;) {
    let u = -1
    for (let i = 0; i < N; i++) if (!done[i] && Number.isFinite(dist[i]) && (u < 0 || dist[i] < dist[u])) u = i
    if (u < 0 || dist[u] >= Math.min(best.d, limit)) break
    done[u] = true
    const end = dist[u] + nodes[u].b.d
    if (end < best.d) best = { d: end, last: u }
    for (let w = 0; w < N; w++) {
      if (done[w]) continue
      const l = Math.hypot(nodes[w].v.x - nodes[u].v.x, nodes[w].v.y - nodes[u].v.y)
      if (dist[u] + l < dist[w] && dist[u] + l + nodes[w].b.lower < Math.min(best.d, limit) && visible(nodes[u].v, nodes[w].v, s)) {
        dist[w] = dist[u] + l
        prev[w] = u
      }
    }
  }
  let out: CreepagePath = { ...base, creepage: Infinity, path: [], ids: ['', ''] }
  if (best.last >= 0) {
    const chain: number[] = []
    for (let i = best.last; i >= 0; i = prev[i]) chain.unshift(i)
    const n0 = nodes[chain[0]]
    const n1 = nodes[best.last]
    out = { ...base, creepage: best.d, path: [n0.a.foot, ...chain.map((i) => nodes[i].v), n1.b.foot], ids: [n0.a.id, n1.b.id] }
  }
  // A straight segment that misses the obstacles can still beat the way around.
  const top = Math.min(out.creepage, limit)
  for (const c of cands) {
    if (c.d >= top) break
    if (visible(c.p, c.q, s)) return { ...base, creepage: c.d, path: [c.p, c.q], ids: [c.ip, c.iq] }
  }
  return out
}

// ── Repair hint ───────────────────────────────────────────────────────

const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * Where a 1 mm slot across the straight gap would make the surface path long
 * enough: grown until the measured path reaches need (or gives up).
 */
export function suggestSlot(b: ResolvedBoard, A: CuEdge[], B: CuEdge[], res: CreepagePath, need: number, holes: Poly[] = []): { from: [number, number]; to: [number, number]; creepage: number } | { reason: string } {
  const d = res.clearance
  if (d < 1.6) return { reason: `the copper is only ${d.toFixed(2)} mm apart: no room for a 1 mm slot with 0.3 mm copper-to-edge on each side; move the copper apart to at least ${need} mm (move_component, edit_copper)` }
  const [p, q] = res.near
  const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
  const u = { x: (q.x - p.x) / d, y: (q.y - p.y) / d }
  const t = { x: -u.y, y: u.x }
  // Copper near the gap, projected on the slot direction: the slot has to pass it.
  const pts = [...A, ...B].flatMap((e) => [e.a, e.b]).filter((v) => Math.abs((v.x - m.x) * u.x + (v.y - m.y) * u.y) < need)
  const proj = pts.map((v) => (v.x - m.x) * t.x + (v.y - m.y) * t.y)
  const lo = Math.min(0, ...proj)
  const hi = Math.max(0, ...proj)
  let h = Math.sqrt(Math.max(need * need - d * d, 0)) / 2 + 0.5
  for (let i = 0; i < 10; i++) {
    const from: [number, number] = [r2(m.x + t.x * (lo - h)), r2(m.y + t.y * (lo - h))]
    const to: [number, number] = [r2(m.x + t.x * (hi + h)), r2(m.y + t.y * (hi + h))]
    const s = boardSurface(b, [...holes, slotPoly(from, to, 1)])
    const got = surfacePath(A, B, s, need + 1)
    const c = got?.creepage ?? Infinity
    if (c >= need) return { from, to, creepage: c }
    h += Math.max(need - c, 0.5)
  }
  return { reason: `a slot across the gap would have to be very long; move the copper apart to at least ${need} mm instead` }
}

// ── DRC ───────────────────────────────────────────────────────────────

export interface CreepageViolation {
  rule: 'creepage'
  message: string
  at?: [number, number]
  objects: string[]
  measured?: number
  required?: number
  fix: string
}

/** Pairs of nets on an outer layer whose surface path is shorter than the creepage their classes ask for. */
export function creepageViolations(pcb: Pcb, b: ResolvedBoard, zones: ZoneFill[], drops: Teardrop[]): CreepageViolation[] {
  if (![...b.classes.values()].some((c) => c.creepage)) return []
  if (b.outline.length < 3) return []
  const out: CreepageViolation[] = []
  const nets = [...new Set([...pcb.nets.map((n) => n.name), ...pcb.tracks.map((t) => t.net), ...pcb.vias.map((v) => v.net), ...(pcb.zones ?? []).map((z) => z.net)])]
  const asking = nets.filter((n) => b.netClass.get(n)?.creepage)
  const surface = boardSurface(b)
  const errors = new Set<string>()
  const pt = (p: P): [number, number] => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]
  for (const layer of ['F.Cu', 'B.Cu']) {
    const cache = new Map<string, CuEdge[]>()
    const cu = (n: string) => cache.get(n) ?? (cache.set(n, netCopper(pcb, b, zones, drops, n, layer)), cache.get(n)!)
    const seen = new Set<string>()
    for (const na of asking)
      for (const nb of nets) {
        if (na === nb) continue
        const key = [na, nb].sort().join('|')
        if (seen.has(key)) continue
        seen.add(key)
        const need = creepageNeed(b.netClass.get(na), b.netClass.get(nb))
        if (!need) continue
        if (need.error) {
          if (!errors.has(need.error)) out.push({ rule: 'creepage', message: need.error, objects: [na, nb], fix: 'set_net_class with creepage in mm from your safety standard.' })
          errors.add(need.error)
          continue
        }
        const A = cu(na)
        const B = cu(nb)
        if (!A.length || !B.length || boxGap(A, B) >= need.mm) continue
        const res = surfacePath(A, B, surface, need.mm)
        if (!res || res.creepage >= need.mm - 0.005) continue
        const measured = res.creepage
        const slot = suggestSlot(b, A, B, res, need.mm)
        const around = Number.isFinite(measured) && measured > res.clearance + 1e-3
        out.push({
          rule: 'creepage',
          message: `${res.ids[0] || res.near_ids[0]} (${na}) and ${res.ids[1] || res.near_ids[1]} (${nb}) on ${layer}: the surface path is ${measured.toFixed(3)} mm${around ? ` (around a slot/cutout; ${res.clearance.toFixed(3)} mm straight)` : ''}; needs ${need.mm} mm creepage (${need.basis}). A human must verify creepage against the product's safety standard`,
          at: pt(res.near[0]),
          objects: [res.ids[0] || res.near_ids[0], res.ids[1] || res.near_ids[1]],
          measured,
          required: need.mm,
          fix: 'from' in slot
            ? `Move the copper apart, or mill a slot across the gap: add_isolation_slot { name: "iso_${na}_${nb}", from: [${slot.from.join(', ')}], to: [${slot.to.join(', ')}] } (1 mm wide; measured path with it ${slot.creepage.toFixed(2)} mm), then run_drc (copper_to_edge keeps copper 0.3 mm off the slot). The creepage query shows the path.`
            : `${slot.reason[0].toUpperCase()}${slot.reason.slice(1)}. The creepage query shows the path.`,
        })
      }
  }
  return out
}
