// LDraw parts (the official LDraw.org library): parsing a part with its
// subfiles into triangles and edge lines, and finding its connection points:
// studs and anti-studs, Technic pin holes, axle holes, pins and axles. The
// primitives a part is drawn with name these features (stud.dat,
// peghole.dat, axlehole.dat, connect.dat, axle.dat, ...), so walking the
// file tree with the transforms tells where each one is and which way it
// points.
//
// LDraw units (LDU): 1 LDU = 0.4 mm; -Y is up. Ket: mm, Z up. A point
// (x, y, z) in LDU is (0.4 x, 0.4 z, -0.4 y) in Ket, a proper rotation, so
// triangles keep their winding.

export const LDU = 0.4

/** Attribution the LDraw parts license asks for. */
export const LDRAW_ATTRIBUTION =
  'Part geometry from The LDraw Parts Library (ldraw.org), CC BY 4.0. LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this software.'

/** What a part brings: its files by library path ("parts/3001.dat", "p/stud.dat"). */
export interface LDrawBundle {
  part: string
  main: string
  files: Record<string, string>
}

/**
 * One kind of connection. Male goes into female: stud → antistud,
 * pin → pin_hole, axle → axle_hole (locked: they turn together) or
 * axle → pin_hole (free: the axle turns in it).
 */
export type ConnectorKind = 'stud' | 'antistud' | 'pin_hole' | 'axle_hole' | 'pin' | 'axle'

export const MALE: ConnectorKind[] = ['stud', 'pin', 'axle']

/**
 * A connection point in part coordinates (mm, Ket axes). Studs, antistuds
 * and pins: at is the face they stand on, dir points out of the part (a
 * stud up, an antistud down, a pin toward its tip), length how far they
 * reach. Holes and axles: at is the middle, dir along the axis, length the
 * whole length.
 */
export interface Connector {
  kind: ConnectorKind
  at: [number, number, number]
  dir: [number, number, number]
  length: number
}

export interface LDrawPart {
  part: string
  title: string
  /** Triangles (3 corners each, no sharing), mm, Ket axes. */
  positions: Float32Array
  /** LDraw color per triangle; 16 = the part's own color. */
  colors: Uint16Array
  /** Edge lines (LDraw type 2), pairs of points, mm. */
  edges: Float32Array
  /** Point groups whose convex hulls make the collision body (studs left out: they are added as cylinders). */
  hulls: Float32Array[]
  connectors: Connector[]
  bbox: [[number, number, number], [number, number, number]]
  licenses: string[]
}

type M = number[] // a b c d e f g h i (rows) then x y z

const ID: M = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

function mul(p: M, c: M): M {
  const r = new Array<number>(12)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) r[i * 3 + j] = p[i * 3] * c[j] + p[i * 3 + 1] * c[3 + j] + p[i * 3 + 2] * c[6 + j]
    r[9 + i] = p[i * 3] * c[9] + p[i * 3 + 1] * c[10] + p[i * 3 + 2] * c[11] + p[9 + i]
  }
  return r
}

const apply = (m: M, x: number, y: number, z: number): V3 => [m[0] * x + m[1] * y + m[2] * z + m[9], m[3] * x + m[4] * y + m[5] * z + m[10], m[6] * x + m[7] * y + m[8] * z + m[11]]
const linear = (m: M, x: number, y: number, z: number): V3 => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]
const det = (m: M) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])

type V3 = [number, number, number]

/** LDU, -Y up → mm, Z up. */
const toKet = (p: V3): V3 => [p[0] * LDU, p[2] * LDU, -p[1] * LDU]
const dirToKet = (d: V3): V3 => [d[0], d[2], -d[1]]

export const cleanRef = (r: string) => r.trim().toLowerCase().replace(/\\/g, '/')

/**
 * Connection primitives, in their own coordinates (LDU): center is where the
 * connector is reported (a face for studs and pins, the middle for holes and
 * axles), axis the direction out, len its length along axis before the
 * reference's scaling.
 */
interface Prim {
  kind: ConnectorKind
  center: V3
  axis: V3
  len: number
}

const stud: Prim = { kind: 'stud', center: [0, 0, 0], axis: [0, -1, 0], len: 4 }
// A peg hole rim: 2 LDU deep from its opening at y=0 into +Y; the two rims of one hole are joined below.
const rim: Prim = { kind: 'pin_hole', center: [0, 0, 0], axis: [0, -1, 0], len: 0 }
const wholeHole: Prim = { kind: 'pin_hole', center: [0, 0, 0], axis: [0, -1, 0], len: 20 }
const halfHole: Prim = { kind: 'pin_hole', center: [0, 0, 0], axis: [0, -1, 0], len: 10 }
// Axles and axle holes are 1 LDU tall (y 0..1), scaled to their length.
const axleHole: Prim = { kind: 'axle_hole', center: [0, 0.5, 0], axis: [0, 1, 0], len: 1 }
const bushHole: Prim = { kind: 'axle_hole', center: [0, 0, 0], axis: [0, 0, 1], len: 20 }
const pin1: Prim = { kind: 'pin', center: [0, 0, 0], axis: [0, -1, 0], len: 20 }
const pinHalf: Prim = { kind: 'pin', center: [0, 0, 0], axis: [0, -1, 0], len: 10 }
const axle: Prim = { kind: 'axle', center: [0, 0.5, 0], axis: [0, 1, 0], len: 1 }
// Since 2025 axles are drawn as their perimeter (axlehol8, 1 LDU tall, scaled) with beveled ends (axleend2, y 0.5..2.5).
const axleEnd: Prim = { kind: 'axle', center: [0, 1.25, 0], axis: [0, 1, 0], len: 2.5 }
// The axle end of an axle pin: 20 LDU from y=0 toward -Y.
const axleEnd20: Prim = { kind: 'axle', center: [0, -10, 0], axis: [0, -1, 0], len: 20 }

const PRIMS: Record<string, Prim> = {
  ...Object.fromEntries(['stud', 'stud2', 'stud2a', 'studa', 'stud6', 'stud6a', 'stud9', 'stud10', 'stud15', 'stud-logo', 'stud-logo2', 'stud2-logo', 'stud2-logo2'].map((n) => [`${n}.dat`, stud])),
  ...Object.fromEntries(['peghole', 'peghole2', 'peghole3', 'peghole4', 'peghole5', 'peghole6'].map((n) => [`${n}.dat`, rim])),
  'beamhole.dat': wholeHole,
  'connhole.dat': wholeHole,
  'connhol2.dat': wholeHole,
  'connhol3.dat': wholeHole,
  'beamhol2.dat': halfHole,
  ...Object.fromEntries(['axlehole', 'axlehol4', 'axlehol5', 'axl2hole', 'axl3hole', 'axl4hole'].map((n) => [`${n}.dat`, axleHole])),
  'bush.dat': bushHole,
  'bush0.dat': bushHole,
  ...Object.fromEntries(['connect', 'connect2', 'connect5', 'connect6', 'connect7', 'connect8', 'connect10', 'confric', 'confric2', 'confric4', 'confric5', 'confric6', 'confric10', 'confric11', 'confric12'].map((n) => [`${n}.dat`, pin1])),
  'connect3.dat': pinHalf,
  'connect4.dat': pinHalf,
  'axle.dat': axle,
  'axlehol8.dat': axle,
  'axleend2.dat': axleEnd,
  'axleend20.dat': axleEnd20,
}

const STUDS = new Set(Object.entries(PRIMS).filter(([, p]) => p === stud).map(([n]) => n))

interface Raw {
  pts: number[]
  cols: number[]
  edges: number[]
  conns: (Connector & { rim?: boolean })[]
  licenses: Set<string>
  /** Current hull group (points, LDU). */
  group: number[]
  hulls: number[][]
}

/** Parses a part bundle into triangles, edges, collision hulls and connectors. Throws on a missing file, naming it. */
export function parseLDraw(b: LDrawBundle): LDrawPart {
  const files = new Map<string, string>()
  for (const [k, v] of Object.entries(b.files)) files.set(cleanRef(k), v)
  const lookup = (ref: string): [string, string] => {
    const r = cleanRef(ref)
    for (const p of [r, `parts/${r}`, `p/${r}`]) {
      const t = files.get(p)
      if (t !== undefined) return [p, t]
    }
    throw new Error(`part ${b.part}: ${ref} is missing from its files; add the part again so it is fetched`)
  }
  const raw: Raw = { pts: [], cols: [], edges: [], conns: [], licenses: new Set(), group: [], hulls: [] }
  const [mainPath, mainText] = lookup(b.main)
  walk(mainPath, mainText, ID, false, 16, raw, lookup, 0, false)
  if (raw.group.length) raw.hulls.push(raw.group)

  const n = raw.pts.length / 3
  const positions = new Float32Array(raw.pts.length)
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n; i++) {
    const k = toKet([raw.pts[i * 3], raw.pts[i * 3 + 1], raw.pts[i * 3 + 2]])
    positions.set(k, i * 3)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], k[a])
      hi[a] = Math.max(hi[a], k[a])
    }
  }
  if (!n) throw new Error(`part ${b.part} has no geometry`)
  const edges = new Float32Array(raw.edges.length)
  for (let i = 0; i < raw.edges.length; i += 3) edges.set(toKet([raw.edges[i], raw.edges[i + 1], raw.edges[i + 2]]), i)
  const hulls = raw.hulls.map((g) => {
    const out = new Float32Array(g.length)
    for (let i = 0; i < g.length; i += 3) out.set(toKet([g[i], g[i + 1], g[i + 2]]), i)
    return out
  })
  const title = (mainText.split('\n', 1)[0] ?? '').replace(/^0\s*/, '').trim()
  const bbox: LDrawPart['bbox'] = [lo.map((v) => r3(v)) as V3, hi.map((v) => r3(v)) as V3]
  const connectors = finish(raw.conns, title, bbox)
  return { part: b.part, title, positions, colors: Uint16Array.from(raw.cols), edges, hulls, connectors, bbox, licenses: [...raw.licenses] }
}

const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0

function walk(path: string, text: string, m: M, invert: boolean, color: number, raw: Raw, lookup: (r: string) => [string, string], depth: number, inPrim: boolean, noHull = false) {
  if (depth > 40) throw new Error(`${path}: the files reference each other too deeply`)
  let cw = false
  let invertNext = false
  const flip = det(m) < 0
  // Colors: 16 is the color of the reference, 24 its edge color.
  const col = (c: number) => (c === 16 || c === 24 ? color : c)
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (!f[0]) continue
    if (f[0] === '0') {
      if (f[1] === '!LICENSE') raw.licenses.add(f.slice(2).join(' '))
      else if (f[1] === 'BFC') {
        if (f.includes('CW')) cw = true
        if (f.includes('CCW')) cw = false
        if (f.includes('INVERTNEXT')) invertNext = true
      }
      continue
    }
    if (f[0] === '1' && f.length >= 15) {
      const v = f.slice(2, 14).map(Number)
      if (v.some((x) => !Number.isFinite(x))) continue
      const [x, y, z, a, b, c, d, e, g, h, i, j] = v
      const child = mul(m, [a, b, c, d, e, g, h, i, j, x, y, z])
      const ref = cleanRef(f.slice(14).join(' '))
      const name = ref.split('/').pop()!
      const prim = PRIMS[name]
      // An inverted axle perimeter is the wall of a cross hole, not an axle.
      if (prim && !inPrim && !(prim.kind === 'axle' && invertNext)) addConnector(raw, prim, child)
      const [cp, ct] = lookup(ref)
      // Each top-level reference is its own collision hull (a rim and its tyre, the holes and arms of a beam).
      const top = depth === 0
      const saved = raw.group
      if (top) raw.group = []
      walk(cp, ct, child, invertNext ? !invert : invert, col(Number(f[1])), raw, lookup, depth + 1, inPrim || !!prim, noHull || STUDS.has(name))
      if (top) {
        if (raw.group.length) raw.hulls.push(raw.group)
        raw.group = saved
      }
      invertNext = false
      continue
    }
    if (f[0] === '2' && f.length >= 8) {
      const v = f.slice(2, 8).map(Number)
      if (v.some((q) => !Number.isFinite(q))) continue
      raw.edges.push(...apply(m, v[0], v[1], v[2]), ...apply(m, v[3], v[4], v[5]))
      continue
    }
    if ((f[0] === '3' && f.length >= 11) || (f[0] === '4' && f.length >= 14)) {
      const n = f[0] === '3' ? 3 : 4
      const v = f.slice(2, 2 + n * 3).map(Number)
      if (v.some((q) => !Number.isFinite(q))) continue
      const p = Array.from({ length: n }, (_, k) => apply(m, v[k * 3], v[k * 3 + 1], v[k * 3 + 2]))
      // Outward faces counterclockwise; CW files, mirroring references and INVERTNEXT each flip it.
      const reverse = cw !== (flip !== invert)
      const c = col(Number(f[1]))
      for (const [a, b, d] of n === 3 ? [[0, 1, 2]] : [[0, 1, 2], [0, 2, 3]]) {
        const tri = reverse ? [p[a], p[d], p[b]] : [p[a], p[b], p[d]]
        for (const q of tri) raw.pts.push(q[0], q[1], q[2])
        raw.cols.push(c)
      }
      // Studs are left out of the hulls (the hull of a brick with its studs would fill the space between them); they are added as cylinders.
      if (!noHull) for (const q of p) raw.group.push(q[0], q[1], q[2])
    }
  }
}

function addConnector(raw: Raw, prim: Prim, m: M) {
  const at = apply(m, ...prim.center)
  const ax = linear(m, ...prim.axis)
  const scale = Math.hypot(...ax) || 1
  const dir: V3 = [ax[0] / scale, ax[1] / scale, ax[2] / scale]
  raw.conns.push({
    kind: prim.kind,
    at: toKet(at),
    dir: dirToKet(dir),
    length: prim.len * scale * LDU,
    ...(prim === rim ? { rim: true } : {}),
  })
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/**
 * Joins the two rims of each Technic hole into one hole through its middle,
 * adds anti-studs under bricks, plates and tiles, drops duplicates and sorts
 * them so the indices are stable.
 */
function finish(list: (Connector & { rim?: boolean })[], title: string, bbox: LDrawPart['bbox']): Connector[] {
  const out: Connector[] = []
  const rims = list.filter((c) => c.rim)
  const used = new Set<Connector>()
  for (const a of rims) {
    if (used.has(a)) continue
    used.add(a)
    // The other rim: on the same axis, facing the other way, across the hole.
    let best: Connector | undefined
    let bestD = Infinity
    for (const b of rims) {
      if (used.has(b) || dot(a.dir, b.dir) > -0.99) continue
      const v = sub(b.at, a.at)
      const along = -dot(v, a.dir)
      const off = Math.hypot(v[0] + a.dir[0] * along, v[1] + a.dir[1] * along, v[2] + a.dir[2] * along)
      if (off < 0.05 && along > 0.5 && along < 16.5 && along < bestD) {
        bestD = along
        best = b
      }
    }
    if (best) used.add(best)
    // A lone rim (a blind hole) is 2 LDU deep... use one module (8 mm) as its depth, into the part.
    const depth = best ? bestD : 8
    const mid: V3 = [a.at[0] - (a.dir[0] * depth) / 2, a.at[1] - (a.dir[1] * depth) / 2, a.at[2] - (a.dir[2] * depth) / 2]
    out.push({ kind: 'pin_hole', at: mid, dir: a.dir, length: depth })
  }
  for (const c of list) if (!c.rim && c.kind !== 'axle') out.push({ kind: c.kind, at: c.at, dir: c.dir, length: c.length })
  out.push(...mergeAxles(list.filter((c) => c.kind === 'axle'), out.filter((c) => c.kind === 'axle_hole')))

  // Anti-studs: under bricks, plates and tiles, a grid on the 8 mm pitch over the footprint, at the bottom face.
  const [lo, hi] = bbox
  const w = hi[0] - lo[0]
  const d = hi[1] - lo[1]
  const onGrid = (v: number) => Math.abs(v / 8 - Math.round(v / 8)) < 0.03 && Math.round(v / 8) >= 1
  if (/^(Brick|Plate|Tile|Technic Brick|Slope Brick|Turntable)\b/i.test(title) && !/inverted/i.test(title) && onGrid(w) && onGrid(d)) {
    for (let i = 0; i < Math.round(w / 8); i++)
      for (let j = 0; j < Math.round(d / 8); j++) out.push({ kind: 'antistud', at: [lo[0] + 4 + 8 * i, lo[1] + 4 + 8 * j, lo[2]], dir: [0, 0, -1], length: 1.6 })
  }

  const seen = new Map<string, Connector>()
  for (const c of out) {
    const at = c.at.map(r3) as V3
    // Holes and axles have no side: one direction per axis.
    const axial = c.kind === 'pin_hole' || c.kind === 'axle_hole' || c.kind === 'axle'
    let dir = c.dir.map((v) => Math.round(v * 1e4) / 1e4 || 0) as V3
    if (axial && (dir[0] < -1e-6 || (Math.abs(dir[0]) < 1e-6 && (dir[1] < -1e-6 || (Math.abs(dir[1]) < 1e-6 && dir[2] < 0))))) dir = dir.map((v) => -v || 0) as V3
    const key = `${c.kind}|${at.map((v) => v.toFixed(2))}|${dir.map((v) => v.toFixed(2))}`
    if (!seen.has(key)) seen.set(key, { kind: c.kind, at, dir, length: r3(c.length) })
  }
  const order: ConnectorKind[] = ['stud', 'antistud', 'pin_hole', 'axle_hole', 'pin', 'axle']
  return [...seen.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.at[2] - a.at[2] || a.at[0] - b.at[0] || a.at[1] - b.at[1])
}

/**
 * Axles are drawn in pieces (a perimeter between two ends, notched segments):
 * pieces on one line that touch or overlap become one axle over their whole
 * length. Pieces inside an axle hole on the same line are its walls.
 */
function mergeAxles(list: Connector[], holes: Connector[]): Connector[] {
  const lines: { dir: V3; base: V3; spans: [number, number][] }[] = []
  for (const c of list) {
    let d = c.dir
    if (d[0] < -1e-6 || (Math.abs(d[0]) < 1e-6 && (d[1] < -1e-6 || (Math.abs(d[1]) < 1e-6 && d[2] < 0)))) d = [-d[0], -d[1], -d[2]]
    const s = dot(c.at, d)
    const off: V3 = [c.at[0] - d[0] * s, c.at[1] - d[1] * s, c.at[2] - d[2] * s]
    let line = lines.find((l) => dot(l.dir, d) > 0.999 && Math.hypot(...sub(l.base, off)) < 0.05)
    if (!line) lines.push((line = { dir: d, base: off, spans: [] }))
    line.spans.push([s - c.length / 2, s + c.length / 2])
  }
  const out: Connector[] = []
  for (const l of lines) {
    l.spans.sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const sp of l.spans) {
      const last = merged[merged.length - 1]
      if (last && sp[0] <= last[1] + 0.5) last[1] = Math.max(last[1], sp[1])
      else merged.push([...sp])
    }
    for (const [a, b] of merged) {
      if (b - a < 0.5) continue
      const mid = (a + b) / 2
      const at: V3 = [l.base[0] + l.dir[0] * mid, l.base[1] + l.dir[1] * mid, l.base[2] + l.dir[2] * mid]
      const inHole = holes.some((h) => {
        if (Math.abs(dot(h.dir, l.dir)) < 0.999) return false
        const v = sub(at, h.at)
        const along = dot(v, h.dir)
        return Math.hypot(v[0] - h.dir[0] * along, v[1] - h.dir[1] * along, v[2] - h.dir[2] * along) < 0.05 && Math.abs(along) + (b - a) / 2 <= h.length / 2 + 0.05
      })
      if (!inHole) out.push({ kind: 'axle', at, dir: l.dir, length: b - a })
    }
  }
  return out
}

/** Counts by kind, for summaries ("8 studs, 2 pin holes"). */
export function connectorSummary(list: Connector[]): Partial<Record<ConnectorKind, number>> {
  const out: Partial<Record<ConnectorKind, number>> = {}
  for (const c of list) out[c.kind] = (out[c.kind] ?? 0) + 1
  return out
}

const parsed = new Map<string, LDrawPart>()

/** parseLDraw with a cache by part and its main file (bundles do not change once added). */
export function ldrawPart(b: LDrawBundle): LDrawPart {
  const main = b.files[b.main] ?? ''
  const key = `${b.part}|${main.length}|${main.slice(0, 400)}`
  let p = parsed.get(key)
  if (!p) {
    p = parseLDraw(b)
    if (parsed.size > 300) parsed.delete(parsed.keys().next().value!)
    parsed.set(key, p)
  }
  return p
}
