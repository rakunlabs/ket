// Origami: a convex sheet of paper folded step by step along straight lines.
// Every fold splits the layers it crosses, so the sheet ends as rigid facets,
// and each facet moves by a chain of rotations about world lines, one per
// step. The solver finds which layers move (what hangs together on the flap's
// side of the line, so the paper never tears), stacks the layers by their
// thickness and refuses folds that another layer blocks. Pure: no kernel.

import type { Doc, Expr, Feature } from './doc'
import { num } from './expr'
import type { BodyMotion, Curve } from './motion'
import { type V3, add3, cross3, dot3, mul3, norm3, round, sub3 } from './vec3'

type P2 = [number, number]
type Params = Map<string, number>
/** Row-major rotation and translation. */
export interface FoldPose {
  r: number[]
  t: V3
}
export type OrigamiFeature = Extract<Feature, { type: 'origami' }>

const EPS = 1e-6
/** Samples of the lift per step. */
const LIFT = 16
/** Air between stacked layers, as a share of the thickness. */
const GAP = 0.25
const MAX_FACETS = 200
const IDENTITY: FoldPose = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }

const turn = (r: number[], v: V3): V3 => [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]]
const at = (p: FoldPose, v: V3): V3 => add3(turn(p.r, v), p.t)
/** a after b. */
function after(a: FoldPose, b: FoldPose): FoldPose {
  const r: number[] = []
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a.r[i * 3] * b.r[j] + a.r[i * 3 + 1] * b.r[3 + j] + a.r[i * 3 + 2] * b.r[6 + j])
  return { r, t: at(a, b.t) }
}
function inverse(p: FoldPose): FoldPose {
  const r = [p.r[0], p.r[3], p.r[6], p.r[1], p.r[4], p.r[7], p.r[2], p.r[5], p.r[8]]
  return { r, t: mul3(turn(r, p.t), -1) }
}
function rotation(axis: V3, origin: V3, deg: number): FoldPose {
  const a = (deg * Math.PI) / 180
  // Exact at quarter turns, so flat layers stay exactly flat.
  const clean = (v: number) => (Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v)
  const c = clean(Math.cos(a))
  const s = clean(Math.sin(a))
  const [x, y, z] = axis
  const k = 1 - c
  const r = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k]
  return { r, t: sub3(origin, turn(r, origin)) }
}
const same = (a: FoldPose, b: FoldPose) => a.r.every((v, i) => Math.abs(v - b.r[i]) < 1e-6) && a.t.every((v, i) => Math.abs(v - b.t[i]) < 1e-5)

/** 0 at u = 0, 1 at u = 1, at rest at both ends. */
export function easeInOut(u: number): number {
  const x = Math.max(0, Math.min(1, u))
  return x * x * x * (x * (x * 6 - 15) + 10)
}

/** One rotation of a facet: value degrees about a world line while the progress runs from..to. */
interface Turn {
  axis: V3
  origin: V3
  value: number
  from: number
  to: number
}

interface Facet {
  /** Outline on the flat sheet, counter-clockwise. */
  poly: P2[]
  pose: FoldPose
  chain: Turn[]
}

export interface OrigamiCrease {
  /** 1-based step that made it. */
  step: number
  /** As seen on the front of the sheet. */
  kind: 'valley' | 'mountain'
  /** Ends on the flat sheet. */
  a: P2
  b: P2
}

export interface OrigamiStep {
  step: number
  caption?: string
  does: string
  /** The progress values it runs between. */
  from: number
  to: number
  moved: number
  /** Corners of the paper seen from above when the step is done, and its size: where the next fold can go. */
  corners: P2[]
  size: V3
}

export interface OrigamiState {
  thickness: number
  /** Progress: 0 flat, total finished. */
  at: number
  total: number
  facets: Facet[]
  lift: number[]
  steps: OrigamiStep[]
  creases: OrigamiCrease[]
}

function area(p: P2[]): number {
  let s = 0
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length]
    s += p[i][0] * q[1] - q[0] * p[i][1]
  }
  return s / 2
}

/** The part of a convex outline where side ≥ 0. */
function clip(p: P2[], side: (q: P2) => number): P2[] {
  const out: P2[] = []
  for (let i = 0; i < p.length; i++) {
    const a = p[i]
    const b = p[(i + 1) % p.length]
    const da = side(a)
    const db = side(b)
    if (da >= -EPS) out.push(a)
    if ((da > EPS && db < -EPS) || (da < -EPS && db > EPS)) {
      const f = da / (da - db)
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f])
    }
  }
  return out
}

/** Do two convex outlines share an area? */
function overlap(a: P2[], b: P2[]): boolean {
  const s = Math.sign(area(b)) || 1
  let p = a
  for (let i = 0; i < b.length && p.length > 2; i++) {
    const [x, y] = b[i]
    const [u, v] = b[(i + 1) % b.length]
    const l = Math.hypot(u - x, v - y) || 1
    p = clip(p, (q) => (s * ((u - x) * (q[1] - y) - (v - y) * (q[0] - x))) / l)
  }
  return p.length > 2 && Math.abs(area(p)) > 1e-3
}

/** The stretch of edge two facets share on the flat sheet. */
function sharedEdge(a: P2[], b: P2[]): [P2, P2] | undefined {
  for (let i = 0; i < a.length; i++) {
    const p = a[i]
    const q = a[(i + 1) % a.length]
    const l = Math.hypot(q[0] - p[0], q[1] - p[1])
    if (l < EPS) continue
    const d: P2 = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]
    const off = (v: P2) => Math.abs(d[0] * (v[1] - p[1]) - d[1] * (v[0] - p[0]))
    const along = (v: P2) => d[0] * (v[0] - p[0]) + d[1] * (v[1] - p[1])
    for (let j = 0; j < b.length; j++) {
      const u = b[j]
      const v = b[(j + 1) % b.length]
      if (off(u) > 1e-5 || off(v) > 1e-5) continue
      const lo = Math.max(0, Math.min(along(u), along(v)))
      const hi = Math.min(l, Math.max(along(u), along(v)))
      if (hi - lo > 1e-4) return [[p[0] + d[0] * lo, p[1] + d[1] * lo], [p[0] + d[0] * hi, p[1] + d[1] * hi]]
    }
  }
  return undefined
}

const isFlat = (p: FoldPose) => Math.abs(Math.abs(p.r[8]) - 1) < 1e-9
/** The outline from above. */
const seen = (poly: P2[], pose: FoldPose): P2[] => poly.map(([x, y]) => at(pose, [x, y, 0]).slice(0, 2) as P2)
const inside = (p: P2[], q: P2) => {
  const s = Math.sign(area(p)) || 1
  return p.every((a, i) => {
    const b = p[(i + 1) % p.length]
    return s * ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) >= -1e-6
  })
}

export function paperOutline(f: OrigamiFeature, params: Params): P2[] {
  const n = (e: Expr, what: string) => num(e, params, `${f.name}.paper.${what}`)
  if ('points' in f.paper) {
    const pts = f.paper.points.map((p, i) => [n(p[0], `points[${i}]`), n(p[1], `points[${i}]`)] as P2)
    if (area(pts) < 0) pts.reverse()
    const convex = pts.length > 2 && pts.every((a, i) => {
      const b = pts[(i + 1) % pts.length]
      const c = pts[(i + 2) % pts.length]
      return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > EPS
    })
    if (!convex) throw new Error('paper points must be a convex outline without points in line (a square, a rectangle, a triangle, a hexagon), in order')
    return pts
  }
  const w = n(f.paper.w, 'w')
  const h = n(f.paper.h, 'h')
  if (!(w > 0 && h > 0)) throw new Error('paper w and h must be > 0, mm (A4: 210 × 297)')
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
}

/** A fold that can be opened or closed further: who moved, about what, and where the still side was. */
interface Hinge {
  axis: V3
  origin: V3
  up: 1 | -1
  angle: number
  moving: Set<Facet>
  still: Map<Facet, FoldPose>
}

export function solveOrigami(f: OrigamiFeature, params: Params): OrigamiState {
  const thickness = num(f.thickness, params, `${f.name}.thickness`, 0.2)
  if (!(thickness > 0)) throw new Error('thickness must be > 0, mm')
  let facets: Facet[] = [{ poly: paperOutline(f, params), pose: IDENTITY, chain: [] }]
  const steps: OrigamiStep[] = []
  const creases: OrigamiCrease[] = []
  const hinges = new Map<number, Hinge>()
  let clock = 0
  let together = new Set<Facet>()

  const span = (x: Facet): [number, number] => {
    const a = x.pose.t[2]
    const b = at(x.pose, [0, 0, thickness])[2]
    return [Math.min(a, b), Math.max(a, b)]
  }
  /** A still layer in the way of the moving ones: over them when they go up, under them when they go down. */
  const blocked = (moving: Set<Facet>, up: 1 | -1) =>
    [...moving].some((m) => {
      if (!isFlat(m.pose)) return false
      const mz = span(m)[0]
      return facets.some((s) => !moving.has(s) && isFlat(s.pose) && up * (span(s)[0] - mz) > EPS && overlap(seen(m.poly, m.pose), seen(s.poly, s.pose)))
    })

  f.folds.forEach((step, index) => {
    const no = index + 1
    const fail = (m: string): never => {
      throw new Error(`fold ${no}${step.caption ? ` ("${step.caption}")` : ''}: ${m}`)
    }
    const n = (e: Expr | undefined, what: string, fb?: number) => num(e, params, `${f.name}.folds[${index}].${what}`, fb)
    const pt = (e: readonly [Expr, Expr], what: string): P2 => [n(e[0], `${what}[0]`), n(e[1], `${what}[1]`)]
    if (!step.with_previous) {
      clock++
      together = new Set()
    } else if (!index) fail('with_previous needs a step before it')
    const from = clock - 1
    const to = clock
    const move = (moving: Set<Facet>, axis: V3, origin: V3, value: number) => {
      for (const m of moving) {
        if (together.has(m)) fail('with_previous moves paper that the step before it also moves; make it a step of its own')
        m.pose = after(rotation(axis, origin, value), m.pose)
        m.chain.push({ axis, origin, value, from, to })
      }
      for (const m of moving) together.add(m)
    }

    let does: string
    let moved: number
    const kinds = [step.line, step.bring, step.unfold, step.turn].filter((x) => x !== undefined).length
    if (kinds !== 1) fail('give exactly one of line, bring, unfold or turn')

    if (step.turn) {
      const angle = n(step.turn.angle, 'turn.angle', 180)
      const all = facets.flatMap((x) => seen(x.poly, x.pose))
      const mid = (k: 0 | 1) => (Math.min(...all.map((p) => p[k])) + Math.max(...all.map((p) => p[k]))) / 2
      move(new Set(facets), { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }[step.turn.axis] as V3, [mid(0), mid(1), 0], angle)
      moved = facets.length
      does = `turn the paper ${round(angle, 2)}° about ${step.turn.axis}`
    } else if (step.unfold !== undefined) {
      const h = hinges.get(step.unfold) ?? fail(`unfold: step ${step.unfold} is not a fold before this one; folds are ${[...hinges.keys()].join(', ') || '(none yet)'}`)
      const angle = n(step.angle, 'angle', 0)
      if (angle < 0 || angle > 180) fail(`angle ${angle}: how far the fold stays closed, 0 (flat again) to 180`)
      // Where the crease is now: carried by the still side, which must still be one straight piece.
      let carried: FoldPose | undefined
      for (const [s, was] of h.still) {
        if (![...h.moving].some((m) => sharedEdge(m.poly, s.poly))) continue
        const c = after(s.pose, inverse(was))
        if (carried && !same(carried, c)) fail(`unfolding step ${step.unfold} would tear the paper: a later fold crosses its crease; unfold that one first`)
        carried = c
      }
      if (!carried) fail(`unfold: the crease of step ${step.unfold} is gone`)
      const axis = turn(carried!.r, h.axis)
      const value = h.up * (angle - h.angle)
      const up = (Math.sign(value * dot3(cross3(axis, sub3(centre(h.moving), at(carried!, h.origin))), [0, 0, 1])) || 1) as 1 | -1
      if (blocked(h.moving, up)) fail(`unfolding step ${step.unfold} is blocked: another layer lies over the flap; unfold that one first`)
      move(h.moving, axis, at(carried!, h.origin), value)
      h.angle = angle
      for (const s of h.still.keys()) h.still.set(s, s.pose)
      h.axis = axis
      h.origin = at(carried!, h.origin)
      moved = h.moving.size
      does = angle ? `open fold ${step.unfold} to ${round(angle, 2)}°` : `unfold step ${step.unfold}`
    } else {
      let a: P2
      let d: P2
      let flap: P2
      if (step.bring) {
        // The fold that puts one point on another runs through the middle between them.
        flap = pt(step.bring[0], 'bring[0]')
        const q = pt(step.bring[1], 'bring[1]')
        if (Math.hypot(q[0] - flap[0], q[1] - flap[1]) < 1e-3) fail('bring: the two points are the same')
        a = [(flap[0] + q[0]) / 2, (flap[1] + q[1]) / 2]
        d = [-(q[1] - flap[1]), q[0] - flap[0]]
      } else {
        a = pt(step.line![0], 'line[0]')
        const b = pt(step.line![1], 'line[1]')
        d = [b[0] - a[0], b[1] - a[1]]
        if (Math.hypot(...d) < 1e-3) fail('line: the two points are the same')
        if (!step.flap) fail('line needs flap: a point [x, y] on the paper that moves')
        flap = pt(step.flap!, 'flap')
      }
      const l = Math.hypot(...d)
      let nrm: P2 = [-d[1] / l, d[0] / l]
      const s0 = nrm[0] * (flap[0] - a[0]) + nrm[1] * (flap[1] - a[1])
      if (Math.abs(s0) < 1e-3) fail('flap lies on the fold line; give a point on the side that moves')
      if (s0 < 0) nrm = [-nrm[0], -nrm[1]]
      const side = (q: P2) => nrm[0] * (q[0] - a[0]) + nrm[1] * (q[1] - a[1])
      const onLine = (e: [P2, P2], pose: FoldPose) => seen(e, pose).every((q) => Math.abs(side(q)) < 1e-4)
      const angle = n(step.angle, 'angle', 180)
      if (!(angle > 0 && angle <= 180)) fail(`angle ${angle}: must be above 0 and at most 180 (180 folds flat)`)
      const up = step.direction === 'mountain' ? -1 : 1

      // The flap's side of every layer; standing layers go whole.
      const parts = facets.map((x) => {
        if (!isFlat(x.pose)) return { x, near: x.poly, far: [] as P2[], flat: false }
        const on = (q: P2) => side(seen([q], x.pose)[0])
        const keep = (raw: P2[]) => {
          const p = raw.filter((q, i) => Math.hypot(q[0] - raw[(i + 1) % raw.length][0], q[1] - raw[(i + 1) % raw.length][1]) > 1e-4)
          return p.length > 2 && Math.abs(area(p)) > 1e-3 ? p : []
        }
        return { x, near: keep(clip(x.poly, on)), far: keep(clip(x.poly, (q) => -on(q))), flat: true }
      })
      const under = parts.filter((p) => p.flat && p.near.length && inside(seen(p.near, p.x.pose), flap)).sort((p, q) => span(q.x)[0] - span(p.x)[0])
      if (!under.length) fail(`there is no flat paper at the flap [${flap.map((v) => round(v, 2)).join(', ')}]; the paper's corners are now ${cornersOf(facets).map((c) => `[${c.join(', ')}]`).join(' ')}`)
      const layers = step.layers ?? 'all'
      const queue = layers === 'top' ? [under[0]] : layers === 'bottom' ? [under[under.length - 1]] : [...under]
      const flood = new Set(queue)
      const lies = (p: (typeof parts)[number], q: (typeof parts)[number]) => p.flat && q.flat && overlap(seen(p.near, p.x.pose), seen(q.near, q.x.pose))
      for (;;) {
        while (queue.length) {
          const p = queue.pop()!
          for (const q of parts) {
            if (flood.has(q) || !q.near.length) continue
            const e = sharedEdge(p.near, q.near)
            // One layer of a crease that lies on the line can turn alone; with all layers it takes the other along.
            if (!e || (layers !== 'all' && onLine(e, p.x.pose))) continue
            flood.add(q)
            queue.push(q)
          }
        }
        // Layers held between two that move go with them.
        for (const q of parts) {
          if (flood.has(q) || !q.near.length || !q.flat) continue
          const touching = [...flood].filter((p) => lies(p, q)).map((p) => span(p.x)[0] - span(q.x)[0])
          if (touching.some((d) => d > 0) && touching.some((d) => d < 0)) queue.push(q)
        }
        if (!queue.length) break
        for (const q of queue) flood.add(q)
      }
      const moving = new Set<Facet>()
      const next: Facet[] = []
      for (const p of parts) {
        if (!flood.has(p)) next.push(p.x)
        else if (!p.far.length) {
          moving.add(p.x)
          next.push(p.x)
        } else {
          const cut: Facet = { poly: p.near, pose: p.x.pose, chain: [...p.x.chain] }
          p.x.poly = p.far
          // Earlier folds hold the new piece like the one it was cut from.
          for (const h of hinges.values()) {
            if (h.moving.has(p.x)) h.moving.add(cut)
            const was = h.still.get(p.x)
            if (was) h.still.set(cut, was)
          }
          if (together.has(p.x)) together.add(cut)
          moving.add(cut)
          next.push(p.x, cut)
        }
      }
      facets = next
      if (facets.length > MAX_FACETS) fail(`the paper is in more than ${MAX_FACETS} pieces; use fewer folds`)
      const still = facets.filter((x) => !moving.has(x))
      if (!still.length) fail('the line does not cross the paper there, so all of it would move; use turn to move the whole paper, or put the line across it')
      const line: [P2, P2][] = []
      for (const m of moving)
        for (const s of still) {
          const e = sharedEdge(m.poly, s.poly)
          if (!e) continue
          if (!isFlat(m.pose) || !onLine(e, m.pose)) fail('this would tear the paper: a flap that stands up is joined to both sides of the line; fold it flat first or move the line')
          line.push(e)
          creases.push({ step: no, kind: (up > 0) === (m.pose.r[8] > 0) ? 'valley' : 'mountain', a: e[0].map((v) => round(v)) as P2, b: e[1].map((v) => round(v)) as P2 })
        }
      if (blocked(moving, up)) fail(`another layer lies ${up > 0 ? 'over' : 'under'} the flap, so it cannot go ${up > 0 ? 'up' : 'down'}; use direction "${up > 0 ? 'mountain' : 'valley'}", layers "${up > 0 ? 'top' : 'bottom'}" or "all", or turn the paper over`)

      // The hinge sits just high enough that the flap lands on the layers there.
      const outer = (x: Facet) => (up > 0 ? span(x)[1] : -span(x)[0])
      const flatStill = still.filter((x) => isFlat(x.pose))
      let c = -Infinity
      for (const m of moving) {
        if (!isFlat(m.pose)) continue
        if (line.length && still.some((s) => sharedEdge(m.poly, s.poly))) c = Math.max(c, outer(m))
        const land = seen(m.poly, m.pose).map((q): P2 => [q[0] - 2 * side(q) * nrm[0], q[1] - 2 * side(q) * nrm[1]])
        for (const s of flatStill) if (overlap(land, seen(s.poly, s.pose))) c = Math.max(c, (outer(m) + outer(s) + GAP * thickness) / 2)
      }
      const axis: V3 = [nrm[1], -nrm[0], 0]
      const origin: V3 = [a[0], a[1], up * c]
      const was = new Map(still.map((s) => [s, s.pose] as const))
      move(moving, axis, origin, up * angle)
      hinges.set(no, { axis, origin, up, angle, moving, still: was })
      moved = moving.size
      does = `${up > 0 ? 'valley' : 'mountain'} fold ${round(angle, 2)}°, ${moved} of ${facets.length} pieces`
    }
    const zs = facets.flatMap((x) => heights(x.poly, x.pose, thickness))
    const box = facets.flatMap((x) => seen(x.poly, x.pose))
    const ext = (v: number[]) => round(Math.max(...v) - Math.min(...v), 2)
    steps.push({ step: no, ...(step.caption ? { caption: step.caption } : {}), does, from, to, moved, corners: cornersOf(facets), size: [ext(box.map((p) => p[0])), ext(box.map((p) => p[1])), ext(zs)] })
  })

  // The paper is held up while a flap swings under it, so it never dips below the table.
  const total = Math.max(1, clock)
  const lift: number[] = []
  for (let i = 0; i <= total * LIFT; i++) lift.push(round(-Math.min(...facets.flatMap((x) => heights(x.poly, poseOf(x.chain, i / LIFT), thickness))), 4))
  return { thickness, at: num(f.at, params, `${f.name}.at`, 0), total, facets, lift, steps, creases }
}

function centre(set: Set<Facet>): V3 {
  const all = [...set].flatMap((x) => x.poly.map(([u, v]) => at(x.pose, [u, v, 0])))
  return mul3(all.reduce(add3, [0, 0, 0] as V3), 1 / all.length)
}

function heights(poly: P2[], pose: FoldPose, thickness: number): number[] {
  return poly.flatMap(([x, y]) => [at(pose, [x, y, 0])[2], at(pose, [x, y, thickness])[2]])
}

function cornersOf(facets: Facet[]): P2[] {
  const out = new Map<string, P2>()
  for (const x of facets)
    for (const q of seen(x.poly, x.pose)) {
      const p: P2 = [round(q[0], 2), round(q[1], 2)]
      out.set(p.join(), p)
    }
  return [...out.values()]
}

function poseOf(chain: Turn[], v: number): FoldPose {
  let p = IDENTITY
  for (const m of chain) p = after(rotation(m.axis, m.origin, m.value * easeInOut((v - m.from) / (m.to - m.from))), p)
  return p
}

function liftAt(s: OrigamiState, v: number): number {
  const x = Math.max(0, Math.min(s.lift.length - 1, v * LIFT))
  const i = Math.min(s.lift.length - 2, Math.floor(x))
  return s.lift[i] + (s.lift[i + 1] - s.lift[i]) * (x - i)
}

/** Where a facet is at progress v (default as built). */
export function facetPose(s: OrigamiState, facet: number, v = s.at): FoldPose {
  const p = poseOf(s.facets[facet].chain, v)
  return { r: p.r, t: [p.t[0], p.t[1], p.t[2] + liftAt(s, v)] }
}

/** The origami a facet feature belongs to, solved; explains a facet that is no longer there. */
export function facetOf(doc: Doc, f: Extract<Feature, { type: 'origami_facet' }>, params: Params, solved?: Map<string, OrigamiState>): { state: OrigamiState; paper: OrigamiFeature; index: number } {
  const paper = doc.features.find((x) => x.name === f.of)
  if (!paper || paper.type !== 'origami') throw new Error(`"${f.of}" is not an origami; make it with the origami command`)
  const state = solved?.get(f.of) ?? solveOrigami(paper, params)
  solved?.set(f.of, state)
  if (f.facet > state.facets.length) throw new Error(`the folds of "${f.of}" now make ${state.facets.length} pieces, so piece ${f.facet} is gone; run origami again with replace: true to make the pieces anew`)
  return { state, paper, index: f.facet - 1 }
}

/**
 * The motion of a facet from its pose at base progress: the same rotations,
 * each about its line as the later ones have carried it there, then the lift.
 * rate: progress per unit of the driven parameter.
 */
export function facetMotion(s: OrigamiState, facet: number, body: string, rate: number): BodyMotion | undefined {
  const list: BodyMotion[] = []
  const make = (kind: 'rotate' | 'slide', axis: V3, origin: V3, curve: Curve): BodyMotion => ({ body, kind, axis, origin, rate: 0, curve, from: 'fold' })
  if (s.lift.some((v) => Math.abs(v - s.lift[0]) > 1e-6)) list.push(make('slide', [0, 0, 1], [0, 0, 0], { kind: 'samples', from: 0, step: 1 / LIFT, values: s.lift, rate, at: s.at }))
  let later: FoldPose = { r: IDENTITY.r, t: [0, 0, liftAt(s, s.at)] }
  const chain = s.facets[facet].chain
  for (let i = chain.length - 1; i >= 0; i--) {
    const m = chain[i]
    list.push(make('rotate', norm3(turn(later.r, m.axis)), at(later, m.origin), { kind: 'ease', from: m.from, to: m.to, value: m.value, rate, at: s.at }))
    later = after(later, rotation(m.axis, m.origin, m.value * easeInOut((s.at - m.from) / (m.to - m.from))))
  }
  // list runs from the last motion to the first: nest so the first is applied first.
  return list.reduce<BodyMotion | undefined>((then, m) => (then ? { ...m, then } : m), undefined)
}

/** Rotation of a pose as axis and degrees. */
export function axisAngle(r: number[]): { axis: V3; angle: number } {
  const angle = Math.acos(Math.max(-1, Math.min(1, (r[0] + r[4] + r[8] - 1) / 2)))
  if (angle < 1e-9) return { axis: [0, 0, 1], angle: 0 }
  let axis: V3 = [r[7] - r[5], r[2] - r[6], r[3] - r[1]]
  if (Math.PI - angle < 1e-5) {
    // Half a turn: the axis is the longest column of R + I.
    const cols: V3[] = [[r[0] + 1, r[3], r[6]], [r[1], r[4] + 1, r[7]], [r[2], r[5], r[8] + 1]]
    axis = cols.sort((a, b) => dot3(b, b) - dot3(a, a))[0]
  }
  return { axis: norm3(axis), angle: (angle * 180) / Math.PI }
}

/** Per-vertex colors: the back of the paper where a face looks out of the sheet's back, else the body color (-1). */
export function paperColors(normals: Float32Array, pose: FoldPose, back: string): Float32Array {
  const n: V3 = [pose.r[2], pose.r[5], pose.r[8]]
  const v = parseInt(back.slice(1), 16)
  const rgb = [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
  const out = new Float32Array(normals.length).fill(-1)
  for (let i = 0; i < normals.length; i += 3) if (normals[i] * n[0] + normals[i + 1] * n[1] + normals[i + 2] * n[2] < -0.5) out.set(rgb, i)
  return out
}
