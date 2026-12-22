// 2D drawings as profiles: SVG and DXF files read into closed loops (in mm)
// that the kernel turns into an outline to extrude, revolve or loft. Pure
// text in, segments out: no DOM (it runs in a worker and in Node).

export type P2 = [number, number]

/** One piece of an outline: straight, a circular arc through mid, or a cubic Bézier. */
export type Seg = { kind: 'line'; a: P2; b: P2 } | { kind: 'arc'; a: P2; m: P2; b: P2 } | { kind: 'cubic'; a: P2; c1: P2; c2: P2; b: P2 }

/** A closed outline: a full circle, or segments end to end (the last ends where the first starts). */
export type VLoop = { kind: 'circle'; c: P2; r: number } | { kind: 'path'; segs: Seg[] }

export interface VectorOptions {
  /** DXF: only entities on this layer (or these layers). */
  layer?: string | string[]
  /** SVG: only this element (and what is inside it) by id. */
  id?: string
  /** Extra factor after the file's own units. */
  scale?: number
  /** Scale so the drawing is this wide (X), mm; replaces scale. */
  fit?: number
  /** Move the drawing so its box center is here. */
  center?: P2
  /** Draws the file's text as outlines; without it text is left out with a warning. */
  lettering?: Lettering
}

/** Text as outlines: cap height 1, Y up, starting at 0, 0 on the baseline. */
export type Lettering = (text: string) => {
  loops: VLoop[]
  advance: number
  /** Cap height as a fraction of the font size. */
  capHeight: number
  /** Characters the font does not have. */
  missing: string[]
}

export interface VectorRead {
  /** Outlines with nesting by even-odd: depth 0 = outside, 1 = a hole in it, 2 = an island in the hole... */
  loops: { loop: VLoop; depth: number; area: number; box: [P2, P2]; parent?: number }[]
  /** Size of everything read, mm. */
  box: [P2, P2]
  /** mm per file unit, and where it came from. */
  units: string
  warnings: string[]
}

export type VectorFormat = 'svg' | 'dxf'

/** svg or dxf by file name, else by content. */
export function vectorFormat(name: string, text?: string): VectorFormat | undefined {
  if (/\.svg$/i.test(name)) return 'svg'
  if (/\.dxf$/i.test(name)) return 'dxf'
  if (text === undefined) return undefined
  const head = text.slice(0, 2000)
  if (/<svg[\s>]/i.test(head)) return 'svg'
  if (/^\s*0\s*\r?\n\s*SECTION\s*\r?\n/.test(head)) return 'dxf'
  return undefined
}

/** Reads a drawing into nested closed loops; throws with what to do when nothing closes. */
export function readVector(text: string, format: VectorFormat, opts: VectorOptions = {}, what = 'the drawing'): VectorRead {
  const raw = format === 'svg' ? readSVG(text, opts, what) : readDXF(text, opts, what)
  const warnings = [...raw.warnings]
  const chained = chain(raw.open, raw.tol)
  const loops = [...raw.loops, ...chained.loops]
  const kind = format.toUpperCase()
  if (chained.open.length) {
    const gaps = chained.open.slice(0, 3).map((c) => `(${fmt(c.end[0])}, ${fmt(c.end[1])})`).join(', ')
    const n = chained.open.reduce((s, c) => s + c.count, 0)
    const msg = `the ${kind} has ${n} open segment${n === 1 ? '' : 's'} in ${chained.open.length} chain${chained.open.length === 1 ? '' : 's'} that do${chained.open.length === 1 ? 'es' : ''} not close (ends near ${gaps})`
    if (!loops.length) {
      throw new Error(
        `${what}: ${msg} and no closed outline. ${format === 'dxf' ? 'Join them into closed polylines in the CAD program (PEDIT → Join, or close the gaps), or pick the layer that holds the outline with layer' : 'Close the paths (end each path with Z, or join the nodes in Inkscape: Path → Join), or pick the outline with id'}.`,
      )
    }
    warnings.push(`${msg}: they are left out`)
  }
  if (!loops.length) throw new Error(`${what}: the ${kind} has no closed outline${raw.seen ? '' : ' (no shapes it can read)'}${format === 'dxf' ? '; it reads LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE, POLYLINE and SPLINE, also in blocks' : '; it reads path, rect, circle, ellipse, polygon and polyline'}${raw.warnings.length ? `. ${raw.warnings.join('. ')}` : ''}`)

  // Units, fit and placement apply to every point.
  let pts = loops.map((l) => ({ l, poly: polyOf(l) }))
  let lo: P2 = [Infinity, Infinity]
  let hi: P2 = [-Infinity, -Infinity]
  for (const { poly } of pts) for (const [x, y] of poly) {
    lo = [Math.min(lo[0], x), Math.min(lo[1], y)]
    hi = [Math.max(hi[0], x), Math.max(hi[1], y)]
  }
  let k = raw.mm * (opts.scale ?? 1)
  if (opts.fit !== undefined) {
    const w = (hi[0] - lo[0]) * raw.mm
    if (!(opts.fit > 0)) throw new Error(`${what}: fit must be > 0 mm`)
    if (w < 1e-9) throw new Error(`${what}: the drawing has no width to fit`)
    k = (raw.mm * opts.fit) / w
  }
  let d: P2 = [0, 0]
  if (opts.center) d = [opts.center[0] - ((lo[0] + hi[0]) / 2) * k, opts.center[1] - ((lo[1] + hi[1]) / 2) * k]
  const map = (p: P2): P2 => [p[0] * k + d[0], p[1] * k + d[1]]
  const placed = pts.map(({ l }) => mapLoop(l, map, k))
  pts = placed.map((l) => ({ l, poly: polyOf(l) }))
  const box: [P2, P2] = [map(lo), map(hi)]

  // Even-odd nesting: how many other loops hold this one.
  const info = pts.map(({ l, poly }) => ({ loop: l, poly, area: Math.abs(polyArea(poly)), box: polyBox(poly) }))
  const solid = info.filter((x) => x.area >= 1e-6)
  const tiny = info.length - solid.length
  if (tiny) warnings.push(`${tiny} closed outline${tiny === 1 ? ' has' : 's have'} no area and ${tiny === 1 ? 'is' : 'are'} left out`)
  // The same outline drawn twice (a common DXF fault) would be a hole in itself.
  const kept: typeof solid = []
  for (const x of solid) if (!kept.some((o) => sameOutline(o, x))) kept.push(x)
  const twice = solid.length - kept.length
  if (twice) warnings.push(`${twice} outline${twice === 1 ? ' is' : 's are'} drawn twice; the copy is left out`)
  let crossing = 0
  const out = kept.map((x, i) => {
    const probe = interiorPoint(x.poly, x.box)
    const reach = Math.hypot(Math.max(probe[0] - x.box[0][0], x.box[1][0] - probe[0]), Math.max(probe[1] - x.box[0][1], x.box[1][1] - probe[1]))
    let depth = 0
    let parent: number | undefined
    for (let j = 0; j < kept.length; j++) {
      if (j === i) continue
      const o = kept[j]
      if (o.area < x.area || (o.area === x.area && j > i)) continue
      if (x.box[0][0] > o.box[1][0] || x.box[1][0] < o.box[0][0] || x.box[0][1] > o.box[1][1] || x.box[1][1] < o.box[0][1]) continue
      // Only an outline whose edge comes near this one can cross it.
      if (edgeDistance(probe, o.poly) <= reach && crosses(x.poly, o.poly, o.box)) {
        crossing++
        continue
      }
      if (!inside(probe, o.poly)) continue
      depth++
      if (parent === undefined || o.area < kept[parent].area) parent = j
    }
    return { loop: x.loop, depth, area: x.area, box: x.box, parent }
  })
  if (crossing) warnings.push(`${crossing} pair${crossing === 1 ? '' : 's'} of outlines cross each other: they are joined, not cut out of each other; to cut one, extrude it on its own (${format === 'dxf' ? 'layer' : 'id'}) and use boolean`)
  return { loops: out, box, units: raw.units, warnings }
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000)

// ── Geometry helpers ───────────────────────────────────────────────────

const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1])

function reverseSeg(s: Seg): Seg {
  if (s.kind === 'line') return { kind: 'line', a: s.b, b: s.a }
  if (s.kind === 'arc') return { kind: 'arc', a: s.b, m: s.m, b: s.a }
  return { kind: 'cubic', a: s.b, c1: s.c2, c2: s.c1, b: s.a }
}

function mapSeg(s: Seg, f: (p: P2) => P2): Seg {
  if (s.kind === 'line') return { kind: 'line', a: f(s.a), b: f(s.b) }
  if (s.kind === 'arc') return { kind: 'arc', a: f(s.a), m: f(s.m), b: f(s.b) }
  return { kind: 'cubic', a: f(s.a), c1: f(s.c1), c2: f(s.c2), b: f(s.b) }
}

function mapLoop(l: VLoop, f: (p: P2) => P2, k: number): VLoop {
  if (l.kind === 'circle') return { kind: 'circle', c: f(l.c), r: l.r * Math.abs(k) }
  return { kind: 'path', segs: l.segs.map((s) => mapSeg(s, f)) }
}

/** The outline as a polygon (arcs and curves sampled), for areas and nesting. */
export function polyOf(l: VLoop): P2[] {
  if (l.kind === 'circle') return Array.from({ length: 48 }, (_, i) => [l.c[0] + l.r * Math.cos((i / 48) * 2 * Math.PI), l.c[1] + l.r * Math.sin((i / 48) * 2 * Math.PI)] as P2)
  const out: P2[] = []
  for (const s of l.segs) {
    out.push(s.a)
    if (s.kind === 'arc') {
      const c = circleThrough(s.a, s.m, s.b)
      if (!c) out.push(s.m)
      else {
        const a0 = Math.atan2(s.a[1] - c.c[1], s.a[0] - c.c[0])
        const am = Math.atan2(s.m[1] - c.c[1], s.m[0] - c.c[0])
        const ab = Math.atan2(s.b[1] - c.c[1], s.b[0] - c.c[0])
        // From a0 through am to ab: counter-clockwise when am lies on the ccw way.
        const a1 = norm(am - a0) < norm(ab - a0) ? a0 + norm(ab - a0) : a0 - norm(a0 - ab)
        const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 24)))
        for (let i = 1; i < n; i++) {
          const t = a0 + ((a1 - a0) * i) / n
          out.push([c.c[0] + c.r * Math.cos(t), c.c[1] + c.r * Math.sin(t)])
        }
      }
    } else if (s.kind === 'cubic') {
      for (let i = 1; i < 8; i++) out.push(bez(s, i / 8))
    }
  }
  return out
}

const norm = (a: number) => {
  const t = a % (2 * Math.PI)
  return t < 0 ? t + 2 * Math.PI : t
}

function bez(s: Extract<Seg, { kind: 'cubic' }>, t: number): P2 {
  const u = 1 - t
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [w[0] * s.a[0] + w[1] * s.c1[0] + w[2] * s.c2[0] + w[3] * s.b[0], w[0] * s.a[1] + w[1] * s.c1[1] + w[2] * s.c2[1] + w[3] * s.b[1]]
}

export function circleThrough(a: P2, b: P2, c: P2): { c: P2; r: number } | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-12) return undefined
  const a2 = a[0] * a[0] + a[1] * a[1]
  const b2 = b[0] * b[0] + b[1] * b[1]
  const c2 = c[0] * c[0] + c[1] * c[1]
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d
  const y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d
  return { c: [x, y], r: Math.hypot(a[0] - x, a[1] - y) }
}

export function polyArea(p: P2[]): number {
  let a = 0
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i]
    const [x1, y1] = p[(i + 1) % p.length]
    a += x0 * y1 - x1 * y0
  }
  return a / 2
}

function polyBox(p: P2[]): [P2, P2] {
  let lo: P2 = [Infinity, Infinity]
  let hi: P2 = [-Infinity, -Infinity]
  for (const [x, y] of p) {
    lo = [Math.min(lo[0], x), Math.min(lo[1], y)]
    hi = [Math.max(hi[0], x), Math.max(hi[1], y)]
  }
  return [lo, hi]
}

function inside(q: P2, poly: P2[]): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > q[1] !== yj > q[1] && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

type Outline = { poly: P2[]; area: number; box: [P2, P2] }

function sameOutline(a: Outline, b: Outline): boolean {
  if (Math.abs(a.area - b.area) > 1e-3 * a.area) return false
  const tol = 1e-4 * Math.max(a.box[1][0] - a.box[0][0], a.box[1][1] - a.box[0][1])
  for (const i of [0, 1]) for (const k of [0, 1]) if (Math.abs(a.box[i][k] - b.box[i][k]) > tol) return false
  // Sampled curves of the two may start elsewhere: allow the sag between samples.
  return b.poly.every((p) => edgeDistance(p, a.poly) <= 40 * tol)
}

/** A point well inside the outline: a vertex may lie on a neighbour's edge. */
function interiorPoint(poly: P2[], box: [P2, P2]): P2 {
  let best: P2 = poly[0]
  let wide = 0
  for (const f of [0.5, 0.31, 0.73, 0.137, 0.891]) {
    const y = box[0][1] + (box[1][1] - box[0][1]) * f
    const xs: number[] = []
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]
      const [xj, yj] = poly[j]
      if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi)
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > wide) {
        wide = xs[i + 1] - xs[i]
        best = [(xs[i] + xs[i + 1]) / 2, y]
      }
    }
  }
  return best
}

function edgeDistance(q: P2, poly: P2[]): number {
  let d = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]
    const u: P2 = [poly[i][0] - a[0], poly[i][1] - a[1]]
    const L = u[0] * u[0] + u[1] * u[1]
    const t = L ? Math.max(0, Math.min(1, ((q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1]) / L)) : 0
    const x = q[0] - a[0] - u[0] * t
    const y = q[1] - a[1] - u[1] * t
    d = Math.min(d, x * x + y * y)
  }
  return Math.sqrt(d)
}

/** Whether a lies partly inside and partly outside b (touching does not count). */
function crosses(a: P2[], b: P2[], box: [P2, P2]): boolean {
  const tol = 2e-3 * Math.max(box[1][0] - box[0][0], box[1][1] - box[0][1])
  let isIn = false
  let isOut = false
  // Middles of long edges too: a bar across a plate has all its corners outside.
  for (let i = 0; i < a.length; i++) {
    const n = a[(i + 1) % a.length]
    for (const f of [0, 0.25, 0.5, 0.75]) {
      const q: P2 = [a[i][0] + (n[0] - a[i][0]) * f, a[i][1] + (n[1] - a[i][1]) * f]
      const side = inside(q, b)
      if (side ? isIn : isOut) continue
      if (edgeDistance(q, b) <= tol) continue
      if (side) isIn = true
      else isOut = true
      if (isIn && isOut) return true
    }
  }
  return false
}

/** An outline through any affine map: circles and arcs stay so when it keeps shapes, else they become curves. */
function transformSegs(segs: Seg[], m: M): Seg[] {
  const f = (p: P2) => apply(m, p)
  if (keepsShape(m)) return segs.map((s) => mapSeg(s, f))
  return segs.flatMap((s) => (s.kind === 'arc' ? arcCubics(s) : [s])).map((s) => mapSeg(s, f))
}

function transformLoop(l: VLoop, m: M): VLoop {
  if (l.kind === 'path') return { kind: 'path', segs: transformSegs(l.segs, m) }
  if (keepsShape(m)) return { kind: 'circle', c: apply(m, l.c), r: l.r * Math.hypot(m[0], m[1]) }
  const at = (dx: number, dy: number): P2 => [l.c[0] + dx * l.r, l.c[1] + dy * l.r]
  const h = Math.SQRT1_2
  return { kind: 'path', segs: closeUp(transformSegs([{ kind: 'arc', a: at(1, 0), m: at(0, 1), b: at(-1, 0) }, { kind: 'arc', a: at(-1, 0), m: at(-h, -h), b: at(1, 0) }], m)) }
}

const keepsShape = (m: M) => {
  const x = Math.hypot(m[0], m[1])
  const y = Math.hypot(m[2], m[3])
  return Math.abs(x - y) <= 1e-9 * x && Math.abs(m[0] * m[2] + m[1] * m[3]) <= 1e-9 * x * y
}

function arcCubics(s: Extract<Seg, { kind: 'arc' }>): Seg[] {
  const c = circleThrough(s.a, s.m, s.b)
  if (!c) return [{ kind: 'line', a: s.a, b: s.b }]
  const ang = (p: P2) => Math.atan2(p[1] - c.c[1], p[0] - c.c[0])
  const ccw = norm(ang(s.m) - ang(s.a)) < norm(ang(s.b) - ang(s.a))
  const turn = ccw ? norm(ang(s.b) - ang(s.a)) : norm(ang(s.a) - ang(s.b))
  let a = s.a
  return arcToCubics(s.a, c.r, c.r, 0, turn > Math.PI, ccw, s.b).map(([c1, c2, b]) => {
    const seg: Seg = { kind: 'cubic', a, c1, c2, b }
    a = b
    return seg
  })
}

/** Joins loose segments end to end into closed loops (ends within tol). */
function chain(segs: Seg[], tol: number): { loops: VLoop[]; open: { count: number; end: P2 }[] } {
  const live = segs.filter((s) => dist(s.a, s.b) > tol || s.kind !== 'line')
  const used = new Uint8Array(live.length)
  const cell = Math.max(tol * 4, 1e-9)
  const key = (p: P2) => `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`
  const grid = new Map<string, number[]>()
  live.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = key(p)
      const g = grid.get(k)
      if (g) g.push(i)
      else grid.set(k, [i])
    }
  })
  const near = (p: P2): number | undefined => {
    const cx = Math.floor(p[0] / cell)
    const cy = Math.floor(p[1] / cell)
    let best: number | undefined
    let bd = tol
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (used[i]) continue
          const s = live[i]
          const d = Math.min(dist(p, s.a), dist(p, s.b))
          if (d <= bd) {
            bd = d
            best = i
          }
        }
    return best
  }
  const loops: VLoop[] = []
  const open: { count: number; end: P2 }[] = []
  for (let i = 0; i < live.length; i++) {
    if (used[i]) continue
    used[i] = 1
    let run: Seg[] = [live[i]]
    // Forward from the end, then backward from the start.
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const end = dir === 0 ? run[run.length - 1].b : run[0].a
        if (run.length > 1 && dist(end, dir === 0 ? run[0].a : run[run.length - 1].b) <= tol) break
        const j = near(end)
        if (j === undefined) break
        used[j] = 1
        const s = live[j]
        if (dir === 0) run.push(dist(s.a, end) <= dist(s.b, end) ? s : reverseSeg(s))
        else run.unshift(dist(s.b, end) <= dist(s.a, end) ? s : reverseSeg(s))
      }
      if (run.length > 1 && dist(run[run.length - 1].b, run[0].a) <= tol) break
    }
    const closed = dist(run[run.length - 1].b, run[0].a) <= tol && (run.length > 1 || run[0].kind !== 'line')
    if (closed) {
      // Snap the joints so the outline closes exactly.
      run = run.map((s, k) => (k === 0 ? s : { ...s, a: run[k - 1].b }))
      const last = run[run.length - 1]
      run[run.length - 1] = { ...last, b: run[0].a }
      loops.push({ kind: 'path', segs: run })
    } else open.push({ count: run.length, end: run[run.length - 1].b })
  }
  return { loops, open }
}

interface Raw {
  loops: VLoop[]
  open: Seg[]
  /** mm per file unit. */
  mm: number
  units: string
  tol: number
  seen: boolean
  warnings: string[]
}

// ── SVG ────────────────────────────────────────────────────────────────

type M = [number, number, number, number, number, number]
const ID: M = [1, 0, 0, 1, 0, 0]
const mul = (p: M, q: M): M => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]]
const apply = (m: M, p: P2): P2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g

function numbers(s: string): number[] {
  return (s.match(NUM) ?? []).map(Number)
}

export function parseTransform(s: string | undefined): M {
  if (!s) return ID
  let m = ID
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g
  for (let t = re.exec(s); t; t = re.exec(s)) {
    const v = numbers(t[2])
    let n: M = ID
    switch (t[1]) {
      case 'matrix':
        if (v.length >= 6) n = [v[0], v[1], v[2], v[3], v[4], v[5]]
        break
      case 'translate':
        n = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0]
        break
      case 'scale':
        n = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0]
        break
      case 'rotate': {
        const a = ((v[0] ?? 0) * Math.PI) / 180
        const r: M = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]
        if (v.length >= 3) n = mul(mul([1, 0, 0, 1, v[1], v[2]], r), [1, 0, 0, 1, -v[1], -v[2]])
        else n = r
        break
      }
      case 'skewX':
        n = [1, 0, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        n = [1, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
        break
    }
    m = mul(m, n)
  }
  return m
}

/** A length with an SVG unit, in px (96 per inch); undefined for % or nothing. */
function svgLength(s: string | undefined): number | undefined {
  if (!s) return undefined
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(s)
  if (!m) return undefined
  const v = Number(m[1])
  const u = m[2].toLowerCase()
  const px = { '': 1, px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 } as Record<string, number>
  return u in px ? v * px[u] : undefined
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g
  for (let m = re.exec(s); m; m = re.exec(s)) out[m[1]] = m[3] ?? m[4] ?? ''
  return out
}

/** One property of an element: its style (and its classes' rules) before the attribute. */
function styleOf(a: Record<string, string>, name: string, classes: Map<string, string>): string | undefined {
  const css = `${(a.class ?? '').split(/\s+/).map((c) => classes.get(c) ?? '').join(';')};${a.style ?? ''}`
  let v: string | undefined
  for (const d of css.split(';')) {
    const i = d.indexOf(':')
    if (i > 0 && d.slice(0, i).trim() === name) v = d.slice(i + 1).trim()
  }
  return v ?? a[name]
}

/** Rules of plain class selectors in <style> (Illustrator writes its styles there). */
function classRules(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const st of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style\s*>/gi))
    for (const r of st[1].replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g))
      for (const sel of r[1].split(',')) {
        const c = /^\s*\.([\w-]+)\s*$/.exec(sel)?.[1]
        if (c) out.set(c, `${out.get(c) ?? ''};${r[2]}`)
      }
  return out
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const unescapeXML = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/** The viewBox on the page: scaled evenly and placed by preserveAspectRatio (default xMidYMid meet). */
function fitViewBox(par: string | undefined, sx: number, sy: number, w: number, h: number): { sx: number; sy: number; tx: number; ty: number } {
  if (/^\s*none\b/.test(par ?? '')) return { sx, sy, tx: 0, ty: 0 }
  const s = /\bslice\b/.test(par ?? '') ? Math.max(sx, sy) : Math.min(sx, sy)
  const al = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(par ?? '')
  const f = (k: string | undefined) => (k === 'Min' ? 0 : k === 'Max' ? 1 : 0.5)
  return { sx: s, sy: s, tx: (w * sx - w * s) * f(al?.[1]), ty: (h * sy - h * s) * f(al?.[2]) }
}

const SKIP = new Set(['defs', 'clippath', 'mask', 'symbol', 'marker', 'pattern', 'style', 'script', 'title', 'desc', 'metadata', 'text', 'lineargradient', 'radialgradient', 'filter'])

function readSVG(text: string, opts: VectorOptions, what: string): Raw {
  const warnings: string[] = []
  const loops: VLoop[] = []
  const open: Seg[] = []
  const stack: { m: M; skip: boolean; take: boolean; tag: string; size: number; anchor: string }[] = []
  const classes = classRules(text.replace(/<!--[\s\S]*?-->/g, ''))
  // Without a height the page has no bottom edge: the drawing's own is used.
  let noBottom = false
  let texts = 0
  const missing = new Set<string>()
  let m0: M | undefined
  let units = ''
  let mm = 1
  let seen = false
  let found = opts.id === undefined
  const ignored = new Map<string, number>()
  const body = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  const re = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>/g
  for (let t = re.exec(body); t; t = re.exec(body)) {
    const closing = !!t[1]
    const tag = t[2].replace(/^.*:/, '').toLowerCase()
    if (closing) {
      while (stack.length) if (stack.pop()!.tag === tag) break
      continue
    }
    const a = attrs(t[3])
    const selfClose = !!t[4]
    const parent = stack[stack.length - 1]
    const hidden = styleOf(a, 'display', classes) === 'none'
    let m = parent?.m ?? ID
    if (tag === 'svg' && !m0) {
      // Units: the viewBox maps to width × height; without width, user units are px (96 per inch).
      const vb = a.viewBox ? numbers(a.viewBox) : undefined
      const w = svgLength(a.width)
      const h = svgLength(a.height)
      const pxmm = 25.4 / 96
      let sx = pxmm
      let sy = pxmm
      let ox = 0
      let oy = 0
      let tx = 0
      let ty = 0
      let H = h
      if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        if (w !== undefined) sx = (w / vb[2]) * pxmm
        if (h !== undefined) sy = (h / vb[3]) * pxmm
        else if (w !== undefined) sy = sx
        if (w === undefined && h !== undefined) sx = sy
        const hmm = vb[3] * sy
        if (w !== undefined && h !== undefined) ({ sx, sy, tx, ty } = fitViewBox(a.preserveAspectRatio, sx, sy, vb[2], vb[3]))
        ox = vb[0]
        oy = vb[1]
        H = hmm / sy
      }
      // Flip Y so the drawing reads upright, with the page's bottom-left corner at 0, 0.
      m0 = [sx, 0, 0, -sy, tx - ox * sx, ((H ?? 0) + oy) * sy - ty]
      noBottom = H === undefined
      mm = 1
      units = /mm\s*$/i.test(a.width ?? '') ? 'mm (width/viewBox)' : w !== undefined && vb ? 'width/viewBox' : 'px at 96 dpi'
      m = m0
    }
    if (a.transform) m = mul(m, parseTransform(a.transform))
    const skip = (parent?.skip ?? false) || SKIP.has(tag) || hidden
    const take = (parent?.take ?? opts.id === undefined) || (opts.id !== undefined && a.id === opts.id)
    if (opts.id !== undefined && a.id === opts.id) found = true
    const size = fontSize(styleOf(a, 'font-size', classes), parent?.size ?? 16)
    const anchor = styleOf(a, 'text-anchor', classes) ?? parent?.anchor ?? 'start'
    if (!selfClose) stack.push({ m, skip, take, tag, size, anchor })
    if (tag === 'text' && !selfClose && take && !hidden && !parent?.skip) {
      const end = body.slice(re.lastIndex).search(/<\s*\/\s*(?:[\w.-]+:)?text\s*>/i)
      const inner = body.slice(re.lastIndex, end < 0 ? undefined : re.lastIndex + end)
      if (!inner.replace(/<[^>]*>/g, '').trim()) continue
      texts++
      if (opts.lettering && svgText(inner, a, m, size, anchor, classes, opts.lettering, loops, missing)) seen = true
      continue
    }
    if (skip || !take) continue
    const before = loops.length + open.length
    const L = (k: string) => svgLength(a[k]) ?? 0
    switch (tag) {
      case 'path':
        if (a.d) pathData(a.d, m, loops, open, warnings)
        break
      case 'rect': {
        const w = L('width')
        const h = L('height')
        if (w <= 0 || h <= 0) break
        let rx = a.rx !== undefined ? L('rx') : a.ry !== undefined ? L('ry') : 0
        let ry = a.ry !== undefined ? L('ry') : rx
        rx = Math.min(rx, w / 2)
        ry = Math.min(ry, h / 2)
        const x = L('x')
        const y = L('y')
        const d = rx > 0 && ry > 0
          ? `M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`
          : `M${x},${y} H${x + w} V${y + h} H${x} Z`
        pathData(d, m, loops, open, warnings)
        break
      }
      case 'circle':
      case 'ellipse': {
        const rx = tag === 'circle' ? L('r') : L('rx')
        const ry = tag === 'circle' ? L('r') : L('ry')
        if (rx <= 0 || ry <= 0) break
        const cx = L('cx')
        const cy = L('cy')
        pathData(`M${cx + rx},${cy} A${rx},${ry} 0 0 1 ${cx},${cy + ry} A${rx},${ry} 0 0 1 ${cx - rx},${cy} A${rx},${ry} 0 0 1 ${cx},${cy - ry} A${rx},${ry} 0 0 1 ${cx + rx},${cy} Z`, m, loops, open, warnings)
        break
      }
      case 'polygon':
      case 'polyline': {
        const v = numbers(a.points ?? '')
        if (v.length < 4) break
        let d = `M${v[0]},${v[1]}`
        for (let i = 2; i + 1 < v.length; i += 2) d += ` L${v[i]},${v[i + 1]}`
        pathData(tag === 'polygon' ? d + ' Z' : d, m, loops, open, warnings)
        break
      }
      case 'line':
        pathData(`M${L('x1')},${L('y1')} L${L('x2')},${L('y2')}`, m, loops, open, warnings)
        break
      case 'use':
      case 'image':
        ignored.set(tag, (ignored.get(tag) ?? 0) + 1)
        break
    }
    if (loops.length + open.length > before) seen = true
  }
  if (!found) throw new Error(`${what}: no element with id "${opts.id}" in the SVG; give the id of a path or group (open the file in a text editor or Inkscape's XML editor to see the ids)`)
  if (!m0) throw new Error(`${what}: it is not an SVG file (no <svg> element)`)
  for (const [tag, n] of ignored) warnings.push(`${n} <${tag}> element${n === 1 ? '' : 's'} left out (${tag === 'use' ? 'unlink clones in Inkscape: Edit → Clone → Unlink' : 'raster images have no outline; trace them to paths'})`)
  if (texts) warnings.push(textWarning(texts, !!opts.lettering, missing, 'convert it to paths (Inkscape: Path → Object to Path)'))
  if (noBottom && loops.length) {
    let y = Infinity
    for (const l of loops) for (const q of polyOf(l)) y = Math.min(y, q[1])
    const up: M = [1, 0, 0, 1, 0, -y]
    return { loops: loops.map((l) => transformLoop(l, up)), open: transformSegs(open, up), mm, units, tol: 1e-3, seen, warnings }
  }
  return { loops, open, mm, units, tol: 1e-3, seen, warnings }
}

function textWarning(n: number, drawn: boolean, missing: Set<string>, fix: string): string {
  const what = `${n} text${n === 1 ? '' : 's'}`
  if (!drawn) return `${what} left out: letters: true draws text as outlines in Ket's font; to keep the original font, ${fix}`
  return `${what} drawn in Ket's font (IBM Plex Mono), so widths differ from the original; to keep its font, ${fix}${missing.size ? `. The font has no ${[...missing].map((c) => `"${c}"`).join(', ')}: left out` : ''}`
}

function fontSize(v: string | undefined, parent: number): number {
  const rel = /^\s*([\d.]+)\s*(em|%)\s*$/.exec(v ?? '')
  if (rel) return parent * Number(rel[1]) * (rel[2] === '%' ? 0.01 : 1)
  return svgLength(v) ?? parent
}

/** The outlines of a <text> element: its own characters and its tspans, each line placed by text-anchor. */
function svgText(inner: string, a: Record<string, string>, m: M, size: number, anchor: string, classes: Map<string, string>, lettering: Lettering, loops: VLoop[], missing: Set<string>): boolean {
  type Style = { size: number; anchor: string }
  const first = (v: string | undefined) => svgLength(v?.trim().split(/[\s,]+/)[0])
  const shift = (v: string | undefined, em: number) => {
    const rel = /^\s*([+-]?[\d.]+)em\s*$/.exec(v ?? '')
    return rel ? Number(rel[1]) * em : (first(v) ?? 0)
  }
  const lines: { x: number; y: number; anchor: string; parts: { t: ReturnType<Lettering>; s: number; dx: number; y: number }[] }[] = []
  const stack: Style[] = [{ size, anchor }]
  let y = (first(a.y) ?? 0) + shift(a.dy, size)
  let dx = 0
  let space = true
  const start = (x: number, anc: string) => lines.push({ x, y, anchor: anc, parts: [] })
  start((first(a.x) ?? 0) + shift(a.dx, size), anchor)
  for (const t of inner.matchAll(/<\s*(\/?)\s*([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>|([^<]+)/g)) {
    if (t[5] !== undefined) {
      let str = unescapeXML(t[5].replace(/\s+/g, ' '))
      if (space) str = str.replace(/^ /, '')
      if (!str) continue
      space = str.endsWith(' ')
      const st = stack[stack.length - 1]
      const g = lettering(str)
      for (const c of g.missing) missing.add(c)
      lines[lines.length - 1].parts.push({ t: g, s: st.size * g.capHeight, dx, y })
      dx = 0
    } else if (t[1]) {
      if (stack.length > 1) stack.pop()
    } else {
      const b = attrs(t[3])
      const up = stack[stack.length - 1]
      const st = { size: fontSize(styleOf(b, 'font-size', classes), up.size), anchor: styleOf(b, 'text-anchor', classes) ?? up.anchor }
      if (!t[4]) stack.push(st)
      const x = first(b.x)
      y = (first(b.y) ?? y) + shift(b.dy, st.size)
      if (x !== undefined) {
        start(x + shift(b.dx, st.size), st.anchor)
        space = true
      } else dx += shift(b.dx, st.size)
    }
  }
  const before = loops.length
  for (const l of lines) {
    const width = l.parts.reduce((w, q) => w + q.dx + q.t.advance * q.s, 0)
    let x = l.x - (l.anchor === 'middle' ? width / 2 : l.anchor === 'end' ? width : 0)
    for (const q of l.parts) {
      x += q.dx
      for (const loop of q.t.loops) loops.push(transformLoop(loop, mul(m, [q.s, 0, 0, -q.s, x, q.y])))
      x += q.t.advance * q.s
    }
  }
  return loops.length > before
}

/** SVG path data (M L H V C S Q T A Z, absolute and relative) into loops (closed subpaths) and open segments. */
function pathData(d: string, m: M, loops: VLoop[], open: Seg[], warnings: string[]) {
  let i = 0
  const n = d.length
  const ws = () => {
    while (i < n && /[\s,]/.test(d[i])) i++
  }
  const num = (): number => {
    ws()
    NUM.lastIndex = i
    const r = NUM.exec(d)
    if (!r || r.index !== i) throw new Error(`bad number in path data near "${d.slice(i, i + 12)}"`)
    i += r[0].length
    return Number(r[0])
  }
  const flag = (): boolean => {
    ws()
    const c = d[i++]
    if (c !== '0' && c !== '1') throw new Error(`bad arc flag in path data near "${d.slice(i - 1, i + 11)}"`)
    return c === '1'
  }
  let cur: P2 = [0, 0]
  let start: P2 = [0, 0]
  let segs: Seg[] = []
  let lastC2: P2 | undefined
  let lastQ: P2 | undefined
  const T = (p: P2) => apply(m, p)
  const flush = (closed: boolean) => {
    if (!segs.length) return
    if (closed) {
      if (dist(cur, start) > 1e-12) segs.push({ kind: 'line', a: T(cur), b: T(start) })
      loops.push({ kind: 'path', segs: closeUp(segs) })
    } else open.push(...segs)
    segs = []
  }
  const line = (to: P2) => {
    if (dist(cur, to) > 1e-12) segs.push({ kind: 'line', a: T(cur), b: T(to) })
    cur = to
  }
  const cubic = (c1: P2, c2: P2, to: P2) => {
    segs.push({ kind: 'cubic', a: T(cur), c1: T(c1), c2: T(c2), b: T(to) })
    lastC2 = c2
    cur = to
  }
  let cmd = ''
  try {
    while (i < n) {
      ws()
      if (i >= n) break
      if (/[A-Za-z]/.test(d[i])) cmd = d[i++]
      else if (!cmd) throw new Error(`path data must start with M (near "${d.slice(i, i + 12)}")`)
      const rel = cmd === cmd.toLowerCase()
      const C = cmd.toUpperCase()
      const pt = (): P2 => {
        const x = num()
        const y = num()
        return rel ? [cur[0] + x, cur[1] + y] : [x, y]
      }
      const keepC = C === 'C' || C === 'S'
      const keepQ = C === 'Q' || C === 'T'
      switch (C) {
        case 'M': {
          flush(false)
          cur = pt()
          start = cur
          // Further pairs after M are lines.
          cmd = rel ? 'l' : 'L'
          break
        }
        case 'Z':
          flush(true)
          cur = start
          // A number right after Z would loop forever on the same command.
          cmd = ''
          break
        case 'L':
          line(pt())
          break
        case 'H': {
          const x = num()
          line([rel ? cur[0] + x : x, cur[1]])
          break
        }
        case 'V': {
          const y = num()
          line([cur[0], rel ? cur[1] + y : y])
          break
        }
        case 'C': {
          const c1 = pt()
          const c2 = pt()
          const to = pt()
          cubic(c1, c2, to)
          break
        }
        case 'S': {
          const c1: P2 = lastC2 ? [2 * cur[0] - lastC2[0], 2 * cur[1] - lastC2[1]] : cur
          const c2 = pt()
          const to = pt()
          cubic(c1, c2, to)
          break
        }
        case 'Q':
        case 'T': {
          const q: P2 = C === 'Q' ? pt() : lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur
          const to = pt()
          const from = cur
          cubic([from[0] + (2 / 3) * (q[0] - from[0]), from[1] + (2 / 3) * (q[1] - from[1])], [to[0] + (2 / 3) * (q[0] - to[0]), to[1] + (2 / 3) * (q[1] - to[1])], to)
          lastQ = q
          break
        }
        case 'A': {
          const rx = num()
          const ry = num()
          const phi = num()
          const large = flag()
          const sweep = flag()
          const to = pt()
          for (const c of arcToCubics(cur, rx, ry, phi, large, sweep, to)) cubic(c[0], c[1], c[2])
          cur = to
          break
        }
        default:
          throw new Error(`unknown path command "${cmd}"`)
      }
      if (!keepC) lastC2 = undefined
      if (!keepQ) lastQ = undefined
    }
  } catch (e) {
    warnings.push(`a path was read up to an error: ${(e as Error).message}`)
  }
  flush(false)
}

/** The last segment ends exactly where the first starts. */
function closeUp(segs: Seg[]): Seg[] {
  const last = segs[segs.length - 1]
  segs[segs.length - 1] = { ...last, b: segs[0].a }
  return segs
}

/** An SVG elliptical arc as cubic Béziers (at most 90° each), endpoint parameterization (SVG 1.1 F.6.5). */
function arcToCubics(p0: P2, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, p1: P2): [P2, P2, P2][] {
  if (dist(p0, p1) < 1e-12) return []
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  if (rx < 1e-12 || ry < 1e-12) return [[p0, p1, p1]]
  const phi = (phiDeg * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (p0[0] - p1[0]) / 2
  const dy = (p0[1] - p1[1]) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lam > 1) {
    rx *= Math.sqrt(lam)
    ry *= Math.sqrt(lam)
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  let co = Math.sqrt(Math.max(0, num / den))
  if (large === sweep) co = -co
  const cxp = (co * rx * y1) / ry
  const cyp = (-co * ry * x1) / rx
  const cx = cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2
  const cy = sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
  let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
  if (!sweep && dt > 0) dt -= 2 * Math.PI
  if (sweep && dt < 0) dt += 2 * Math.PI
  const parts = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9))
  const step = dt / parts
  const k = (4 / 3) * Math.tan(step / 4)
  const at = (t: number): P2 => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos]
  const tan = (t: number): P2 => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos]
  const out: [P2, P2, P2][] = []
  let a = t1
  for (let i = 0; i < parts; i++) {
    const b = a + step
    const pa = at(a)
    const pb = i === parts - 1 ? p1 : at(b)
    const ta = tan(a)
    const tb = tan(b)
    out.push([[pa[0] + k * ta[0], pa[1] + k * ta[1]], [pb[0] - k * tb[0], pb[1] - k * tb[1]], pb])
    a = b
  }
  return out
}

// ── DXF ────────────────────────────────────────────────────────────────

const INSUNITS: Record<number, [number, string]> = {
  0: [1, 'unitless (read as mm)'],
  1: [25.4, 'inches'],
  2: [304.8, 'feet'],
  4: [1, 'mm'],
  5: [10, 'cm'],
  6: [1000, 'm'],
  8: [25.4e-6, 'microinches'],
  9: [0.0254, 'mils'],
  10: [914.4, 'yards'],
  13: [1e-3, 'microns'],
  14: [100, 'decimeters'],
}

function readDXF(text: string, opts: VectorOptions, what: string): Raw {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/)
  const pairs: [number, string][] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim())
    if (!Number.isInteger(code)) throw new Error(`${what}: it is not an ASCII DXF (line ${i + 1} is not a group code); save it as ASCII DXF (binary DXF is not read)`)
    pairs.push([code, lines[i + 1].trim()])
  }
  const warnings: string[] = []
  // $INSUNITS in the header.
  let mm = 1
  let units = 'unitless (read as mm)'
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS') {
      const v = Number(pairs[i + 1]?.[1])
      const u = INSUNITS[v]
      if (u) [mm, units] = u
      else warnings.push(`$INSUNITS ${v} is not a length unit Ket knows; read as mm (use scale)`)
      break
    }
  }
  const start = pairs.findIndex((p, i) => p[0] === 2 && p[1] === 'ENTITIES' && pairs[i - 1]?.[0] === 0)
  if (start < 0) throw new Error(`${what}: the DXF has no ENTITIES section`)
  const all = section(pairs, start)
  // Paper space (group 67) holds title blocks and sheet frames, not the part.
  const model = all.filter((x) => !x.g.some((p) => p[0] === 67 && Number(p[1]) === 1))
  const ents = model.length ? model : all
  const sheet = all.length - ents.length
  if (sheet) warnings.push(`${sheet} paper space entit${sheet === 1 ? 'y is' : 'ies are'} left out (sheet frame, title block)`)
  const blocks = readBlocks(pairs)
  const layers = opts.layer === undefined ? undefined : new Set(Array.isArray(opts.layer) ? opts.layer : [opts.layer])
  const allLayers = new Set<string>()
  const loops: VLoop[] = []
  const open: Seg[] = []
  const ignored = new Map<string, number>()
  const skip = (t: string) => ignored.set(t, (ignored.get(t) ?? 0) + 1)
  const noBlock = new Set<string>()
  const missing = new Set<string>()
  let texts = 0
  let placed = 0
  let seen = false
  drawEntities(ents, ID, undefined, [])
  if (layers && !seen) throw new Error(`${what}: no shapes on layer ${[...layers].join(', ')}; the DXF has layers ${[...allLayers].join(', ') || '(none)'}`)
  const left = [...ignored].filter(([t]) => !['POINT', 'ATTDEF', 'VIEWPORT'].includes(t))
  if (left.length) warnings.push(`left out ${left.map(([t, n]) => `${n} ${t}`).join(', ')}`)
  if (noBlock.size) warnings.push(`block${noBlock.size === 1 ? '' : 's'} ${[...noBlock].join(', ')} not in the file (an external reference: bind it in the CAD program)`)
  if (texts) warnings.push(textWarning(texts, !!opts.lettering, missing, 'convert it to outlines in the CAD program (TXTEXP)'))
  if (!layers && allLayers.size > 1) warnings.push(`read every layer (${[...allLayers].join(', ')}); give layer to take only the outline`)
  // Ends that miss by a little are joined: 1 µm in file units, or 1e-6 of the drawing.
  return { loops, open, mm, units, tol: Math.max(1e-6, 1e-3 / mm), seen, warnings }

  /** Draws entities through m: the drawing itself, or a block where an INSERT places it (on its layer for layer 0). */
  function drawEntities(ents: Entity[], m: M, insertLayer: string | undefined, inside: string[]) {
    const out = { loops: [] as VLoop[], open: [] as Seg[] }
    for (let e = 0; e < ents.length; e++) {
      const own = ents[e].g.find((p) => p[0] === 8)?.[1] ?? '0'
      const layer = own === '0' && insertLayer !== undefined ? insertLayer : own
      if (ents[e].type === 'INSERT') {
        insert(ents[e].g, m, layer, inside)
        continue
      }
      if (ents[e].type !== 'VERTEX' && ents[e].type !== 'SEQEND') allLayers.add(layer)
      e = drawEntity(ents, e, !layers || layers.has(layer), out)
    }
    if (out.loops.length + out.open.length) seen = true
    for (const l of out.loops) loops.push(transformLoop(l, m))
    for (const s of transformSegs(out.open, m)) open.push(s)
  }

  function insert(g: [number, string][], m: M, layer: string, inside: string[]) {
    const name = g.find((p) => p[0] === 2)?.[1] ?? ''
    const key = name.toLowerCase()
    const b = blocks.get(key)
    if (!b) {
      noBlock.add(`"${name}"`)
      return
    }
    // A block cannot hold itself; a broken file could.
    if (inside.includes(key)) return
    const a = (get(g, 50) * Math.PI) / 180
    const cols = Math.max(1, get(g, 70, 1))
    const rows = Math.max(1, get(g, 71, 1))
    const flip: M = get(g, 230, 1) < 0 ? [-1, 0, 0, 1, 0, 0] : ID
    const at = mul(mul(m, flip), [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), get(g, 10), get(g, 20)])
    const sx = get(g, 41, 1)
    const sy = get(g, 42, 1)
    if (!sx || !sy) return
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (++placed > MAX_INSERTS) throw new Error(`${what}: the DXF places more than ${MAX_INSERTS} blocks; pick the layer that holds the outline with layer, or explode only the blocks you need`)
        drawEntities(b.ents, mul(at, [sx, 0, 0, sy, c * get(g, 44) - b.base[0] * sx, r * get(g, 45) - b.base[1] * sy]), layer, [...inside, key])
      }
  }

  /** Draws the entity at e into out when take; returns the index of its last record. */
  function drawEntity(ents: Entity[], e: number, take: boolean, out: { loops: VLoop[]; open: Seg[] }): number {
    const { loops, open } = out
    const { type, g } = ents[e]
    if (!take) {
      if (type === 'POLYLINE') while (e + 1 < ents.length && ents[e + 1].type !== 'SEQEND') e++
      return e
    }
    // Entities drawn in a mirrored object coordinate system (extrusion 0, 0, -1) have X flipped.
    // Only CIRCLE, ARC, LWPOLYLINE and 2D POLYLINE are in that system; LINE, ELLIPSE and SPLINE are in world coordinates.
    const fx = get(g, 230, 1) < 0 ? -1 : 1
    const P = (x: number, y: number): P2 => [x * fx, y]
    const W = (x: number, y: number): P2 => [x, y]
    switch (type) {
      case 'LINE':
        open.push({ kind: 'line', a: W(get(g, 10), get(g, 20)), b: W(get(g, 11), get(g, 21)) })
        break
      case 'CIRCLE': {
        const r = get(g, 40)
        if (r > 0) loops.push({ kind: 'circle', c: P(get(g, 10), get(g, 20)), r })
        break
      }
      case 'ARC': {
        const cx = get(g, 10)
        const cy = get(g, 20)
        const r = get(g, 40)
        const a0 = (get(g, 50) * Math.PI) / 180
        let a1 = (get(g, 51) * Math.PI) / 180
        if (a1 <= a0) a1 += 2 * Math.PI
        const am = (a0 + a1) / 2
        const at = (t: number) => P(cx + r * Math.cos(t), cy + r * Math.sin(t))
        // Equal start and end angles make a full circle, which has no start-to-end arc to draw.
        if (r > 0 && Math.abs(a1 - a0 - 2 * Math.PI) < 1e-9) loops.push({ kind: 'circle', c: P(cx, cy), r })
        else if (r > 0) open.push({ kind: 'arc', a: at(a0), m: at(am), b: at(a1) })
        break
      }
      case 'ELLIPSE': {
        const c: P2 = [get(g, 10), get(g, 20)]
        const maj: P2 = [get(g, 11), get(g, 21)]
        const ratio = get(g, 40, 1)
        const t0 = get(g, 41, 0)
        let t1 = get(g, 42, 2 * Math.PI)
        if (t1 <= t0) t1 += 2 * Math.PI
        // The minor axis is extrusion × major: a -Z extrusion runs the ellipse the other way round.
        const min: P2 = [-maj[1] * ratio * fx, maj[0] * ratio * fx]
        const at = (t: number) => W(c[0] + maj[0] * Math.cos(t) + min[0] * Math.sin(t), c[1] + maj[1] * Math.cos(t) + min[1] * Math.sin(t))
        const n = Math.max(8, Math.ceil(((t1 - t0) / (2 * Math.PI)) * 64))
        const segs: Seg[] = []
        for (let i = 0; i < n; i++) segs.push({ kind: 'line', a: at(t0 + ((t1 - t0) * i) / n), b: at(t0 + ((t1 - t0) * (i + 1)) / n) })
        if (Math.abs(t1 - t0 - 2 * Math.PI) < 1e-9) loops.push({ kind: 'path', segs: closeUp(segs) })
        else open.push(...segs)
        break
      }
      case 'LWPOLYLINE': {
        const closed = (get(g, 70) & 1) === 1
        const vs: { p: P2; bulge: number }[] = []
        for (const [c, v] of g) {
          if (c === 10) vs.push({ p: [Number(v), 0], bulge: 0 })
          else if (c === 20 && vs.length) vs[vs.length - 1].p[1] = Number(v)
          else if (c === 42 && vs.length) vs[vs.length - 1].bulge = Number(v)
        }
        polyline(vs.map((x) => ({ p: P(x.p[0], x.p[1]), bulge: x.bulge * fx })), closed, loops, open)
        break
      }
      case 'POLYLINE': {
        const flags = get(g, 70)
        if (flags & (16 | 64)) {
          skip('POLYLINE mesh')
          while (e + 1 < ents.length && ents[e + 1].type !== 'SEQEND') e++
          break
        }
        const vs: { p: P2; bulge: number }[] = []
        // A 3D polyline (flag 8) has world coordinates.
        const V = flags & 8 ? W : P
        const bf = flags & 8 ? 1 : fx
        while (e + 1 < ents.length && ents[e + 1].type === 'VERTEX') {
          e++
          const vg = ents[e].g
          vs.push({ p: V(get(vg, 10), get(vg, 20)), bulge: get(vg, 42) * bf })
        }
        polyline(vs, (flags & 1) === 1, loops, open)
        break
      }
      case 'SPLINE': {
        const closed = (get(g, 70) & 1) === 1
        const deg = get(g, 71, 3)
        const knots = g.filter((p) => p[0] === 40).map((p) => Number(p[1]))
        const ctrl: P2[] = []
        const fit: P2[] = []
        for (let i = 0; i < g.length; i++) {
          if (g[i][0] === 10) ctrl.push(W(Number(g[i][1]), Number(g.find((p, j) => j > i && p[0] === 20)?.[1] ?? 0)))
          if (g[i][0] === 11) fit.push(W(Number(g[i][1]), Number(g.find((p, j) => j > i && p[0] === 21)?.[1] ?? 0)))
        }
        const weights = g.filter((p) => p[0] === 41).map((p) => Number(p[1]))
        const pts = ctrl.length >= deg + 1 && knots.length === ctrl.length + deg + 1 ? sampleBSpline(ctrl, knots, deg, weights.length === ctrl.length ? weights : undefined) : fit.length >= 2 ? fit : ctrl
        if (pts.length < 2) break
        const segs: Seg[] = []
        for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > 1e-12) segs.push({ kind: 'line', a: pts[i], b: pts[i + 1] })
        if (closed && dist(pts[0], pts[pts.length - 1]) > 1e-12) segs.push({ kind: 'line', a: pts[pts.length - 1], b: pts[0] })
        if (closed && segs.length > 1) loops.push({ kind: 'path', segs: closeUp(segs) })
        else open.push(...segs)
        break
      }
      case 'VERTEX':
      case 'SEQEND':
        break
      case 'TEXT':
      case 'ATTRIB':
      case 'MTEXT':
        texts++
        if (opts.lettering) for (const l of dxfText(type, g, fx, opts.lettering, missing)) loops.push(l)
        break
      default:
        skip(type)
    }
    return e
  }
}

type Entity = { type: string; g: [number, string][] }

/** More placed blocks than this is not a part outline. */
const MAX_INSERTS = 20_000

const get = (g: [number, string][], code: number, fb = 0) => {
  const x = g.find((p) => p[0] === code)
  return x ? Number(x[1]) : fb
}

/** The records of the section whose name is at start, split at each group 0. */
function section(pairs: [number, string][], start: number): Entity[] {
  const out: Entity[] = []
  for (let i = start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i]
    if (c === 0) {
      if (v === 'ENDSEC') break
      out.push({ type: v, g: [] })
    } else out[out.length - 1]?.g.push([c, v])
  }
  return out
}

function readBlocks(pairs: [number, string][]): Map<string, { base: P2; ents: Entity[] }> {
  const blocks = new Map<string, { base: P2; ents: Entity[] }>()
  const start = pairs.findIndex((p, i) => p[0] === 2 && p[1] === 'BLOCKS' && pairs[i - 1]?.[0] === 0)
  if (start < 0) return blocks
  let cur: { base: P2; ents: Entity[] } | undefined
  for (const r of section(pairs, start)) {
    if (r.type === 'BLOCK') {
      cur = { base: [get(r.g, 10), get(r.g, 20)], ents: [] }
      // Flags 4 and 8: an external reference, whose shapes are in another file.
      if (!(get(r.g, 70) & 12)) blocks.set((r.g.find((p) => p[0] === 2)?.[1] ?? '').toLowerCase(), cur)
    } else if (r.type === 'ENDBLK') cur = undefined
    else cur?.ents.push(r)
  }
  return blocks
}

/** Outlines of a TEXT, ATTRIB or MTEXT: its height is the cap height. */
function dxfText(type: string, g: [number, string][], fx: number, lettering: Lettering, missing: Set<string>): VLoop[] {
  const h = get(g, 40, 1)
  const raw = g.filter((p) => p[0] === 1 || (type === 'MTEXT' && p[0] === 3)).map((p) => p[1]).join('')
  const special = (s: string) =>
    s
      .replace(/\\U\+([\da-f]{4})/gi, (_, c: string) => String.fromCharCode(parseInt(c, 16)))
      .replace(/%%([cdp])/gi, (_, c: string) => ({ c: 'Ø', d: '°', p: '±' })[c.toLowerCase()]!)
      .replace(/%%[uok]/gi, '')
  let lines: string[]
  let m: M
  let across: number
  let up: (n: number) => number
  const step = (5 / 3) * get(g, 44, 1)
  if (type === 'MTEXT') {
    const plain = special(raw)
      .replace(/\\S([^;]*?)[\^#/]([^;]*);/g, '$1/$2')
      .replace(/\\[ACFHQTWfp][^;\\]*;/g, '')
      .replace(/\\[LlOoKk]/g, '')
      .replace(/\\~/g, ' ')
      .replace(/(^|[^\\])[{}]+/g, '$1')
    lines = plain.split(/\\P/).map((l) => l.replace(/\\([\\{}])/g, '$1'))
    const dir = g.some((p) => p[0] === 11) ? Math.atan2(get(g, 21), get(g, 11)) : (get(g, 50) * Math.PI) / 180
    m = [Math.cos(dir) * h, Math.sin(dir) * h, -Math.sin(dir) * h, Math.cos(dir) * h, get(g, 10), get(g, 20)]
    const attach = get(g, 71, 1) - 1
    across = (attach % 3) / 2
    const row = Math.floor(attach / 3)
    up = (n) => (row === 0 ? -1 : row === 1 ? ((n - 1) * step - 1) / 2 : (n - 1) * step)
  } else {
    lines = [special(raw)]
    const ha = get(g, 72)
    const va = get(g, type === 'ATTRIB' ? 74 : 73)
    // Aligned and fitted text (3, 5) starts at the first point; other alignments use the second.
    const second = (ha !== 0 || va !== 0) && ha !== 3 && ha !== 5
    const a = (get(g, 50) * Math.PI) / 180
    const mirror = get(g, 71)
    const wide = get(g, 41, 1) * (mirror & 2 ? -1 : 1)
    const tall = mirror & 4 ? -1 : 1
    const slant = Math.tan((get(g, 51) * Math.PI) / 180)
    const at: M = [Math.cos(a) * h, Math.sin(a) * h, -Math.sin(a) * h, Math.cos(a) * h, get(g, second ? 11 : 10), get(g, second ? 21 : 20)]
    m = mul(mul([fx, 0, 0, 1, 0, 0], at), [wide, 0, slant * tall, tall, 0, 0])
    across = ha === 1 || ha === 4 ? 0.5 : ha === 2 ? 1 : 0
    up = () => (ha === 4 || va === 2 ? -0.5 : va === 3 ? -1 : 0)
  }
  return lines.flatMap((line, i) => {
    const t = lettering(line)
    for (const c of t.missing) missing.add(c)
    const place = mul(m, [1, 0, 0, 1, -t.advance * across, up(lines.length) - i * step])
    return t.loops.map((l) => transformLoop(l, place))
  })
}

/** Polyline vertices (with bulges: arcs to the next vertex, tan(θ/4), positive counter-clockwise). */
function polyline(vs: { p: P2; bulge: number }[], closed: boolean, loops: VLoop[], open: Seg[]) {
  const segs: Seg[] = []
  const n = vs.length
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = vs[i].p
    const b = vs[(i + 1) % n].p
    const L = dist(a, b)
    if (L < 1e-12) continue
    const bulge = vs[i].bulge
    if (Math.abs(bulge) < 1e-9) segs.push({ kind: 'line', a, b })
    else {
      const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L]
      const s = (bulge * L) / 2
      segs.push({ kind: 'arc', a, m: [(a[0] + b[0]) / 2 + u[1] * s, (a[1] + b[1]) / 2 - u[0] * s], b })
    }
  }
  if (!segs.length) return
  if (closed) loops.push({ kind: 'path', segs: closeUp(segs) })
  else open.push(...segs)
}

/** Points along a B-spline (de Boor), about 8 per control point. */
function sampleBSpline(ctrl: P2[], knots: number[], p: number, weights?: number[]): P2[] {
  const lo = knots[p]
  const hi = knots[ctrl.length]
  const n = Math.max(16, ctrl.length * 8)
  const out: P2[] = []
  for (let s = 0; s <= n; s++) {
    const t = lo + ((hi - lo) * s) / n
    let k = p
    while (k < ctrl.length - 1 && t >= knots[k + 1]) k++
    // Weighted points (x·w, y·w, w): a circle saved as a spline is a rational one.
    const d = Array.from({ length: p + 1 }, (_, j) => {
      const w = weights?.[j + k - p] ?? 1
      return [ctrl[j + k - p][0] * w, ctrl[j + k - p][1] * w, w]
    })
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const den = knots[j + 1 + k - r] - knots[j + k - p]
        const al = den === 0 ? 0 : (t - knots[j + k - p]) / den
        d[j] = d[j].map((v, c) => (1 - al) * d[j - 1][c] + al * v)
      }
    }
    out.push([d[p][0] / d[p][2], d[p][1] / d[p][2]])
  }
  return out
}
