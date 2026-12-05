// Sheet metal: a base plate from a rect or polygon outline with flanges bent
// up or down along its straight edges (and further bends on the flanges), and
// the flat pattern it is cut from. Pure geometry: the kernel builds the solid
// from the plan (kernel/sheetmetal.ts), export_flat unfolds it.
//
// Dimensions follow the outside mould line: the base outline is the outside of
// the part seen from above, and a flange length runs from the virtual sharp of
// the outside faces to the tip (for 90° flanges: the outside height). Each
// bend takes its outside setback OSSB = (R + T)·tan(θ/2) off both straight
// parts next to it and adds the bend allowance BA = θ·(R + K·T) to the flat.

import type { Expr, Feature, SheetFlange } from './doc'
import { num } from './expr'

export type P2 = [number, number]
export type V3 = [number, number, number]
type F = Extract<Feature, { type: 'sheet_metal' }>

export interface PlannedBend {
  angle: number
  direction: 'up' | 'down'
  R: number
  BA: number
  /** Outside setback and bend deduction (2·OSSB − BA), mm. */
  OSSB: number
  BD: number
  /** Where the bend zone starts and ends along the strip in the flat, from the edge's mould line. */
  flat_from: number
  flat_to: number
  /** Bend axis in the cross-section (s, z), the A-side start point's offset from it, and the turn sign (+1 up). */
  C: P2
  v0: P2
  sg: number
  /** Hem: a 180° fold back onto the leg before it, or a teardrop (past 180°, the leg back on the sheet). */
  hem?: HemKind
  /** Teardrop: clearance between the leg's tip and the sheet it returns to, mm. */
  tip_gap?: number
}

export type HemKind = 'closed' | 'open' | 'teardrop'

export interface PlannedSegment {
  /** Outside-mould-line length as given. */
  length: number
  /** Straight (flat) part between the bends. */
  flat: number
  /** A-side (the base's bottom face side) start point and direction in the cross-section (s outward, z up). */
  P: P2
  d: P2
  /** Where the straight part starts along the strip in the flat. */
  flat_from: number
  /** Range along the edge of this straight part's mid-plane when a closed corner extends it (default the chain's t0..t1). */
  t0?: number
  t1?: number
}

export type SectionOp = { kind: 'line'; to: P2 } | { kind: 'arc'; to: P2; mid: P2 }

export interface PlannedChain {
  edge: number
  label: string
  /** Edge start on the mould line, unit direction along it and outward normal (base plane). */
  a: P2
  e: P2
  o: P2
  /** Range of the strip along the edge from a. */
  t0: number
  t1: number
  /** Where the bend starts across the edge (−OSSB of the first bend). */
  s0: number
  bends: PlannedBend[]
  segments: PlannedSegment[]
  /** Closed cross-section outline in (s, z), from the A-side at s0. */
  start: P2
  ops: SectionOp[]
  /** Total strip length in the flat, from s0. */
  strip: number
}

export interface SheetPlan {
  name: string
  T: number
  K: number
  /** Base flat region rings (base plane, after setbacks), counter-clockwise. */
  base: P2[][]
  /** Relief slots cut into the base where a flange ends inside its edge. */
  reliefs: P2[][]
  chains: PlannedChain[]
  /** Closed corners: leg extensions up to the mitre, in plan (base XY) extruded over z. */
  corners: { ring: P2[]; z: [number, number] }[]
  /** Round corner reliefs: vertical holes through the corner where two bends meet. */
  cornerReliefs: { at: P2; r: number; z: [number, number] }[]
  warnings: string[]
  /** Rotation (row-major 3×3) and translation of the feature's placement. */
  rotation: number[]
  translation: V3
}

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]]
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]]
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k]
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1]
const rot = (v: P2, th: number): P2 => [v[0] * Math.cos(th) - v[1] * Math.sin(th), v[0] * Math.sin(th) + v[1] * Math.cos(th)]
const perp = (v: P2): P2 => [-v[1], v[0]]

export function ringArea(r: P2[]): number {
  let a = 0
  for (let i = 0; i < r.length; i++) {
    const [x0, y0] = r[i]
    const [x1, y1] = r[(i + 1) % r.length]
    a += x0 * y1 - x1 * y0
  }
  return a / 2
}

/** Drops repeated and collinear points and rings without area (Clipper and mesh sections leave them). */
export function cleanRings(rings: P2[][], tol = 1e-6): P2[][] {
  const out: P2[][] = []
  for (const ring of rings) {
    let r = ring.filter((p, i) => {
      const q = ring[(i + 1) % ring.length]
      return Math.hypot(p[0] - q[0], p[1] - q[1]) > tol
    })
    let changed = true
    while (changed && r.length >= 3) {
      changed = false
      for (let i = 0; i < r.length; i++) {
        const a = r[(i + r.length - 1) % r.length]
        const b = r[i]
        const c = r[(i + 1) % r.length]
        const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        const len = Math.hypot(c[0] - a[0], c[1] - a[1])
        if (Math.abs(cross) <= tol * Math.max(len, tol) || Math.hypot(b[0] - a[0], b[1] - a[1]) <= tol) {
          r = r.filter((_, j) => j !== i)
          changed = true
          break
        }
      }
    }
    if (r.length >= 3 && Math.abs(ringArea(r)) > 1e-6) out.push(r)
  }
  return out
}

/** Base outline corners from a rect or polygon profile. */
function outline(f: F, p: Map<string, number>): P2[] {
  const pr = f.profile
  const n = (e: Expr | undefined, w: string, fb?: number) => num(e, p, `${f.name}.profile.${w}`, fb)
  if (pr.kind === 'rect') {
    if (n(pr.r, 'r', 0)) throw new Error('a sheet metal base needs sharp corners (r 0): its edges carry the flanges; round free corners afterwards with fillet on the vertical edges')
    const w = n(pr.w, 'w')
    const h = n(pr.h, 'h')
    if (!(w > 0 && h > 0)) throw new Error(`profile w and h must be > 0 (got ${w} × ${h})`)
    const [cx, cy] = pr.center ? [n(pr.center[0], 'center[0]'), n(pr.center[1], 'center[1]')] : [0, 0]
    return [
      [cx - w / 2, cy - h / 2],
      [cx + w / 2, cy - h / 2],
      [cx + w / 2, cy + h / 2],
      [cx - w / 2, cy + h / 2],
    ]
  }
  if (pr.kind === 'polygon') {
    if (pr.points.length < 3) throw new Error('polygon needs at least 3 points')
    return pr.points.map((q, i) => [n(q[0], `points[${i}][0]`), n(q[1], `points[${i}][1]`)] as P2)
  }
  throw new Error(`profile kind "${pr.kind}" cannot be a sheet metal base: use rect (sharp corners) or polygon, whose straight edges carry the flanges`)
}

const SIDES: Record<string, P2> = { '+X': [1, 0], '-X': [-1, 0], '+Y': [0, 1], '-Y': [0, -1] }

/** The polygon edge a flange names: an index, or the side ("+X") its outward normal faces. */
function edgeIndex(edge: SheetFlange['edge'], normals: P2[], what: string): number {
  if (typeof edge === 'number') {
    if (!Number.isInteger(edge) || edge < 0 || edge >= normals.length) throw new Error(`${what}.edge ${edge}: the base has edges 0..${normals.length - 1} (edge i runs from point i to point i+1)`)
    return edge
  }
  const dir = SIDES[edge]
  if (!dir) throw new Error(`${what}.edge "${edge}": use +X, -X, +Y, -Y or an edge index`)
  const scores = normals.map((o) => dot(o, dir))
  const best = Math.max(...scores)
  const hits = scores.flatMap((s, i) => (s > best - 1e-6 ? [i] : []))
  if (best < 0.5) throw new Error(`${what}.edge "${edge}": no edge of the base faces ${edge}; use an edge index`)
  if (hits.length > 1) throw new Error(`${what}.edge "${edge}": edges ${hits.join(', ')} all face ${edge}; give the edge index instead`)
  return hits[0]
}

export function rotationMatrix(r: V3): number[] {
  const [ax, ay, az] = r.map((x) => (x * Math.PI) / 180)
  const Rx = [1, 0, 0, 0, Math.cos(ax), -Math.sin(ax), 0, Math.sin(ax), Math.cos(ax)]
  const Ry = [Math.cos(ay), 0, Math.sin(ay), 0, 1, 0, -Math.sin(ay), 0, Math.cos(ay)]
  const Rz = [Math.cos(az), -Math.sin(az), 0, Math.sin(az), Math.cos(az), 0, 0, 0, 1]
  const m = (A: number[], B: number[]) => Array.from({ length: 9 }, (_, k) => A[Math.floor(k / 3) * 3] * B[k % 3] + A[Math.floor(k / 3) * 3 + 1] * B[3 + (k % 3)] + A[Math.floor(k / 3) * 3 + 2] * B[6 + (k % 3)])
  return m(Rz, m(Ry, Rx))
}

export function toWorld(plan: SheetPlan, q: V3, direction = false): V3 {
  const R = plan.rotation
  const v: V3 = [R[0] * q[0] + R[1] * q[1] + R[2] * q[2], R[3] * q[0] + R[4] * q[1] + R[5] * q[2], R[6] * q[0] + R[7] * q[1] + R[8] * q[2]]
  return direction ? v : [v[0] + plan.translation[0], v[1] + plan.translation[1], v[2] + plan.translation[2]]
}

export function toLocal(plan: SheetPlan, q: V3): V3 {
  const R = plan.rotation
  const d: V3 = [q[0] - plan.translation[0], q[1] - plan.translation[1], q[2] - plan.translation[2]]
  return [R[0] * d[0] + R[3] * d[1] + R[6] * d[2], R[1] * d[0] + R[4] * d[1] + R[7] * d[2], R[2] * d[0] + R[5] * d[1] + R[8] * d[2]]
}

/** Resolves a sheet_metal feature into its base, bends and cross-sections. */
export function planSheetMetal(f: F, p: Map<string, number>): SheetPlan {
  const n = (e: Expr | undefined, w: string, fb?: number) => num(e, p, `${f.name}.${w}`, fb)
  const T = n(f.thickness, 'thickness')
  if (!(T > 0)) throw new Error('thickness must be > 0')
  const R0 = n(f.bend_radius, 'bend_radius', T)
  const K = n(f.k_factor, 'k_factor', 0.44)
  if (!(K >= 0 && K <= 0.5)) throw new Error(`k_factor ${K} must be between 0 and 0.5 (air bending steel/aluminium ≈ 0.33..0.45; 0.5 is the middle of the sheet)`)
  const gap = n(f.corner_gap, 'corner_gap', T / 2)
  if (gap < 0) throw new Error('corner_gap must be ≥ 0')
  const closed = f.corner === 'closed'
  const cr = f.corner_relief
  const roundR = cr === 'round' ? T : typeof cr === 'object' && cr.kind === 'round' ? n(cr.radius, 'corner_relief.radius', T) : 0
  if (typeof cr === 'object' && cr.kind === 'round' && !(roundR > 0)) throw new Error('corner_relief.radius must be > 0')
  const warnings: string[] = []

  const pts = outline(f, p)
  const sign = ringArea(pts) > 0 ? 1 : -1
  if (Math.abs(ringArea(pts)) < 1e-9) throw new Error('the base outline has no area')
  const N = pts.length
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % N]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 1e-9) throw new Error(`base points ${i} and ${(i + 1) % N} are the same`)
    const e: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
    return { a, b, e, len, o: mul([e[1], -e[0]], sign) as P2 }
  })

  // Per flanged edge: its bends, setbacks and cross-section.
  type Raw = { edge: number; label: string; fl: SheetFlange; segs: { length: number; angle: number; direction: 'up' | 'down'; R: number; hem?: HemKind; tipGap?: number; legFlat?: number }[] }
  const raws: Raw[] = []
  const used = new Map<number, string>()
  ;(f.flanges ?? []).forEach((fl, i) => {
    const what = `${f.name}.flanges[${i}]`
    const edge = edgeIndex(fl.edge, edges.map((x) => x.o), what)
    if (used.has(edge)) throw new Error(`${what}: edge ${edge} already has a flange (${used.get(edge)}); one flange per edge, chain further bends with then`)
    used.set(edge, what)
    const list = [fl, ...(fl.then ?? [])]
    const segs = list.map((s, j) => {
      const w = j ? `flanges[${i}].then[${j - 1}]` : `flanges[${i}]`
      const length = n(s.length, `${w}.length`)
      if (!(length > 0)) throw new Error(`${f.name}.${w}.length must be > 0`)
      if (s.hem) {
        const h = typeof s.hem === 'string' ? { kind: s.hem } : s.hem
        if (h.kind === 'teardrop') {
          if (s.angle !== undefined) throw new Error(`${f.name}.${w}: a teardrop's angle follows from length, radius and gap (the leg comes back to the sheet); leave angle out`)
          if (j < list.length - 1) throw new Error(`${f.name}.${w}: a teardrop hem ends the flange (its leg returns onto the sheet); remove the bends after it`)
          const Rt = n('radius' in h ? h.radius : undefined, `${w}.hem.radius`, T)
          if (!(Rt > 0)) throw new Error(`${f.name}.${w}.hem.radius must be > 0 (inside radius of the round end; default T)`)
          const g = n('gap' in h ? h.gap : undefined, `${w}.hem.gap`, T / 10)
          if (!(g > 0)) throw new Error(`${f.name}.${w}.hem.gap must be > 0 (the tip's clearance to the sheet; the model needs it, the shop closes it)`)
          const td = teardrop(length, Rt, T, g)
          if (!td) throw new Error(`${f.name}.${w}: length ${length} is too short for a teardrop with radius ${Rt} and gap ${g}: it needs more than 2·R + T = ${(2 * Rt + T).toFixed(2)} mm (the round end alone), about ${(teardropLength(Math.PI / 6, Rt, T, g) ?? 0).toFixed(2)} mm for a 210° teardrop; lengthen it, make radius smaller, or use hem "closed" / "open"`)
          return { length, angle: 180 + td.phi, direction: s.direction ?? 'up', R: Rt, hem: 'teardrop' as const, tipGap: g, legFlat: td.leg }
        }
        if (s.angle !== undefined && n(s.angle, `${w}.angle`) !== 180) throw new Error(`${f.name}.${w}: a hem is a 180° fold; leave angle out (hem "teardrop" bends past 180°)`)
        let R: number
        if (h.kind === 'open') {
          if ('radius' in h && h.radius !== undefined) throw new Error(`${f.name}.${w}.hem: an open hem takes gap (the space between the legs), not radius`)
          const g = n('gap' in h ? h.gap : undefined, `${w}.hem.gap`, T)
          if (!(g > 0)) throw new Error(`${f.name}.${w}.hem.gap must be > 0 (a closed hem has no gap: use hem "closed")`)
          R = g / 2
        } else {
          if ('gap' in h && h.gap !== undefined) throw new Error(`${f.name}.${w}.hem: a closed hem has no gap; give radius, or use kind "open" with gap`)
          R = n('radius' in h ? h.radius : undefined, `${w}.hem.radius`, T / 2)
          if (!(R > 0)) throw new Error(`${f.name}.${w}.hem.radius must be > 0 (the model needs a fold; the press flattens it shut)`)
        }
        return { length, angle: 180, direction: s.direction ?? 'up', R, hem: h.kind as HemKind }
      }
      const angle = n(s.angle, `${w}.angle`, 90)
      if (!(angle > 0 && angle < 180)) throw new Error(`${f.name}.${w}.angle ${angle}: a bend is between 0 and 180 degrees (90 for a right angle); for a 180° fold use hem: "closed" or "open"`)
      const R = n(s.bend_radius, `${w}.bend_radius`, R0)
      if (!(R >= 0)) throw new Error(`${f.name}.${w}.bend_radius must be ≥ 0`)
      return { length, angle, direction: s.direction ?? 'up', R }
    })
    raws.push({ edge, label: typeof fl.edge === 'number' ? `edge ${fl.edge}` : fl.edge, fl, segs })
  })
  // A hem's outside "sharp" is at infinity: its legs are measured to the outside of the fold, R + T from the axis.
  const ossb = (s: { angle: number; R: number; hem?: string }) => (s.hem ? s.R + T : (s.R + T) * Math.tan((s.angle * Math.PI) / 360))
  const setback = edges.map((_, i) => {
    const r = raws.find((x) => x.edge === i)
    return r ? ossb(r.segs[0]) : 0
  })

  // Base: every flanged edge moves in by its setback; corners where the moved lines meet.
  const base0: P2[] = edges.map((cur, i) => {
    const prev = edges[(i + N - 1) % N]
    const pa = add(prev.a, mul(prev.o, -setback[(i + N - 1) % N]))
    const ca = add(cur.a, mul(cur.o, -setback[i]))
    const den = prev.e[0] * cur.e[1] - prev.e[1] * cur.e[0]
    if (Math.abs(den) < 1e-9) {
      if (Math.abs(setback[i] - setback[(i + N - 1) % N]) > 1e-9) throw new Error(`base edges ${(i + N - 1) % N} and ${i} are in line but only one has a flange; merge them into one edge`)
      return ca
    }
    const d = sub(ca, pa)
    const t = (d[0] * cur.e[1] - d[1] * cur.e[0]) / den
    return add(pa, mul(prev.e, t))
  })
  if (ringArea(base0) * sign <= 1e-9) throw new Error('the flanges\' bend setbacks leave no base: make the base larger, the bend radius smaller or the angle smaller')

  const chains: PlannedChain[] = []
  const reliefs: P2[][] = []
  for (const r of raws) {
    const ed = edges[r.edge]
    const what = `${f.name} flange on ${r.label}`
    const prevFlanged = used.has((r.edge + N - 1) % N)
    const nextFlanged = used.has((r.edge + 1) % N)
    const inset = n(r.fl.inset, `flange ${r.label}.inset`, 0)
    if (inset < 0) throw new Error(`${what}: inset must be ≥ 0`)
    const v0 = base0[r.edge]
    const v1 = base0[(r.edge + 1) % N]
    const t0 = dot(sub(v0, ed.a), ed.e) + (prevFlanged ? gap : 0) + inset
    const t1 = dot(sub(v1, ed.a), ed.e) - (nextFlanged ? gap : 0) - inset
    if (!(t1 - t0 > 1e-6)) throw new Error(`${what}: nothing is left of the edge after the corner gaps and inset (${(t1 - t0).toFixed(2)} mm); make the inset or corner_gap smaller`)
    // Bends and straight parts: each straight part loses the setbacks of the bends at its ends.
    const bends: PlannedBend[] = []
    const segments: PlannedSegment[] = []
    let P: P2 = [-setback[r.edge], 0]
    let d: P2 = [1, 0]
    const start = P
    const aOps: SectionOp[] = []
    const bPts: P2[] = [add(P, mul(perp(d), T))]
    const bOps: SectionOp[] = []
    let sFlat = -setback[r.edge]
    r.segs.forEach((s, j) => {
      const th = (s.angle * Math.PI) / 180
      const BA = th * (s.R + K * T)
      const OS = ossb(s)
      const next = r.segs[j + 1]
      const flat = s.legFlat ?? s.length - OS - (next ? ossb(next) : 0)
      const label = j ? `${what}, bend ${j + 1}` : what
      if (flat < -1e-9) throw new Error(`${label}: length ${s.length} is shorter than its bend setbacks (${(s.length - flat).toFixed(2)} mm); make it at least that long, or the bend radius smaller`)
      if (s.hem === 'closed') warnings.push(`${label}: closed hem modelled with inside radius ${s.R} (legs ${2 * s.R} mm apart); the shop flattens it shut, the flat uses BA with R = ${s.R}: confirm their hem allowance`)
      if (s.hem === 'teardrop' && j > 0) {
        const phi = ((s.angle - 180) * Math.PI) / 180
        const back = (s.R + T) * Math.sin(phi) + flat * Math.cos(phi)
        const before = segments[j - 1].flat
        if (back > before + 1e-6) throw new Error(`${label}: the teardrop's leg reaches ${back.toFixed(2)} mm back along the leg before it, which is only ${before.toFixed(2)} mm straight: it would land on the bend before; lengthen that leg (its length) by ${(back - before).toFixed(2)} mm or shorten the teardrop`)
      }
      if (s.hem === 'teardrop') warnings.push(`${label}: teardrop hem ${(s.angle).toFixed(1)}° (180° + ${(s.angle - 180).toFixed(1)}°), inside radius ${s.R}, tip ${s.tipGap} mm off the sheet; the flat uses BA = ${(s.angle).toFixed(1)}° × (R + K·T): confirm the shop's teardrop allowance (it is bent in two hits: acute bend, then closed onto a spacer)`)
      if (s.R < T - 1e-9 && !s.hem) warnings.push(`${label}: bend radius ${s.R} is under the thickness ${T}: mild steel and 5052 aluminium need R ≥ T (6061-T6 2-3·T) or they crack on the outside`)
      const minLen = 2.5 * T + s.R
      if (s.length < minLen - 1e-9) warnings.push(`${label}: ${s.length} mm is shorter than a press brake holds (about 2.5·T + R = ${minLen.toFixed(1)} mm); lengthen it or ask the shop for their die`)
      const up = s.direction === 'up'
      const nrm = perp(d)
      const sg = up ? 1 : -1
      const C = up ? add(P, mul(nrm, T + s.R)) : add(P, mul(nrm, -s.R))
      const turn = (q: P2, a: number) => add(C, rot(sub(q, C), a))
      const PB = add(P, mul(nrm, T))
      aOps.push({ kind: 'arc', to: turn(P, sg * th), mid: turn(P, (sg * th) / 2) })
      bOps.push({ kind: 'arc', to: turn(PB, sg * th), mid: turn(PB, (sg * th) / 2) })
      bPts.push(turn(PB, sg * th))
      bends.push({ angle: s.angle, direction: s.direction, R: s.R, BA, OSSB: OS, BD: 2 * OS - BA, flat_from: sFlat, flat_to: sFlat + BA, C, v0: sub(P, C), sg, ...(s.hem ? { hem: s.hem } : {}), ...(s.tipGap !== undefined ? { tip_gap: s.tipGap } : {}) })
      sFlat += BA
      P = turn(P, sg * th)
      d = rot(d, sg * th)
      segments.push({ length: s.length, flat: Math.max(flat, 0), P, d, flat_from: sFlat })
      if (flat > 1e-9) {
        P = add(P, mul(d, flat))
        aOps.push({ kind: 'line', to: P })
        const pb = add(P, mul(perp(d), T))
        bOps.push({ kind: 'line', to: pb })
        bPts.push(pb)
        sFlat += flat
      }
    })
    // Outline: along the A side to the tip, across it, back along the B side.
    const ops: SectionOp[] = [...aOps, { kind: 'line', to: bPts[bPts.length - 1] }]
    for (let k = bOps.length - 1; k >= 0; k--) {
      const op = bOps[k]
      ops.push(op.kind === 'arc' ? { kind: 'arc', to: bPts[k], mid: op.mid } : { kind: 'line', to: bPts[k] })
    }
    chains.push({ edge: r.edge, label: r.label, a: ed.a, e: ed.e, o: ed.o, t0, t1, s0: -setback[r.edge], bends, segments, start, ops, strip: sFlat + setback[r.edge] })

    // Reliefs where the strip ends inside the base edge: a slot into the base so the bend does not tear it.
    if (r.fl.relief !== false) {
      const rw = typeof r.fl.relief === 'object' && r.fl.relief.width !== undefined ? n(r.fl.relief.width, `flange ${r.label}.relief.width`) : T
      const rd = typeof r.fl.relief === 'object' && r.fl.relief.depth !== undefined ? n(r.fl.relief.depth, `flange ${r.label}.relief.depth`) : r.segs[0].R + T
      if (!(rw > 0 && rd > 0)) throw new Error(`${what}: relief width and depth must be > 0 (or relief: false)`)
      const s0 = -setback[r.edge]
      const box = (ta: number, tb: number): P2[] => [
        add(ed.a, add(mul(ed.e, ta), mul(ed.o, s0 - rd))),
        add(ed.a, add(mul(ed.e, tb), mul(ed.o, s0 - rd))),
        add(ed.a, add(mul(ed.e, tb), mul(ed.o, s0 + 1))),
        add(ed.a, add(mul(ed.e, ta), mul(ed.o, s0 + 1))),
      ]
      const e0 = dot(sub(v0, ed.a), ed.e)
      const e1 = dot(sub(v1, ed.a), ed.e)
      if (t0 > e0 + 1e-6) reliefs.push(box(t0 - Math.min(rw, t0 - e0), t0))
      if (t1 < e1 - 1e-6) reliefs.push(box(t1, t1 + Math.min(rw, e1 - t1)))
    }
  }

  // Flange-flange corners: closed (legs extended to a mitre, corner_gap apart) and round reliefs.
  const corners: SheetPlan['corners'] = []
  const cornerReliefs: SheetPlan['cornerReliefs'] = []
  const firstZ = (c: PlannedChain): [number, number] => (c.bends[0].direction === 'up' ? [0, c.bends[0].OSSB] : [T - c.bends[0].OSSB, T])
  for (const c of chains) {
    const next = chains.find((x) => x.edge === (c.edge + 1) % N)
    if (!next) continue
    const where = `the corner between the flanges on ${c.label} and ${next.label}`
    const ei = edges[c.edge]
    const ej = edges[next.edge]
    const turn = (ei.e[0] * ej.e[1] - ei.e[1] * ej.e[0]) * sign
    if (roundR > 0) {
      const z1 = firstZ(c)
      const z2 = firstZ(next)
      cornerReliefs.push({ at: base0[next.edge], r: roundR, z: [Math.min(z1[0], z2[0]), Math.max(z1[1], z2[1])] })
    }
    if (!closed) continue
    if (turn <= 1e-9) throw new Error(`${f.name}: ${where} is not convex; a closed corner needs the outline to turn outward there (use corner "open")`)
    const raw = (x: PlannedChain) => raws.find((r) => r.edge === x.edge)!
    for (const x of [c, next]) {
      const s0 = raw(x).segs[0]
      if (s0.hem || Math.abs(s0.angle - 90) > 1e-6) throw new Error(`${f.name}: ${where}: a closed corner needs 90° first bends on both flanges (the legs meet at a mitre); use corner "open" or 90° flanges`)
      if (n(raw(x).fl.inset, 'inset', 0) > 0) throw new Error(`${f.name}: ${where}: an inset flange does not reach the corner; use corner "open"`)
      if (x.segments[0].flat < 1e-6) throw new Error(`${f.name}: ${where}: the flange on ${x.label} has no straight leg to close the corner with`)
    }
    if (raw(c).segs[0].direction !== raw(next).segs[0].direction) throw new Error(`${f.name}: ${where}: one flange goes up and the other down, so they do not meet; use corner "open"`)
    // Mitre: through the outside corner V and the inside corner (both faces offset by T), moved gap/2 to each side.
    const V = pts[(c.edge + 1) % N]
    const inner = (o1: P2, o2: P2, e1: P2, e2: P2): P2 => {
      const A1 = add(V, mul(o1, -T))
      const A2 = add(V, mul(o2, -T))
      const den = e1[0] * e2[1] - e1[1] * e2[0]
      const t = ((A2[0] - A1[0]) * e2[1] - (A2[1] - A1[1]) * e2[0]) / den
      return add(A1, mul(e1, t))
    }
    const Vin = inner(ei.o, ej.o, ei.e, ej.e)
    const md = sub(V, Vin)
    const ml = Math.hypot(md[0], md[1])
    const mn: P2 = [-md[1] / ml, md[0] / ml]
    // Line–line: point a + e·t on the mitre moved by off along mn.
    const hit = (a: P2, e: P2, off: number): number => {
      const Q = add(Vin, mul(mn, off))
      return dot(sub(Q, a), mn) / dot(e, mn)
    }
    for (const [x, ed, end] of [[c, ei, 'end'], [next, ej, 'start']] as const) {
      // mn points to one side of the mitre: the side of this chain's base edge.
      const side = dot(sub(add(ed.a, mul(ed.e, end === 'end' ? 0 : ed.len)), Vin), mn) > 0 ? 1 : -1
      const off = (side * gap) / 2
      const tOut = hit(ed.a, ed.e, off)
      const aIn = add(ed.a, mul(ed.o, -T))
      const tIn = hit(aIn, ed.e, off)
      const aMid = add(ed.a, mul(ed.o, -T / 2))
      const tMid = hit(aMid, ed.e, off)
      const tStart = end === 'end' ? x.t1 : x.t0
      const pt = (a: P2, t: number) => add(a, mul(ed.e, t))
      const ring = [pt(ed.a, tStart), pt(ed.a, tOut), pt(aIn, tIn), pt(aIn, tStart)]
      const sg = x.segments[0]
      const zA = sg.P[1]
      const zB = sg.P[1] + sg.d[1] * sg.flat
      corners.push({ ring: ringArea(ring) < 0 ? ring.reverse() : ring, z: [Math.min(zA, zB), Math.max(zA, zB)] })
      if (end === 'end') sg.t1 = tMid
      else sg.t0 = tMid
    }
  }

  const ccw = (r: P2[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
  const plan: SheetPlan = {
    name: f.name,
    T,
    K,
    base: [ccw(base0)],
    reliefs: reliefs.map(ccw),
    chains,
    corners,
    cornerReliefs,
    warnings,
    rotation: rotationMatrix([n(f.rotate?.[0], 'rotate[0]', 0), n(f.rotate?.[1], 'rotate[1]', 0), n(f.rotate?.[2], 'rotate[2]', 0)]),
    translation: [n(f.translate?.[0], 'translate[0]', 0), n(f.translate?.[1], 'translate[1]', 0), n(f.translate?.[2], 'translate[2]', 0)],
  }
  return plan
}

/** A point of a chain's cross-section (s, z) at t along the edge, in the base's local 3D frame. */
export function chainPoint(c: PlannedChain, s: number, z: number, t: number): V3 {
  return [c.a[0] + c.o[0] * s + c.e[0] * t, c.a[1] + c.o[1] * s + c.e[1] * t, z]
}

/** A flat region of the folded part: where its A-side face lies and how it maps into the flat. */
export interface FlatRegion {
  label: string
  /** A-side plane in local 3D: a point and the normal out of the A side. */
  origin: V3
  normal: V3
  /** In-plane direction along the bend edge. */
  along: V3
  /** Local 3D → flat: flat = map(q). */
  map: (q: V3) => P2
  /** The region in the flat, as planned (no cuts). */
  rings: P2[][]
}

export function flatRegions(plan: SheetPlan, withReliefs: P2[][]): FlatRegion[] {
  const out: FlatRegion[] = [{ label: 'base', origin: [0, 0, 0], normal: [0, 0, -1], along: [0, 1, 0], map: (q) => [q[0], q[1]], rings: withReliefs }]
  for (const c of plan.chains) {
    c.segments.forEach((sg, j) => {
      if (sg.flat < 1e-6) return
      const origin = chainPoint(c, sg.P[0], sg.P[1], 0)
      const d3: V3 = [c.o[0] * sg.d[0], c.o[1] * sg.d[0], sg.d[1]]
      const nA: P2 = mul(perp(sg.d), -1)
      const normal: V3 = [c.o[0] * nA[0], c.o[1] * nA[0], nA[1]]
      const e3: V3 = [c.e[0], c.e[1], 0]
      const map = (q: V3): P2 => {
        const r: V3 = [q[0] - origin[0], q[1] - origin[1], q[2] - origin[2]]
        const u = r[0] * d3[0] + r[1] * d3[1] + r[2] * d3[2]
        const w = r[0] * e3[0] + r[1] * e3[1]
        return add(c.a, add(mul(c.o, sg.flat_from + u), mul(c.e, w)))
      }
      out.push({ label: `${c.label} flat ${j + 1}`, origin, normal, along: e3, map, rings: [stripRect(c, sg.flat_from, sg.flat_from + sg.flat, sg.t0, sg.t1)] })
    })
  }
  return out
}

/** The rectangle of a chain's strip between two positions across the edge, in the flat. */
export function stripRect(c: PlannedChain, from: number, to: number, t0 = c.t0, t1 = c.t1): P2[] {
  const p = (t: number, s: number) => add(c.a, add(mul(c.e, t), mul(c.o, s)))
  const r = [p(t0, from), p(t1, from), p(t1, to), p(t0, to)]
  return ringArea(r) < 0 ? r.reverse() : r
}

/**
 * Teardrop hem: a fold of 180° + φ with inside radius R whose straight leg
 * comes back toward the sheet it started from and stops gap g short of it.
 * In the frame of the leg before it (bend start on the A side at the origin,
 * sheet 0 ≤ y ≤ T, fold up), the leg's inside tip is at height T + g when
 * its straight part is t = (R·(1 + cos φ) − g) / sin φ long; the outside reach
 * from the fold's outside to the tip is (R + T)·(1 + sin φ) + t·cos φ.
 */
export function teardropLength(phi: number, R: number, T: number, g: number): number | undefined {
  const t = (R * (1 + Math.cos(phi)) - g) / Math.sin(phi)
  if (!(t >= 0)) return undefined
  return (R + T) * (1 + Math.sin(phi)) + t * Math.cos(phi)
}

/** The teardrop for an outside reach L: φ past 180° (rad, 0 < φ ≤ 90°) and the straight leg; undefined when L is too short. */
export function teardrop(L: number, R: number, T: number, g: number): { phi: number; leg: number } | undefined {
  // The reach falls as φ grows (long legs come back flat); past its smallest value the leg would only fold steeper and longer again.
  let best = Infinity
  let top = 0
  for (let i = 1; i <= 180; i++) {
    const v = teardropLength((i * Math.PI) / 360, R, T, g)
    if (v === undefined) break
    if (v < best) [best, top] = [v, (i * Math.PI) / 360]
  }
  if (!(top > 0) || L < best - 1e-9) return undefined
  let lo = 1e-6
  let hi = top
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2
    if (teardropLength(mid, R, T, g)! > L) lo = mid
    else hi = mid
  }
  const phi = (lo + hi) / 2
  return { phi: (phi * 180) / Math.PI, leg: (R * (1 + Math.cos(phi)) - g) / Math.sin(phi) }
}

/** Folded volume of the planned part (no cuts), mm³. */
export function plannedVolume(plan: SheetPlan, baseRings: P2[][]): number {
  const T = plan.T
  let v = baseRings.reduce((s, r) => s + ringArea(r), 0) * T
  for (const c of plan.chains) {
    const w = c.t1 - c.t0
    for (const b of c.bends) v += ((b.angle * Math.PI) / 180) * w * T * (b.R + T / 2)
    for (const s of c.segments) v += s.flat * w * T
  }
  for (const k of plan.corners) v += Math.abs(ringArea(k.ring)) * (k.z[1] - k.z[0])
  return v
}
