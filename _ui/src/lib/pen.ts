// A freehand stroke made clean: the wobble goes, corners stay, and what is
// left is a chain of few lines and arcs that run into each other smoothly.
// Lines and arcs because a sketch has them, so the result stays editable.

import { type V3, len3, sub3 } from '../engine/vec3'

type P2 = [number, number]

/** arc: around c, counter-clockwise (ccw) or clockwise from a to b. */
export type PenSeg = { kind: 'line'; a: P2; b: P2 } | { kind: 'arc'; a: P2; b: P2; c: P2; ccw: boolean }

const add = (a: P2, b: P2, k = 1): P2 => [a[0] + b[0] * k, a[1] + b[1] * k]
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]]
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1]
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0]
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1])
const unit = (a: P2): P2 => {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l]
}

export function strokeLength(p: P2[]): number {
  let l = 0
  for (let i = 1; i < p.length; i++) l += dist(p[i - 1], p[i])
  return l
}

/** Points about step apart along the stroke, both ends kept. */
function resample(p: P2[], step: number): P2[] {
  const n = Math.max(2, Math.min(600, Math.round(strokeLength(p) / step)))
  const each = strokeLength(p) / n
  const out: P2[] = [p[0]]
  let gone = 0
  for (let i = 1; i < p.length; i++) {
    const l = dist(p[i - 1], p[i])
    while (out.length < n && gone + l >= out.length * each) out.push(add(p[i - 1], sub(p[i], p[i - 1]), (out.length * each - gone) / l))
    gone += l
  }
  return [...out, p[p.length - 1]]
}

/** Averages out the wobble; ends stay (loop: there are none). */
function smooth(p: P2[], passes: number, loop: boolean): P2[] {
  let q = p
  const n = p.length
  for (let k = 0; k < passes; k++)
    q = q.map((v, i) => {
      if (!loop && (i === 0 || i === n - 1)) return v
      const [a, b] = [q[(i + n - 1) % n], q[(i + 1) % n]]
      return [(a[0] + 2 * v[0] + b[0]) / 4, (a[1] + 2 * v[1] + b[1]) / 4]
    })
  return q
}

/** Indices where the stroke turns sharply. */
function cornersOf(p: P2[], loop: boolean): number[] {
  const n = p.length
  const w = Math.min(5, Math.floor(n / 6))
  if (w < 2) return []
  const turnAt = (i: number, w: number) => {
    const [a, b] = [unit(sub(p[i], p[(i + n - w) % n])), unit(sub(p[(i + w) % n], p[i]))]
    return Math.abs(Math.atan2(cross(a, b), dot(a, b)))
  }
  const turn = p.map((_, i) => (!loop && (i < w || i >= n - w) ? 0 : turnAt(i, w)))
  return turn.flatMap((t, i) => {
    if (t < (50 * Math.PI) / 180) return []
    // A corner turns on the spot; a tight bend of a small drawing turns along the way.
    if (w > 2 && turnAt(i, 2) < t * 0.65) return []
    for (let k = 1; k <= w; k++) {
      const [before, behind] = loop ? [turn[(i + n - k) % n], turn[(i + k) % n]] : [turn[i - k] ?? 0, turn[i + k] ?? 0]
      if (before >= t || behind > t) return []
    }
    return [i]
  })
}

function arcTo(a: P2, t: P2, b: P2): PenSeg | undefined {
  const w = sub(b, a)
  const l = Math.hypot(...w)
  if (l < 1e-6) return undefined
  const h = dot(w, [-t[1], t[0]])
  // Flatter than a hundredth of its length: a line.
  if (Math.abs(h) < l * 0.01 && dot(w, t) > 0) return { kind: 'line', a, b }
  const s = (l * l) / (2 * h)
  return { kind: 'arc', a, b, c: add(a, [-t[1], t[0]], s), ccw: s > 0 }
}

/** Two arcs from a to b that leave along ta and arrive along tb. */
function biarc(a: P2, ta: P2, b: P2, tb: P2): PenSeg[] {
  const v = sub(b, a)
  const k = 2 * (1 - dot(ta, tb))
  const m = dot(v, add(ta, tb))
  const vv = dot(v, v)
  const d = k > 1e-6 ? (Math.sqrt(m * m + k * vv) - m) / k : dot(v, tb) > 1e-6 * Math.sqrt(vv) ? vv / (4 * dot(v, tb)) : Infinity
  const j: P2 = Number.isFinite(d) ? [(a[0] + b[0] + d * (ta[0] - tb[0])) / 2, (a[1] + b[1] + d * (ta[1] - tb[1])) / 2] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const first = arcTo(a, ta, j)
  // The second one backwards from b, then turned around.
  const back = arcTo(b, [-tb[0], -tb[1]], j)
  const second: PenSeg | undefined = back && (back.kind === 'line' ? { kind: 'line', a: j, b } : { kind: 'arc', a: j, b, c: back.c, ccw: !back.ccw })
  return [first, second].filter((s) => !!s)
}

/** How far an arc turns, radians. */
export function sweepOf(s: PenSeg): number {
  if (s.kind === 'line') return 0
  const [u, v] = [sub(s.a, s.c), sub(s.b, s.c)]
  const t = Math.atan2(cross(u, v), dot(u, v)) * (s.ccw ? 1 : -1)
  return t < 0 ? t + 2 * Math.PI : t
}

/** Points along the segments, at most deg of an arc apart; the last end is included. */
export function pointsOf(segs: PenSeg[], deg = 6): P2[] {
  const out: P2[] = segs.length ? [segs[0].a] : []
  for (const s of segs) {
    const t = sweepOf(s)
    const n = Math.max(1, Math.ceil((t * 180) / Math.PI / deg - 1e-6))
    if (s.kind === 'arc')
      for (let i = 1; i < n; i++) {
        const a = ((s.ccw ? 1 : -1) * t * i) / n
        const [x, y] = sub(s.a, s.c)
        out.push([s.c[0] + x * Math.cos(a) - y * Math.sin(a), s.c[1] + x * Math.sin(a) + y * Math.cos(a)])
      }
    out.push(s.b)
  }
  return out
}

function toLine(p: P2, a: P2, b: P2): number {
  const w = sub(b, a)
  const t = Math.max(0, Math.min(1, dot(sub(p, a), w) / (dot(w, w) || 1)))
  return dist(p, add(a, w, t))
}

/** Segments through p[i]..p[j], split where they miss the stroke by more than tol. */
function fitSpan(p: P2[], i: number, j: number, ti: P2, tj: P2, tol: number): PenSeg[] {
  const segs = biarc(p[i], ti, p[j], tj)
  const line = pointsOf(segs)
  let worst = 0
  let at = i
  for (let k = i + 1; k < j; k++) {
    let d = Infinity
    for (let q = 1; q < line.length; q++) d = Math.min(d, toLine(p[k], line[q - 1], line[q]))
    if (d > worst) [worst, at] = [d, k]
  }
  if (j - i < 6 || (worst <= tol && segs.every((s) => sweepOf(s) < (200 * Math.PI) / 180))) return segs
  at = Math.max(i + 3, Math.min(j - 3, worst > tol ? at : (i + j) >> 1))
  const t = unit(sub(p[at + 2], p[at - 2]))
  return [...fitSpan(p, i, at, ti, t, tol), ...fitSpan(p, at, j, t, tj, tol)]
}

/**
 * The clean version of a stroke. tol: how far it may leave the hand, in the
 * stroke's units. closed joins the ends. round: no sharp corners (a tube
 * cannot turn on the spot).
 */
export function fitStroke(raw: P2[], tol: number, closed: boolean, round = false): PenSeg[] {
  const src = raw.filter((v, i) => !i || dist(v, raw[i - 1]) > 1e-9)
  if (src.length < 2 || strokeLength(src) < tol * 2) return []
  let p = resample(closed ? [...src, src[0]] : src, tol * 1.5)
  if (closed) p = p.slice(0, -1)
  p = smooth(p, round ? 12 : 2, closed)
  let corners = round ? [] : cornersOf(p, closed)
  if (closed) {
    // The loop starts at a corner when it has one, and comes back to its start.
    const s = corners[0] ?? 0
    p = [...p.slice(s), ...p.slice(0, s)]
    corners = corners.map((c) => c - s)
    p.push(p[0])
  }
  const last = p.length - 1
  const sharp = new Set(corners)
  const ends = [...new Set([0, ...corners, last])].sort((a, b) => a - b)
  const out: PenSeg[] = []
  for (let k = 1; k < ends.length; k++) {
    const [i, j] = [ends[k - 1], ends[k]]
    const part = [p[i], ...smooth(p.slice(i, j + 1), 4, false).slice(1, -1), p[j]]
    const m = part.length - 1
    // Straight between two corners: one line.
    const loose = !closed || sharp.has(i)
    if (loose && part.every((v) => toLine(v, part[0], part[m]) <= tol)) {
      out.push({ kind: 'line', a: part[0], b: part[m] })
      continue
    }
    const w = Math.min(3, m)
    const round0 = closed && !corners.length
    const t0 = round0 ? unit(sub(part[1], part[m - 1])) : unit(sub(part[w], part[0]))
    const t1 = round0 ? t0 : unit(sub(part[m], part[m - w]))
    out.push(...fitSpan(part, 0, m, t0, t1, tol))
  }
  return out
}

/** Does a closed outline cross itself? */
export function crossesItself(segs: PenSeg[]): boolean {
  const p = pointsOf(segs, 12)
  const n = p.length - 1
  const side = (a: P2, b: P2, c: P2) => cross(sub(b, a), sub(c, a))
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (side(p[i], p[i + 1], p[j]) * side(p[i], p[i + 1], p[j + 1]) < 0 && side(p[j], p[j + 1], p[i]) * side(p[j], p[j + 1], p[i + 1]) < 0) return true
    }
  return false
}

/** Few points a smooth path goes through to follow the segments. */
export const pathOf = (segs: PenSeg[]): P2[] => pointsOf(segs, 45)

/** The tightest bend, mm (Infinity for a straight stroke). */
export const tightest = (segs: PenSeg[]) => Math.min(Infinity, ...segs.map((s) => (s.kind === 'arc' ? dist(s.a, s.c) : Infinity)))

/** Is it a loop: do the ends meet, for the size of the stroke? */
export function endsMeet(p: P2[], near: number): boolean {
  return p.length > 3 && dist(p[0], p[p.length - 1]) < Math.max(near, strokeLength(p) * 0.06) && strokeLength(p) > near * 4
}

/** At most n points of a 3D line, evenly picked, both ends kept. */
export function thin(p: V3[], n = 24): V3[] {
  if (p.length <= n) return p
  return Array.from({ length: n }, (_, i) => p[Math.round((i * (p.length - 1)) / (n - 1))]).filter((v, i, all) => !i || len3(sub3(v, all[i - 1])) > 1e-6)
}
