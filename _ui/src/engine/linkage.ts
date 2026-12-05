// Closed-loop linkages: four-bars, slider-cranks, scissor lifts, walking
// legs. A mate with solve: true has an unknown value (revolute angle,
// slider offset; the value written in the mate is the starting guess and
// so picks the branch, elbow up or down); a mate with close adds a second
// joint that must also hold (a pin of this body on a pin of another). The
// unknowns are solved by damped Gauss-Newton (Levenberg-Marquardt) on the
// closing gaps, from the frames the kernel recorded in each body's own
// coordinates, so poses are pure math here: no kernel, no I/O.

import type { Mate, Parameter } from './doc'
import { num, resolveParameters } from './expr'
import { type Frame, type Pose, IDENTITY, JOINT_DOF, applyPose, jointLimits, matePose, rotate } from './mates'
import type { Curve } from './motion'
import { type V3, cross3, dot3, len3, mul3, norm3, sub3 } from './vec3'

/** A mated body as the kernel built it: frames in the parent's and its own coordinates. */
export interface LinkRec {
  body: string
  to: string
  mate: Mate
  /** The fixed connector in the coordinates of the body it is mated to (as that body is before its own mate move). */
  fixed: Frame
  /** The connector on this body, in its coordinates before the move. */
  moving: Frame
  close?: { to: string; kind: 'revolute' | 'slider'; a: Frame; b: Frame }
}

export interface LinkModel {
  /** Every mated body, in feature order. */
  recs: LinkRec[]
  /** The parameters the design builds with (configuration applied). */
  parameters: Parameter[]
}

/** One unknown: the angle (revolute) or offset (slider) of a solve mate. */
export interface Unknown {
  body: string
  kind: 'angle' | 'offset'
  guess: number
}

export function unknownsOf(m: LinkModel, params: Map<string, number>): Unknown[] {
  const out: Unknown[] = []
  for (const r of m.recs) {
    if (!r.mate.solve) continue
    const k = r.mate.kind
    if (k === 'revolute') out.push({ body: r.body, kind: 'angle', guess: num(r.mate.angle, params, `${r.body}.mate.angle`, 0) })
    else if (k === 'slider') out.push({ body: r.body, kind: 'offset', guess: num(r.mate.offset, params, `${r.body}.mate.offset`, 0) })
  }
  return out
}

/** World poses of the mated bodies (from their coordinates before the move) with the unknowns set. */
export function bodyPoses(m: LinkModel, params: Map<string, number>, values: Map<string, number>): Map<string, Pose> {
  const out = new Map<string, Pose>()
  const byBody = recMap(m)
  const pose = (name: string, depth = 0): Pose => {
    const known = out.get(name)
    if (known) return known
    const r = byBody.get(name)
    if (!r || depth > 200) return IDENTITY
    const parent = pose(r.to, depth + 1)
    const fixed: Frame = { origin: applyPose(parent, r.fixed.origin), z: rotate(parent.r, r.fixed.z), ...(r.fixed.x ? { x: rotate(parent.r, r.fixed.x) } : {}) }
    const mt = r.mate
    const v = values.get(r.body)
    const angle = mt.solve && mt.kind === 'revolute' && v !== undefined ? v : num(mt.angle, params, `${r.body}.mate.angle`, 0)
    const offset = mt.solve && mt.kind === 'slider' && v !== undefined ? v : num(mt.offset, params, `${r.body}.mate.offset`, 0)
    const uv: [number, number] = mt.offset_uv ? [num(mt.offset_uv[0], params, 'offset_uv'), num(mt.offset_uv[1], params, 'offset_uv')] : [0, 0]
    const p = matePose(fixed, r.moving, { kind: mt.kind, offset, angle, flip: !!mt.flip, uv })
    out.set(name, p)
    return p
  }
  for (const r of m.recs) pose(r.body)
  return out
}

const recMaps = new WeakMap<LinkModel, Map<string, LinkRec>>()
function recMap(m: LinkModel): Map<string, LinkRec> {
  let x = recMaps.get(m)
  if (!x) recMaps.set(m, (x = new Map(m.recs.map((r) => [r.body, r]))))
  return x
}

const at = (poses: Map<string, Pose>, body: string, f: Frame): Frame => {
  const p = poses.get(body) ?? IDENTITY
  return { origin: applyPose(p, f.origin), z: norm3(rotate(p.r, f.z)) }
}

/** The closing gaps, mm: a pin's center on the other pin's axis, a slot pin on the plane of its slot. */
export function residuals(m: LinkModel, poses: Map<string, Pose>): number[] {
  const out: number[] = []
  for (const r of m.recs) {
    if (!r.close) continue
    const a = at(poses, r.body, r.close.a)
    const b = at(poses, r.close.to, r.close.b)
    const d = sub3(a.origin, b.origin)
    if (r.close.kind === 'slider') {
      // The pin's center on the plane of the slot (the slide line and the pin axis).
      const n = cross3(b.z, a.z)
      if (len3(n) > 1e-6) out.push(dot3(d, norm3(n)))
      else out.push(...sub3(d, mul3(b.z, dot3(d, b.z))))
    } else out.push(...sub3(d, mul3(b.z, dot3(d, b.z)))) // pin axes in line: links may sit at different heights
  }
  return out
}

export interface Solve {
  ok: boolean
  values: Map<string, number>
  /** Largest closing gap, mm. */
  gap: number
  /** Smallest / largest singular value of the Jacobian: near 0 at a toggle (dead) position. */
  cond: number
  /** Unknowns the closures fix (rank of the Jacobian). */
  rank: number
  iterations: number
}

const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0))
const maxAbs = (v: number[]) => v.reduce((s, x) => Math.max(s, Math.abs(x)), 0)

/** Eigenvalues of a small symmetric matrix (Jacobi). */
function eigenvalues(a: number[][]): number[] {
  const n = a.length
  const m = a.map((r) => [...r])
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += m[i][j] * m[i][j]
    if (off < 1e-24) break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(m[p][q]) < 1e-300) continue
        const th = (m[q][q] - m[p][p]) / (2 * m[p][q])
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const kp = m[k][p]
          const kq = m[k][q]
          m[k][p] = c * kp - s * kq
          m[k][q] = s * kp + c * kq
        }
        for (let k = 0; k < n; k++) {
          const pk = m[p][k]
          const qk = m[q][k]
          m[p][k] = c * pk - s * qk
          m[q][k] = s * pk + c * qk
        }
      }
    }
  }
  return m.map((r, i) => r[i])
}

/** Solves A x = b (Gaussian elimination with pivoting); undefined when singular. */
function linsolve(a: number[][], b: number[]): number[] | undefined {
  const n = b.length
  const m = a.map((r, i) => [...r, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r
    if (Math.abs(m[p][c]) < 1e-300) return undefined
    ;[m[c], m[p]] = [m[p], m[c]]
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c]
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k]
    }
  }
  const x = new Array(n).fill(0)
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n]
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k]
    x[r] = s / m[r][r]
  }
  return x
}

export const GAP_TOL = 1e-6

/**
 * Solves the unknowns so every closing joint holds, from start (the
 * guesses, or the previous sample when stepping). Deterministic: the same
 * inputs give the same result.
 */
export function solveLoops(m: LinkModel, params: Map<string, number>, unknowns: Unknown[], start: number[]): Solve {
  const n = unknowns.length
  const res = (x: number[]) => residuals(m, bodyPoses(m, params, new Map(unknowns.map((u, i) => [u.body, x[i]]))))
  let x = [...start]
  let r = res(x)
  let f = norm(r)
  let lambda = 1e-3
  let it = 0
  let J: number[][] = []
  const jac = (x: number[]) => {
    const cols: number[][] = []
    for (let j = 0; j < n; j++) {
      const h = 1e-6 * Math.max(1, Math.abs(x[j]))
      const xp = [...x]
      const xm = [...x]
      xp[j] += h
      xm[j] -= h
      const rp = res(xp)
      const rm = res(xm)
      cols.push(rp.map((v, i) => (v - rm[i]) / (2 * h)))
    }
    // Rows = residuals, columns = unknowns.
    return r.map((_, i) => cols.map((c) => c[i]))
  }
  for (; it < 200 && n && r.length; it++) {
    if (maxAbs(r) < GAP_TOL * 1e-3) break
    J = jac(x)
    const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => J.reduce((s, row) => s + row[i] * row[j], 0)))
    const g = Array.from({ length: n }, (_, i) => J.reduce((s, row, k) => s + row[i] * r[k], 0))
    let improved = false
    for (let tries = 0; tries < 40; tries++) {
      const D = A.map((row, i) => row.map((v, j) => (i === j ? v + lambda * (v + 1e-9) : v)))
      const d = linsolve(D, g.map((v) => -v))
      if (!d) {
        lambda *= 10
        continue
      }
      // Keep steps moderate so a guess stays on its branch.
      const big = d.reduce((s, v) => Math.max(s, Math.abs(v)), 0)
      const k = big > 45 ? 45 / big : 1
      const xn = x.map((v, i) => v + d[i] * k)
      const rn = res(xn)
      const fn = norm(rn)
      if (fn < f) {
        x = xn
        r = rn
        f = fn
        lambda = Math.max(1e-12, lambda / 5)
        improved = true
        break
      }
      lambda *= 4
      if (lambda > 1e12) break
    }
    if (!improved) break
  }
  if (n) J = jac(x)
  let cond = 1
  let rank = n
  if (n && r.length) {
    const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => J.reduce((s, row) => s + row[i] * row[j], 0)))
    const ev = eigenvalues(A).map((v) => Math.max(0, v))
    const hi = Math.max(...ev)
    const lo = Math.min(...ev)
    cond = hi > 0 ? Math.sqrt(lo / hi) : 0
    rank = ev.filter((v) => v > hi * 1e-12 && v > 1e-18).length
  } else if (n) {
    cond = 0
    rank = 0
  }
  const gap = maxAbs(r)
  return { ok: gap < GAP_TOL, values: new Map(unknowns.map((u, i) => [u.body, x[i]])), gap, cond, rank, iterations: it }
}

/** Parameter values with one parameter set to v (the ones derived from it follow). */
export function paramsWith(m: LinkModel, param: string | undefined, v: number | undefined): Map<string, number> {
  const ps = param === undefined || v === undefined ? m.parameters : m.parameters.map((p) => (p.name === param ? { ...p, expr: v } : p))
  return resolveParameters(ps)
}

/** The angle (degrees) a rotation turns about axis n, -180..180. */
export function turnAbout(r: number[], n: V3): number {
  const pick: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u = norm3(sub3(pick, mul3(n, dot3(pick, n))))
  const w = rotate(r, u)
  return (Math.atan2(dot3(cross3(u, w), n), dot3(u, w)) * 180) / Math.PI
}

/** r · bᵀ: the rotation from pose b to pose a. */
export function relR(a: number[], b: number[]): number[] {
  const o = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[j * 3 + k]
  return o
}

/** The bodies whose pose depends on an unknown or a closure (a solve mate and everything mated onto it). */
export function loopBodies(m: LinkModel): string[] {
  const out = new Set<string>()
  for (const r of m.recs) if (r.mate.solve) out.add(r.body)
  for (let changed = true; changed; ) {
    changed = false
    for (const r of m.recs) {
      if (!out.has(r.body) && out.has(r.to)) {
        out.add(r.body)
        changed = true
      }
    }
  }
  return [...out]
}

/** Transmission angle (degrees, 0..180; 90 is best) at each closing joint, with what it is between. */
export function transmission(m: LinkModel, poses: Map<string, Pose>): { body: string; to: string; angle: number }[] {
  const out: { body: string; to: string; angle: number }[] = []
  const byBody = recMap(m)
  const dirOf = (body: string, point: V3): { v: V3; slide: boolean } | undefined => {
    const r = byBody.get(body)
    if (!r || !JOINT_DOF[r.mate.kind].dof) return undefined
    const parent = poses.get(r.to) ?? IDENTITY
    const fixed: Frame = { origin: applyPose(parent, r.fixed.origin), z: norm3(rotate(parent.r, r.fixed.z)) }
    if (JOINT_DOF[r.mate.kind].slide && !JOINT_DOF[r.mate.kind].rotate) return { v: fixed.z, slide: true }
    const v = sub3(point, fixed.origin)
    // Off the hinge axis only.
    const across = sub3(v, mul3(fixed.z, dot3(v, fixed.z)))
    return len3(across) > 1e-9 ? { v: across, slide: false } : undefined
  }
  for (const r of m.recs) {
    if (!r.close || r.close.kind !== 'revolute') continue
    const p = at(poses, r.body, r.close.a).origin
    const a = dirOf(r.body, p)
    const b = dirOf(r.close.to, p)
    if (!a || !b || (a.slide && b.slide)) continue
    const cos = Math.max(-1, Math.min(1, dot3(norm3(a.v), norm3(b.v))))
    let ang = (Math.acos(cos) * 180) / Math.PI
    // Against a slide: 90° minus the pressure angle (rod to slide direction), 90 when the rod pushes along it.
    if (a.slide || b.slide) ang = 90 - Math.min(ang, 180 - ang)
    out.push({ body: r.body, to: r.close.to, angle: ang })
  }
  return out
}

/** Limits of solve mates: says when a solved value leaves them. */
export function limitBreach(m: LinkModel, values: Map<string, number>): string | undefined {
  const byBody = recMap(m)
  for (const [body, v] of values) {
    const r = byBody.get(body)
    if (!r) continue
    const l = jointLimits(r.mate)
    const lim = r.mate.kind === 'slider' ? l.offset : l.angle
    if (lim && (v < lim[0] - 1e-9 || v > lim[1] + 1e-9)) return `"${body}" ${r.mate.kind === 'slider' ? 'offset' : 'angle'} ${round(v)} is outside its limits [${lim[0]}, ${lim[1]}]`
  }
  return undefined
}

export const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d || 0

export interface LinkSample {
  /** Driven parameter value. */
  x: number
  ok: boolean
  /** Solved values (degrees / mm) by body; the last good ones where the loop does not close. */
  values: Record<string, number>
  gap: number
  cond: number
  poses?: Map<string, Pose>
}

export interface LinkSweep {
  param: string
  samples: LinkSample[]
  /** Unknowns in order. */
  unknowns: Unknown[]
  /** Whether every sample closed. */
  ok: boolean
  /** The interval of x around the start value where the loop closes. */
  closes: [number, number]
}

/**
 * Steps the driven parameter from `from` to `to` and solves the loop at
 * each step, warm-started from the previous step (with a linear predictor),
 * so the solve stays on the branch it started on. The start is solved from
 * the guesses at `start` and the sweep runs outward from there both ways.
 */
export function sweepLinkage(m: LinkModel, param: string, start: number, from: number, to: number, steps: number): LinkSweep {
  const p0 = paramsWith(m, param, start)
  const unknowns = unknownsOf(m, p0)
  const xs = Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps)
  const out: (LinkSample | undefined)[] = xs.map(() => undefined)
  const first = solveLoops(m, p0, unknowns, unknowns.map((u) => u.guess))
  const solveAt = (x: number, guess: number[]) => {
    const p = paramsWith(m, param, x)
    const s = solveLoops(m, p, unknowns, guess)
    return { s, p }
  }
  const sample = (x: number, s: Solve, p: Map<string, number>): LinkSample => ({
    x,
    ok: s.ok,
    values: Object.fromEntries([...s.values].map(([k, v]) => [k, v])),
    gap: s.gap,
    cond: s.cond,
    poses: bodyPoses(m, p, s.values),
  })
  // The sample nearest the start, then outward.
  let i0 = 0
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - start) < Math.abs(xs[i0] - start)) i0 = i
  const walk = (dir: 1 | -1) => {
    let prev: number[] = unknowns.map((u) => first.values.get(u.body) ?? u.guess)
    let prev2: number[] | undefined
    let prevX = start
    let prevX2: number | undefined
    let broken = !first.ok
    for (let i = dir === 1 ? i0 : i0 - 1; i >= 0 && i < xs.length; i += dir) {
      const x = xs[i]
      // Linear predictor from the last two good samples.
      const guess = prev2 && prevX2 !== undefined && prevX !== prevX2 ? prev.map((v, j) => v + ((v - prev2![j]) * (x - prevX)) / (prevX - prevX2!)) : prev
      let { s, p } = solveAt(x, guess)
      if (!s.ok && guess !== prev) ({ s, p } = solveAt(x, prev))
      if (s.ok && !broken) {
        prev2 = prev
        prevX2 = prevX
        prev = unknowns.map((u) => s.values.get(u.body)!)
        prevX = x
      } else {
        broken = true
        // Past a point where it cannot close, keep the last good values (shown still there).
        s = { ...s, ok: false, values: new Map(unknowns.map((u, j) => [u.body, prev[j]])) }
      }
      out[i] = sample(x, s, p)
    }
  }
  walk(1)
  walk(-1)
  const samples = out as LinkSample[]
  let lo = i0
  let hi = i0
  if (samples[i0].ok) {
    while (lo > 0 && samples[lo - 1].ok) lo--
    while (hi < samples.length - 1 && samples[hi + 1].ok) hi++
  }
  return { param, samples, unknowns, ok: samples.every((s) => s.ok), closes: [samples[lo].x, samples[hi].x] }
}

export interface LinkMotion {
  curves: Map<string, Curve>
  /** Where the loop closes when it does not close over a whole turn: Play bounces in it. */
  range?: [number, number]
  problems: string[]
}

const SAMPLES = 360

/**
 * Motion of the solve mates over the driven parameter: one sweep of a full
 * turn (360 units) centred on the current value, or the drive range. When
 * every sample closes and the loop comes back to where it started (mod 360
 * for links that turn all the way round), the table repeats; otherwise it
 * holds its end values and range says where it closes.
 */
export function linkMotion(m: LinkModel, param: string, base: number, driveRange?: [number, number]): LinkMotion {
  const problems: string[] = []
  const curves = new Map<string, Curve>()
  const [from, to] = driveRange ?? [base - 180, base + 180]
  let sw: LinkSweep
  try {
    sw = sweepLinkage(m, param, base, from, to, SAMPLES)
  } catch (e) {
    return { curves, problems: [`closed loop: ${(e as Error).message}`] }
  }
  if (!sw.unknowns.length) return { curves, problems }
  const step = (to - from) / SAMPLES
  const s0 = sw.samples[0]
  const s1 = sw.samples[sw.samples.length - 1]
  let periodic = !driveRange && sw.ok
  const drift = new Map<string, number>()
  if (periodic) {
    for (const u of sw.unknowns) {
      const d = s1.values[u.body] - s0.values[u.body]
      const turns = u.kind === 'angle' ? Math.round(d / 360) * 360 : 0
      if (Math.abs(d - turns) > 1e-3) periodic = false
      drift.set(u.body, turns)
    }
  }
  if (!sw.samples.find((x) => Math.abs(x.x - base) < step / 2 + 1e-9)?.ok) problems.push(`the closed loop does not close at ${param} = ${round(base)}; solve_linkage shows where it does`)
  for (const u of sw.unknowns) {
    const values = sw.samples.map((x) => x.values[u.body])
    curves.set(u.body, { kind: 'samples', from, step, values, ...(periodic ? { period: to - from, drift: drift.get(u.body) } : {}), rate: 1, at: base })
  }
  let range: [number, number] | undefined
  if (!sw.ok) {
    range = [round(sw.closes[0]), round(sw.closes[1])]
    problems.push(`the closed loop closes only for ${param} ${range[0]}..${range[1]} (of ${round(from)}..${round(to)}): a link is too short to follow the driver further (a rocker, not a crank); Play bounces in that range`)
  } else if (!periodic && !driveRange) {
    range = [round(from), round(to)]
    problems.push(`the closed loop does not come back to where it started after a full turn of ${param}; Play bounces over ${range[0]}..${range[1]}`)
  }
  for (const x of sw.samples) {
    const b = limitBreach(m, new Map(Object.entries(x.values)))
    if (x.ok && b) {
      problems.push(`at ${param} = ${round(x.x)}: ${b}`)
      break
    }
  }
  return { curves, range, problems }
}
