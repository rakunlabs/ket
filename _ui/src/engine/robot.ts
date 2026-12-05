// Legged robots, pure math (no kernel): forward and inverse kinematics of a
// serial chain of revolute joint mates, leg workspaces, gait foot paths and
// joint tables, support polygons with their static stability margin, how
// the weight splits over the feet, and the static torque at each joint.
//
// A chain is a list of revolute joints as built: hinge origin and axis in
// world coordinates and the angle the model was built at. Turning joint i
// by δ turns everything after it about its axis (as moved by the joints
// before it), so a point p on the last link goes to
// T1(δ1)·T2(δ2)···Tn(δn)·p, each T a turn about the built axis.

import { type V3, add3, cross3, dot3, mul3, norm3, sub3 } from './vec3'

export interface ChainJoint {
  /** The mated body whose revolute mate this is. */
  name: string
  origin: V3
  axis: V3
  /** Angle as built, degrees. */
  angle0: number
  /** Absolute [min, max] of the mate angle, degrees. */
  limits?: [number, number]
}

const D2R = Math.PI / 180

/** Turns v about a unit axis through origin by a (radians). */
function turn(v: V3, origin: V3, axis: V3, a: number): V3 {
  const p = sub3(v, origin)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const k = axis
  const r = add3(add3(mul3(p, c), mul3(cross3(k, p), s)), mul3(k, dot3(k, p) * (1 - c)))
  return add3(r, origin)
}

/** Where a point of the last link goes with the joints at angles (absolute, degrees). */
export function forward(chain: ChainJoint[], angles: number[], p: V3): V3 {
  let q = p
  for (let i = chain.length - 1; i >= 0; i--) q = turn(q, chain[i].origin, norm3(chain[i].axis), (angles[i] - chain[i].angle0) * D2R)
  return q
}

/** Joint origins and axes after the joints before each one have turned (world). */
export function jointFrames(chain: ChainJoint[], angles: number[]): { origin: V3; axis: V3 }[] {
  return chain.map((j, i) => {
    let o = j.origin
    let a = add3(j.origin, norm3(j.axis))
    for (let k = i - 1; k >= 0; k--) {
      const d = (angles[k] - chain[k].angle0) * D2R
      o = turn(o, chain[k].origin, norm3(chain[k].axis), d)
      a = turn(a, chain[k].origin, norm3(chain[k].axis), d)
    }
    return { origin: o, axis: norm3(sub3(a, o)) }
  })
}

const clampTo = (v: number, l?: [number, number]) => (l ? Math.min(l[1], Math.max(l[0], v)) : v)

export interface IkResult {
  angles: number[]
  /** Distance from the reached point to the target, mm. */
  error: number
  reached: V3
  reachable: boolean
  /** Joints within 0.5° of a limit. */
  at_limit: string[]
  iterations: number
}

export interface IkOptions {
  /** Start angles (absolute degrees); default as built. */
  seed?: number[]
  /** Accept within this many mm (default 0.1). */
  tolerance?: number
  maxIter?: number
  /** Try other starts (limit middles, flipped knees) when the first does not converge (default true). */
  restarts?: boolean
}

/** Damped least squares on the joint angles, clamped to the mate limits. */
function dls(chain: ChainJoint[], p: V3, target: V3, seed: number[], tol: number, maxIter: number): { angles: number[]; error: number; iterations: number } {
  const n = chain.length
  let th = seed.map((v, i) => clampTo(v, chain[i].limits))
  let lambda = 1
  let cur = forward(chain, th, p)
  let err = Math.hypot(...sub3(target, cur))
  let it = 0
  for (; it < maxIter && err > tol * 0.05; it++) {
    const fr = jointFrames(chain, th)
    // J columns: d(point)/d(angle in degrees).
    const J = fr.map((f, i) => {
      const col = mul3(cross3(f.axis, sub3(cur, f.origin)), D2R)
      // A joint pinned at a limit that the step would push further does not move.
      void i
      return col
    })
    const e = sub3(target, cur)
    // (JᵀJ + λ²I) dθ = Jᵀ e
    const A: number[][] = []
    const b: number[] = []
    for (let i = 0; i < n; i++) {
      A.push([])
      for (let k = 0; k < n; k++) A[i].push(dot3(J[i], J[k]) + (i === k ? lambda * lambda : 0))
      b.push(dot3(J[i], e))
    }
    const d = solve(A, b)
    if (!d) break
    // Keep steps moderate so the linearisation holds.
    const big = Math.max(...d.map(Math.abs))
    const s = big > 20 ? 20 / big : 1
    const next = th.map((v, i) => clampTo(v + d[i] * s, chain[i].limits))
    const np = forward(chain, next, p)
    const ne = Math.hypot(...sub3(target, np))
    if (ne < err) {
      th = next
      cur = np
      err = ne
      lambda = Math.max(lambda * 0.5, 1e-4)
    } else {
      lambda *= 4
      if (lambda > 1e6) break
    }
  }
  return { angles: th, error: err, iterations: it }
}

function solve(A: number[][], b: number[]): number[] | undefined {
  const n = b.length
  const M = A.map((r, i) => [...r, b[i]])
  for (let c = 0; c < n; c++) {
    let piv = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r
    if (Math.abs(M[piv][c]) < 1e-14) return undefined
    ;[M[c], M[piv]] = [M[piv], M[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c] / M[c][c]
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  return M.map((r, i) => r[n] / r[i])
}

/** Joint angles that put point p (on the last link, as built) at target. */
export function solveIk(chain: ChainJoint[], p: V3, target: V3, o: IkOptions = {}): IkResult {
  if (!chain.length) throw new Error('solve_ik needs at least one revolute joint')
  const tol = o.tolerance ?? 0.1
  const maxIter = o.maxIter ?? 200
  const seed = o.seed ?? chain.map((j) => j.angle0)
  let best = dls(chain, p, target, seed, tol, maxIter)
  if (best.error > tol && o.restarts !== false) {
    const mids = chain.map((j) => (j.limits ? (j.limits[0] + j.limits[1]) / 2 : j.angle0))
    const seeds: number[][] = [mids]
    for (let i = 1; i < chain.length; i++) {
      for (const d of [-60, 60, -120, 120]) seeds.push(seed.map((v, k) => (k === i ? v + d : v)))
    }
    seeds.push(seed.map((v, k) => (k === 0 ? v : -v)))
    for (const s of seeds) {
      const r = dls(chain, p, target, s, tol, maxIter)
      if (r.error < best.error - 1e-9) best = r
      if (best.error <= tol * 0.05) break
    }
  }
  const at_limit = chain.filter((j, i) => j.limits && (best.angles[i] - j.limits[0] < 0.5 || j.limits[1] - best.angles[i] < 0.5)).map((j) => j.name)
  return { angles: best.angles, error: best.error, reached: forward(chain, best.angles, p), reachable: best.error <= tol, at_limit, iterations: best.iterations }
}

// ── Workspace ────────────────────────────────────────────────────────

export interface Workspace {
  samples: number
  bbox: [V3, V3]
  /** Horizontal distance of the foot from the first joint's axis line (vertical first joints: the coxa). */
  reach: [number, number]
  z: [number, number]
}

/** Foot positions over a grid of joint angles within the limits (steps per joint). */
export function sampleWorkspace(chain: ChainJoint[], p: V3, steps = 9): { points: V3[]; ws: Workspace } {
  const ranges = chain.map((j) => j.limits ?? [j.angle0 - 90, j.angle0 + 90])
  const points: V3[] = []
  const idx = new Array(chain.length).fill(0)
  const total = Math.pow(steps, chain.length)
  if (total > 200000) throw new Error(`${chain.length} joints × ${steps} steps is too many samples; lower steps`)
  for (let c = 0; c < total; c++) {
    let r = c
    for (let i = 0; i < chain.length; i++) {
      idx[i] = r % steps
      r = Math.floor(r / steps)
    }
    const ang = idx.map((k, i) => ranges[i][0] + ((ranges[i][1] - ranges[i][0]) * k) / (steps - 1))
    points.push(forward(chain, ang, p))
  }
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (const q of points) for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], q[i])), (hi[i] = Math.max(hi[i], q[i]))
  const a = norm3(chain[0].axis)
  const o = chain[0].origin
  const radial = (q: V3) => {
    const d = sub3(q, o)
    return Math.hypot(...sub3(d, mul3(a, dot3(d, a))))
  }
  const rs = points.map(radial)
  return { points, ws: { samples: points.length, bbox: [lo, hi], reach: [Math.min(...rs), Math.max(...rs)], z: [lo[2], hi[2]] } }
}

// ── Support polygon and stability ────────────────────────────────────

export type P2 = [number, number]

export function convexHull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: P2[] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-12) lower.pop()
    lower.push(q)
  }
  const upper: P2[] = []
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-12) upper.pop()
    upper.push(q)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

function segDist(c: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / l2)) : 0
  return Math.hypot(c[0] - a[0] - t * dx, c[1] - a[1] - t * dy)
}

/** Static stability margin: distance from c to the nearest edge of the support polygon, negative outside (or with fewer than 3 feet down). */
export function stabilityMargin(feet: P2[], c: P2): { margin: number; polygon: P2[] } {
  const hull = convexHull(feet)
  if (hull.length === 0) return { margin: -Infinity, polygon: [] }
  if (hull.length === 1) return { margin: -Math.hypot(c[0] - hull[0][0], c[1] - hull[0][1]), polygon: hull }
  if (hull.length === 2) return { margin: -segDist(c, hull[0], hull[1]), polygon: hull }
  let inside = true
  let d = Infinity
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0) inside = false
    d = Math.min(d, segDist(c, a, b))
  }
  return { margin: inside ? d : -d, polygon: hull }
}

/**
 * Vertical foot forces (fractions of the weight) that hold the weight at c:
 * Σf = 1 and Σf·p = c, the least-norm solution, no foot pulling. Three
 * feet: exact (a tripod with the CoM in the middle puts ½ on the lone leg);
 * two: split along the line; more: least norm.
 */
export function loadShare(feet: P2[], c: P2): number[] {
  const n = feet.length
  if (n === 0) return []
  if (n === 1) return [1]
  // Rows: 1, x, y. f = Aᵀ (A Aᵀ)⁻¹ [1, cx, cy]; two feet use 1 and the coordinate along the line.
  const solveShare = (idx: number[]): number[] | undefined => {
    const P = idx.map((i) => feet[i])
    let rows: number[][]
    let rhs: number[]
    if (P.length === 2) {
      const d: P2 = [P[1][0] - P[0][0], P[1][1] - P[0][1]]
      const l = Math.hypot(d[0], d[1])
      if (l < 1e-9) return [0.5, 0.5]
      const u: P2 = [d[0] / l, d[1] / l]
      rows = [P.map(() => 1), P.map((q) => q[0] * u[0] + q[1] * u[1])]
      rhs = [1, c[0] * u[0] + c[1] * u[1]]
    } else {
      rows = [P.map(() => 1), P.map((q) => q[0]), P.map((q) => q[1])]
      rhs = [1, c[0], c[1]]
    }
    const G = rows.map((r) => rows.map((s) => r.reduce((t, v, k) => t + v * s[k], 0)))
    const y = solve(G, rhs)
    if (!y) return undefined
    return P.map((_, k) => rows.reduce((t, r, j) => t + r[k] * y[j], 0))
  }
  let active = feet.map((_, i) => i)
  for (let round = 0; round < n; round++) {
    const f = solveShare(active)
    if (!f) break
    const neg = f.findIndex((v) => v < -1e-9)
    if (neg < 0 || active.length <= 1) {
      const out = new Array(n).fill(0)
      active.forEach((i, k) => (out[i] = Math.max(0, f[k])))
      const s = out.reduce((a, b) => a + b, 0) || 1
      return out.map((v) => v / s)
    }
    active = active.filter((_, k) => k !== neg)
  }
  return feet.map(() => 1 / n)
}

/** Static torque about each joint (N·m) from a vertical ground force on the foot (N, upward). */
export function jointTorques(chain: ChainJoint[], angles: number[], foot: V3, forceN: number): number[] {
  const fr = jointFrames(chain, angles)
  const F: V3 = [0, 0, forceN]
  return fr.map((f) => (dot3(cross3(sub3(foot, f.origin), F), f.axis) / 1000))
}

// ── Gaits ────────────────────────────────────────────────────────────

export type GaitType = 'tripod' | 'wave' | 'ripple' | 'trot' | 'crawl' | 'custom'

export const DUTY: Record<Exclude<GaitType, 'custom'>, (n: number) => number> = {
  tripod: () => 0.5,
  trot: () => 0.5,
  ripple: () => 2 / 3,
  wave: (n) => 1 - 1 / n,
  crawl: () => 0.75,
}

/** Worst-leg share of the weight by the handbook rules (robotics §5.1), for sizing. */
export const RULE_SHARE: Record<Exclude<GaitType, 'custom'>, number> = {
  tripod: 1 / 2,
  trot: 1 / 2,
  crawl: 1 / 2,
  ripple: 1 / 2,
  wave: 1 / 5,
}

/**
 * Phases (0..1, when the swing starts) by gait type, from where the neutral
 * feet are: side = left/right of the heading, order = front to back.
 */
export function gaitPhases(type: Exclude<GaitType, 'custom'>, feet: P2[], center: P2, heading: number): number[] {
  const h: P2 = [Math.cos(heading * D2R), Math.sin(heading * D2R)]
  const along = feet.map((f) => (f[0] - center[0]) * h[0] + (f[1] - center[1]) * h[1])
  // A foot on the heading line counts to the left when in front, to the right when behind.
  const left = feet.map((f, i) => {
    const c = h[0] * (f[1] - center[1]) - h[1] * (f[0] - center[0])
    return Math.abs(c) > 1e-6 ? c > 0 : along[i] > 0
  })
  const n = feet.length
  // Rank front (0) to back on each side.
  const rank = feet.map((_, i) => feet.filter((_, k) => left[k] === left[i] && (along[k] > along[i] + 1e-6 || (Math.abs(along[k] - along[i]) <= 1e-6 && k < i))).length)
  const perSide = (l: boolean) => left.filter((x) => x === l).length
  switch (type) {
    case 'tripod':
    case 'trot': {
      // Neighbours around the body alternate: L1 R2 L3 | R1 L2 R3 for six legs, the diagonals LF RH | RF LH for four.
      if (n % 2) throw new Error(`a ${type} gait needs an even number of legs (got ${n}); use wave or ripple, or custom phases`)
      const az = feet.map((f) => Math.atan2(f[1] - center[1], f[0] - center[0]))
      const order = feet.map((_, i) => i).sort((a, b) => az[a] - az[b])
      const ph = new Array(n).fill(0)
      order.forEach((i, k) => (ph[i] = k % 2 ? 0.5 : 0))
      return ph
    }
    case 'ripple':
      // A back-to-front wave on each side, the sides half a cycle apart.
      return feet.map((_, i) => {
        const m = perSide(left[i])
        return (((m - 1 - rank[i]) / m) + (left[i] ? 0 : 0.5)) % 1
      })
    case 'wave':
    case 'crawl': {
      // One leg at a time: back to front on the left, then back to front on the right (crawl: LH, LF, RH, RF).
      const order = feet.map((_, i) => i).sort((a, b) => Number(left[b]) - Number(left[a]) || rank[b] - rank[a])
      const ph = new Array(n).fill(0)
      order.forEach((i, k) => (ph[i] = k / n))
      return ph
    }
  }
}

export interface GaitLegInput {
  name: string
  chain: ChainJoint[]
  /** Foot point on the last link as built (world). */
  foot: V3
  /** Neutral foot position on the ground (world XY). */
  neutral: P2
  phase: number
}

export interface GaitParams {
  duty: number
  stride: number
  step_height: number
  ground: number
  heading: number
  samples: number
  /** Center of mass (world) for the margin. */
  com?: V3
  tolerance: number
}

export interface GaitPlan {
  /** Per leg, per joint: the absolute angle at each sample (degrees). */
  tables: number[][][]
  samples: {
    u: number
    stance: string[]
    polygon: P2[]
    margin?: number
  }[]
  min_margin?: number
  /** Largest horizontal slip of a foot in stance, at the samples (IK residual) and halfway between them (joint tables are linear between samples), mm. */
  foot_slip: number
  unreachable: { leg: string; u: number; error: number }[]
  at_limit: { leg: string; joint: string; u: number[] }[]
  /** Fewest feet down at any sample. */
  min_feet: number
}

/** Where a leg's foot should be at cycle fraction u, and whether it is in stance. */
export function footTarget(leg: GaitLegInput, g: GaitParams, u: number): { p: V3; stance: boolean } {
  const h: V3 = [Math.cos(g.heading * D2R), Math.sin(g.heading * D2R), 0]
  const k = (((u - leg.phase) % 1) + 1) % 1
  const swing = 1 - g.duty
  const base: V3 = [leg.neutral[0], leg.neutral[1], g.ground]
  if (k < swing - 1e-12) {
    const s = k / swing
    const sm = (1 - Math.cos(Math.PI * s)) / 2
    const p = add3(base, mul3(h, g.stride * (sm - 0.5)))
    return { p: [p[0], p[1], g.ground + g.step_height * Math.sin(Math.PI * s)], stance: false }
  }
  // The body moves along the heading, so a foot on the ground moves back under it.
  const s = (k - swing) / g.duty
  return { p: add3(base, mul3(h, g.stride * (0.5 - s))), stance: true }
}

export function planGait(legs: GaitLegInput[], g: GaitParams): GaitPlan {
  const N = g.samples
  const tables = legs.map((l) => l.chain.map(() => new Array<number>(N).fill(0)))
  const samples: GaitPlan['samples'] = []
  const unreachable: GaitPlan['unreachable'] = []
  const limits = new Map<string, { leg: string; joint: string; u: number[] }>()
  let slip = 0
  let minFeet = Infinity
  // Start each leg from the solution for its foot at u = 0, then walk the cycle twice so the tables close.
  const seeds = legs.map((l) => solveIk(l.chain, l.foot, footTarget(l, g, 0).p, { tolerance: g.tolerance }).angles)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < N; i++) {
      const u = i / N
      legs.forEach((l, li) => {
        const t = footTarget(l, g, u)
        let r = solveIk(l.chain, l.foot, t.p, { seed: seeds[li], tolerance: g.tolerance, restarts: false })
        if (!r.reachable) {
          const r2 = solveIk(l.chain, l.foot, t.p, { seed: seeds[li], tolerance: g.tolerance })
          if (r2.error < r.error) r = r2
        }
        seeds[li] = r.angles
        if (pass === 0) return
        r.angles.forEach((a, j) => (tables[li][j][i] = a))
        if (!r.reachable) unreachable.push({ leg: l.name, u: round(u, 4), error: round(r.error, 3) })
        if (t.stance) slip = Math.max(slip, Math.hypot(r.reached[0] - t.p[0], r.reached[1] - t.p[1]))
        for (const j of r.at_limit) {
          const key = `${l.name}|${j}`
          const e = limits.get(key) ?? { leg: l.name, joint: j, u: [] }
          e.u.push(round(u, 4))
          limits.set(key, e)
        }
      })
    }
  }
  let minMargin: number | undefined
  for (let i = 0; i < N; i++) {
    const u = i / N
    const st = legs.map((l) => footTarget(l, g, u))
    const down = legs.filter((_, k) => st[k].stance)
    minFeet = Math.min(minFeet, down.length)
    const feet = legs.map((l, k) => forward(l.chain, tables[k].map((t) => t[i]), l.foot)).filter((_, k) => st[k].stance).map((p) => [p[0], p[1]] as P2)
    const row: GaitPlan['samples'][number] = { u: round(u, 4), stance: down.map((l) => l.name), polygon: [] }
    if (g.com) {
      const m = stabilityMargin(feet, [g.com[0], g.com[1]])
      row.polygon = m.polygon.map((p) => [round(p[0], 2), round(p[1], 2)] as P2)
      row.margin = round(m.margin, 2)
      minMargin = minMargin === undefined ? m.margin : Math.min(minMargin, m.margin)
    } else row.polygon = convexHull(feet).map((p) => [round(p[0], 2), round(p[1], 2)] as P2)
    samples.push(row)
    // Halfway to the next sample the joints are linear in between (table()): how far does a stance foot slide off its line?
    const um = (i + 0.5) / N
    legs.forEach((l, k) => {
      const t0 = footTarget(l, g, u)
      const t1 = footTarget(l, g, (i + 1) / N)
      const tm = footTarget(l, g, um)
      if (!t0.stance || !t1.stance || !tm.stance) return
      const mid = tables[k].map((t) => (t[i] + t[(i + 1) % N]) / 2)
      const p = forward(l.chain, mid, l.foot)
      slip = Math.max(slip, Math.hypot(p[0] - tm.p[0], p[1] - tm.p[1]), Math.abs(p[2] - tm.p[2]))
    })
  }
  return {
    tables,
    samples,
    ...(minMargin !== undefined ? { min_margin: round(minMargin, 2) } : {}),
    foot_slip: round(slip, 3),
    unreachable,
    at_limit: [...limits.values()],
    min_feet: minFeet === Infinity ? 0 : minFeet,
  }
}

export function round(v: number, d = 3): number {
  const f = Math.pow(10, d)
  return Math.round(v * f) / f || 0
}

/** The table() expression a joint mate's angle follows. */
export function tableExpr(param: string, period: number, values: number[]): string {
  return `table(${param}, ${round(period, 6)}, ${values.map((v) => round(v, 3)).join(', ')})`
}
