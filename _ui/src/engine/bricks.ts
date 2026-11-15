// Bricks: LDraw parts placed in the design. A brick stands free (rotate,
// translate) or is attached: one of its connectors onto a connector of
// another brick (or of a brick_interface on a printed part), which fixes
// its place and leaves a turn about the connection axis (angle) and a slide
// along it (offset). This file solves the placements, finds which bricks
// are really connected (from where their connectors end up, not from how
// they were attached), and reads the build: what holds together, what
// turns, what floats.

import type { BrickAttach, Doc, Feature } from './doc'
import { num } from './expr'
import { type Connector, type ConnectorKind, type LDrawBundle, type LDrawPart, ldrawPart } from './ldraw'

export type V3 = [number, number, number]
/** Rotation (row-major 3×3) and translation, mm. */
export interface Pose {
  r: number[]
  t: V3
}

export type BrickFeature = Extract<Feature, { type: 'brick' }>
export type InterfaceFeature = Extract<Feature, { type: 'brick_interface' }>

export interface Placed {
  name: string
  /** Undefined for a brick_interface (a printed part's connectors). */
  part?: LDrawPart
  pose: Pose
  /** World connectors. */
  connectors: Connector[]
}

const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

export const mat = {
  mul(a: number[], b: number[]): number[] {
    const r = new Array<number>(9)
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]
    return r
  },
  apply(m: number[], v: V3): V3 {
    return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]]
  },
  /** Rotation by deg about a unit axis. */
  axis(a: V3, deg: number): number[] {
    const [x, y, z] = norm(a)
    const t = (deg * Math.PI) / 180
    const c = Math.cos(t)
    const s = Math.sin(t)
    const k = 1 - c
    return [k * x * x + c, k * x * y - s * z, k * x * z + s * y, k * x * y + s * z, k * y * y + c, k * y * z - s * x, k * x * z - s * y, k * y * z + s * x, k * z * z + c]
  },
  /** X, then Y, then Z (degrees), as Ket rotates bodies. */
  xyz(r: V3): number[] {
    return mat.mul(mat.axis([0, 0, 1], r[2]), mat.mul(mat.axis([0, 1, 0], r[1]), mat.axis([1, 0, 0], r[0])))
  },
}

export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function norm(a: V3): V3 {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** The smallest rotation that turns unit a onto unit b (a fixed choice of axis when they are opposite). */
function align(a: V3, b: V3): number[] {
  const c = dot(a, b)
  if (c > 1 - 1e-9) return I3
  if (c < -1 + 1e-9) {
    // Half a turn about an axis across a: the one nearest world Z keeps bricks upright when it can.
    let ax = cross(a, [0, 0, 1])
    if (Math.hypot(...ax) < 1e-6) ax = cross(a, [1, 0, 0])
    return mat.axis(norm(ax), 180)
  }
  const ax = cross(a, b)
  return mat.axis(norm(ax), (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI)
}

/** Snaps matrix entries that are within rounding of 0 or ±1 (90° turns stay exact over long chains). */
function clean(m: number[]): number[] {
  return m.map((v) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(v - 1) < 1e-9 ? 1 : Math.abs(v + 1) < 1e-9 ? -1 : v))
}

export function worldConnector(c: Connector, p: Pose): Connector {
  const d = r4v(mat.apply(p.r, c.dir))
  // Holes and axles have no side: one direction per axis (toward +X, else +Y, else +Z), so offsets read the same way everywhere.
  const axial = c.kind === 'pin_hole' || c.kind === 'axle_hole' || c.kind === 'axle'
  return { kind: c.kind, at: r3v(add(mat.apply(p.r, c.at), p.t)), dir: axial ? canon(d) : d, length: c.length }
}

const r3v = (v: V3): V3 => v.map((x) => Math.round(x * 1000) / 1000 || 0) as V3
const r4v = (v: V3): V3 => v.map((x) => Math.round(x * 1e6) / 1e6 || 0) as V3

/** A connector's name: "<kind> <index among that kind>", as attach takes it. */
export function connectorNames(list: Connector[]): string[] {
  const seen: Record<string, number> = {}
  return list.map((c) => `${c.kind} ${(seen[c.kind] = (seen[c.kind] ?? -1) + 1)}`)
}

function findConnector(list: Connector[], name: string, owner: string): { c: Connector; index: number } {
  const m = /^\s*([a-z_]+)\s+(\d+)\s*$/.exec(name)
  const names = connectorNames(list)
  const i = names.indexOf(m ? `${m[1]} ${Number(m[2])}` : name.trim())
  if (i < 0) {
    const kinds = [...new Set(list.map((c) => c.kind))].map((k) => `${k} 0..${list.filter((c) => c.kind === k).length - 1}`)
    throw new Error(`${owner} has no connector "${name}"; it has ${kinds.join(', ') || 'none'} (brick_connectors lists them with positions)`)
  }
  return { c: list[i], index: i }
}

/** What a child connector may go onto, best first. */
const FITS: Record<ConnectorKind, ConnectorKind[]> = {
  stud: ['antistud'],
  antistud: ['stud'],
  pin_hole: ['pin', 'axle', 'pin_hole', 'axle_hole'],
  axle_hole: ['axle', 'pin_hole', 'axle_hole'],
  pin: ['pin_hole'],
  axle: ['axle_hole', 'pin_hole'],
}

const HOLE = (k: ConnectorKind) => k === 'pin_hole' || k === 'axle_hole'

/**
 * Turns r about the axis want so that a reference direction of the part
 * (its local Z, or X when the connector runs along Z) points as close as
 * possible to world Z (or world X when the axis is vertical).
 */
function upright(r: number[], localDir: V3, want: V3): number[] {
  const w = norm(want)
  const ref: V3 = Math.abs(localDir[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1]
  const target: V3 = Math.abs(w[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1]
  const flat = (v: V3) => norm(sub(v, scale(w, dot(v, w))))
  const u = flat(mat.apply(r, ref))
  const t = flat(target)
  const ang = (Math.atan2(dot(cross(u, t), w), dot(u, t)) * 180) / Math.PI
  return Math.abs(ang) < 1e-9 ? r : mat.mul(mat.axis(w, ang), r)
}

/** The pose that puts the child connector onto the parent connector (world). */
function attachPose(child: Connector, parent: Connector, base: number[], a: { side?: '+' | '-'; offset: number; angle: number; flip?: boolean }, who: string): Pose {
  const s = a.side === '-' ? -1 : 1
  const pk = parent.kind
  const ck = child.kind
  const dp = parent.dir
  let want: V3
  let point: V3 // where the child's reference point goes
  let local: V3 // the child's reference point (local)
  const half = (c: Connector) => c.length / 2
  const d0 = mat.apply(base, child.dir)
  if ((pk === 'stud' && ck === 'antistud') || (pk === 'antistud' && ck === 'stud')) {
    want = scale(dp, -1)
    point = parent.at
    local = child.at
  } else if (ck === 'pin' && pk === 'pin_hole') {
    // The pin's collar on the hole's face, the pin pointing into the hole.
    want = scale(dp, -s)
    point = add(parent.at, scale(dp, s * half(parent)))
    local = child.at
  } else if (ck === 'pin_hole' && pk === 'pin') {
    // The hole slides onto the pin from its face side.
    want = scale(dp, -s)
    point = parent.at
    local = add(child.at, scale(child.dir, s * half(child)))
  } else if ((ck === 'axle' && HOLE(pk)) || (HOLE(ck) && pk === 'axle')) {
    // Coaxial; turned the shorter way. With side, flush at that end of the longer one.
    want = dot(d0, dp) >= 0 ? dp : scale(dp, -1)
    point = a.side ? add(parent.at, scale(dp, s * (half(parent) - half(child)))) : parent.at
    local = child.at
  } else if (HOLE(ck) && HOLE(pk)) {
    // Two holes in line, side by side (two beams on one pin or axle).
    want = dot(d0, dp) >= 0 ? dp : scale(dp, -1)
    point = add(parent.at, scale(dp, s * (half(parent) + half(child))))
    local = child.at
  } else {
    const fits = FITS[ck].join(' or ')
    throw new Error(`${who}: a ${ck.replace('_', ' ')} does not go onto a ${pk.replace('_', ' ')}; it goes onto a ${fits.replace(/_/g, ' ')}${ck === 'pin' && pk === 'axle_hole' ? ' (a pin does not fit a cross hole: use an axle pin such as 43093, or an axle)' : ''}`)
  }
  let r = mat.mul(align(norm(d0), norm(want)), base)
  // Technic joints leave a free turn about the axis: start upright in the world (a brick's top up, a beam lying flat), then angle.
  // Studs keep the parent's orientation (a brick stacked on a turned brick is turned with it).
  if (ck !== 'stud' && ck !== 'antistud') r = upright(r, child.dir, want)
  if (a.flip) {
    if (!(HOLE(ck) || ck === 'axle') || !(HOLE(pk) || pk === 'axle')) throw new Error(`${who}: flip turns a part end for end on an axle or through a hole; a ${ck.replace('_', ' ')} on a ${pk.replace('_', ' ')} has one way in`)
    // Half a turn about an axis across the connection, through the child's reference point.
    let across = cross(want, [0, 0, 1])
    if (Math.hypot(...across) < 1e-6) across = cross(want, [1, 0, 0])
    r = mat.mul(mat.axis(norm(across), 180), r)
  }
  // Angles turn about the parent's connector: for a brick on a stud, counterclockwise seen from above.
  if (a.angle) r = mat.mul(mat.axis(ck === 'antistud' ? dp : want, a.angle), r)
  r = clean(r)
  const t = add(sub(point, mat.apply(r, local)), scale(dp, a.offset))
  return { r, t: r3v(t) }
}

/** The LDraw files of the design. */
export function bundleOf(doc: Doc, part: string): LDrawBundle {
  return { part, main: `parts/${part}.dat`, files: doc.ldraw?.files ?? {} }
}

export interface Placement {
  placed: Map<string, Placed | Error>
}

/** Solves every brick and brick_interface of the design, in order (attachments follow their parents). */
export function placeBricks(doc: Doc, params: Map<string, number>): Map<string, Placed | Error> {
  const out = new Map<string, Placed | Error>()
  const n = (e: unknown, what: string, fb?: number) => num(e as never, params, what, fb)
  for (const f of doc.features) {
    if (f.type === 'brick_interface') {
      try {
        out.set(f.name, { name: f.name, pose: { r: I3, t: [0, 0, 0] }, connectors: interfaceConnectors(f, params) })
      } catch (e) {
        out.set(f.name, e as Error)
      }
      continue
    }
    if (f.type !== 'brick') continue
    try {
      const part = ldrawPart(bundleOf(doc, f.part))
      let pose: Pose
      if (f.attach) {
        const at = f.attach
        const parent = out.get(at.to)
        if (!parent) throw new Error(`attach.to "${at.to}" is not a brick or brick_interface before this one`)
        if (parent instanceof Error) throw new Error(`"${at.to}" failed, so this brick cannot be attached to it: ${parent.message}`)
        const pc = findConnector(parent.connectors, at.at, at.to).c
        const cc = pickChild(part, at, pc, f.name)
        pose = attachPose(cc, pc, parent.pose.r, { side: at.side, offset: n(at.offset, `${f.name}.attach.offset`, 0), angle: n(at.angle, `${f.name}.attach.angle`, 0), flip: at.flip }, f.name)
      } else {
        const r = [0, 1, 2].map((i) => n(f.rotate?.[i], `${f.name}.rotate[${i}]`, 0)) as V3
        const t = [0, 1, 2].map((i) => n(f.translate?.[i], `${f.name}.translate[${i}]`, 0)) as V3
        pose = { r: clean(mat.xyz(r)), t }
      }
      out.set(f.name, { name: f.name, part, pose, connectors: part.connectors.map((c) => worldConnector(c, pose)) })
    } catch (e) {
      out.set(f.name, e as Error)
    }
  }
  return out
}

function pickChild(part: LDrawPart, at: BrickAttach, parent: Connector, who: string): Connector {
  if (at.with) return findConnector(part.connectors, at.with, `${who} (${part.part} ${part.title})`).c
  for (const k of FITS[parent.kind]) {
    const c = part.connectors.find((x) => x.kind === k)
    if (c) return c
  }
  const has = [...new Set(part.connectors.map((c) => c.kind))].join(', ') || 'no connectors'
  throw new Error(`${who}: ${part.part} (${part.title}) has nothing that goes onto a ${parent.kind.replace('_', ' ')} (it has ${has}); pick another connector with attach.at`)
}

/** Connectors a brick_interface puts on a printed part (world). */
export function interfaceConnectors(f: InterfaceFeature, params: Map<string, number>): Connector[] {
  const n = (e: unknown, what: string, fb?: number) => num(e as never, params, `${f.name}.${what}`, fb)
  const dir = AXIS[f.axis ?? 'Z']
  const out: Connector[] = []
  for (const [i, p] of f.at.entries()) {
    const at = [0, 1, 2].map((k) => n(p[k], `at[${i}][${k}]`)) as V3
    if (f.kind === 'studs') out.push({ kind: 'stud', at, dir, length: 1.7 })
    else if (f.kind === 'antistuds') out.push({ kind: 'antistud', at, dir, length: 1.7 })
    else {
      const len = n(f.depth, 'depth', 8)
      out.push({ kind: f.kind === 'pin_holes' ? 'pin_hole' : 'axle_hole', at: add(at, scale(dir, -len / 2)), dir, length: len })
    }
  }
  return out
}

const AXIS: Record<string, V3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1], '-X': [-1, 0, 0], '-Y': [0, -1, 0], '-Z': [0, 0, -1] }

// ── Reading the build ────────────────────────────────────────────────────

export type JointKind = 'stud' | 'pin' | 'axle_locked' | 'axle_free'

export interface Joint {
  a: string
  b: string
  kind: JointKind
  /** For pin and axle joints: the axis line (a point on it and its direction). */
  axis?: { origin: V3; dir: V3 }
}

const TOL = 0.15

/** Joints between placed bricks, from where their connectors are. */
export function findJoints(list: Placed[]): Joint[] {
  const out: Joint[] = []
  const seen = new Set<string>()
  const push = (j: Joint) => {
    const key = `${j.a}|${j.b}|${j.kind}|${j.axis ? j.axis.origin.map((v) => v.toFixed(1)).join(',') : ''}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push(j)
    }
  }
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const A = list[i]
      const B = list[j]
      for (const ca of A.connectors)
        for (const cb of B.connectors) {
          const k = jointOf(ca, cb)
          if (!k) continue
          const hole = ca.kind === 'stud' || ca.kind === 'pin' || ca.kind === 'axle' ? cb : ca
          push({ a: A.name, b: B.name, kind: k, ...(k === 'stud' ? {} : { axis: { origin: r3v(hole.at), dir: canon(hole.dir) } }) })
        }
    }
  return out
}

function canon(d: V3): V3 {
  const v = d[0] < -1e-6 || (Math.abs(d[0]) < 1e-6 && (d[1] < -1e-6 || (Math.abs(d[1]) < 1e-6 && d[2] < 0))) ? scale(d, -1) : d
  return r4v(v)
}

/** True when two connectors (world) are joined: a stud in an anti-stud, a pin or axle in a hole. */
export const connects = (a: Connector, b: Connector) => jointOf(a, b) !== undefined

function jointOf(a: Connector, b: Connector): JointKind | undefined {
  const pair = (x: ConnectorKind, y: ConnectorKind) => (a.kind === x && b.kind === y) || (a.kind === y && b.kind === x)
  if (pair('stud', 'antistud')) {
    return Math.hypot(...sub(a.at, b.at)) < TOL && dot(a.dir, b.dir) < -0.98 ? 'stud' : undefined
  }
  const male = a.kind === 'pin' || a.kind === 'axle' ? a : b
  const hole = male === a ? b : a
  if (!(male.kind === 'pin' || male.kind === 'axle') || !HOLE(hole.kind)) return undefined
  if (male.kind === 'pin' && hole.kind === 'axle_hole') return undefined
  if (Math.abs(dot(male.dir, hole.dir)) < 0.995) return undefined
  // On the same line.
  const v = sub(male.at, hole.at)
  const along = dot(v, hole.dir)
  if (Math.hypot(...sub(v, scale(hole.dir, along))) > TOL) return undefined
  // Overlapping along it by more than a millimetre.
  const seg = (c: Connector): [number, number] => {
    const p = dot(sub(c.at, hole.at), hole.dir)
    if (c.kind === 'pin') {
      const q = p + c.length * dot(c.dir, hole.dir)
      return [Math.min(p, q), Math.max(p, q)]
    }
    return [p - c.length / 2, p + c.length / 2]
  }
  const [a0, a1] = seg(male)
  const [b0, b1] = seg(hole)
  if (Math.min(a1, b1) - Math.max(a0, b0) < 1) return undefined
  if (male.kind === 'pin') return 'pin'
  return hole.kind === 'axle_hole' ? 'axle_locked' : 'axle_free'
}

/** Parts that only join others: pins, axle pins, bushes. */
const isFastener = (p?: LDrawPart) => !!p && /^Technic (Pin|Axle Pin|Bush)/i.test(p.title)

export interface Hinge {
  /** The side that turns (the one held only here), and the side it turns against. */
  moving: string[]
  frame: string[]
  axis: V3
  origin: V3
  /** The pins or round holes it turns in. */
  through: string[]
}

/**
 * Reads what holds together and what turns. Bricks joined by studs or by an
 * axle in a cross hole are one rigid group. Groups joined by pins or by an
 * axle in a round hole can turn about that line; joined along two different
 * lines (two pins, an axle and a pin) they cannot, and are one group. Pins
 * and bushes between two groups count as the joint itself.
 */
export function readMechanism(names: string[], joints: Joint[], parts: Map<string, LDrawPart | undefined>): { groups: string[][]; hinges: Hinge[] } {
  const parent = new Map(names.map((n) => [n, n]))
  const find = (n: string): string => {
    let r = n
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(n, r)
    return r
  }
  const union = (a: string, b: string) => parent.set(find(a), find(b))
  for (const j of joints) if (j.kind === 'stud' || j.kind === 'axle_locked') union(j.a, j.b)
  const lineKey = (ax: { origin: V3; dir: V3 }) => {
    const d = ax.dir
    const p = sub(ax.origin, scale(d, dot(ax.origin, d)))
    return `${d.map((v) => v.toFixed(2))}|${p.map((v) => v.toFixed(1))}`
  }
  const hinge = joints.filter((j) => j.kind === 'pin' || j.kind === 'axle_free')
  const fastenerGroup = (g: string) => names.filter((n) => find(n) === g).every((n) => isFastener(parts.get(n)))

  // Links between non-fastener groups: direct, or through a fastener group (a pin between two beams).
  const links = () => {
    const out = new Map<string, { a: string; b: string; lines: Map<string, { origin: V3; dir: V3 }>; via: Set<string> }>()
    const link = (a: string, b: string, ax: { origin: V3; dir: V3 }, via: string[]) => {
      if (a === b) return
      const [x, y] = a < b ? [a, b] : [b, a]
      const k = `${x}|${y}`
      if (!out.has(k)) out.set(k, { a: x, b: y, lines: new Map(), via: new Set() })
      const l = out.get(k)!
      l.lines.set(lineKey(ax), ax)
      for (const v of via) l.via.add(v)
    }
    const byFastener = new Map<string, { group: string; ax: { origin: V3; dir: V3 }; via: string }[]>()
    for (const j of hinge) {
      const a = find(j.a)
      const b = find(j.b)
      if (a === b) continue
      const fa = fastenerGroup(a)
      const fb = fastenerGroup(b)
      if (!fa && !fb) link(a, b, j.axis!, [j.a, j.b])
      else if (fa && !fb) byFastener.set(a, [...(byFastener.get(a) ?? []), { group: b, ax: j.axis!, via: j.a }])
      else if (fb && !fa) byFastener.set(b, [...(byFastener.get(b) ?? []), { group: a, ax: j.axis!, via: j.b }])
    }
    for (const [f, list] of byFastener)
      for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) if (list[i].group !== list[k].group) link(list[i].group, list[k].group, list[i].ax, [f, list[i].via, list[k].via].filter((v, n, all) => all.indexOf(v) === n))
    return out
  }

  for (let guard = 0; guard < names.length + 2; guard++) {
    let merged = false
    for (const l of links().values()) {
      if (l.lines.size < 2 || find(l.a) === find(l.b)) continue
      union(l.a, l.b)
      for (const v of l.via) if (fastenerGroup(find(v))) union(v, l.a)
      merged = true
    }
    if (!merged) break
  }

  const groups = new Map<string, string[]>()
  for (const n of names) {
    const r = find(n)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r)!.push(n)
  }
  // A group held along one line only turns about it; one held along two or more is part of the structure.
  const final = [...links().values()].filter((l) => l.lines.size === 1)
  const linesOf = new Map<string, Set<string>>()
  for (const l of links().values()) for (const g of [l.a, l.b]) for (const k of l.lines.keys()) (linesOf.get(g) ?? linesOf.set(g, new Set()).get(g)!).add(k)
  const order = (g: string) => Math.max(...groups.get(g)!.map((n) => names.indexOf(n)))
  const byMover = new Map<string, Hinge>()
  for (const l of final) {
    const aTurns = linesOf.get(l.a)!.size === 1
    const bTurns = linesOf.get(l.b)!.size === 1
    if (!aTurns && !bTurns) continue
    // Both held only here (two parts on one pin): the one added later turns.
    const mover = aTurns && bTurns ? (order(l.a) > order(l.b) ? l.a : l.b) : aTurns ? l.a : l.b
    const other = mover === l.a ? l.b : l.a
    const ax = [...l.lines.values()][0]
    const key = `${mover}|${[...l.lines.keys()][0]}`
    const h = byMover.get(key) ?? { moving: [...groups.get(mover)!].sort(), frame: [], axis: ax.dir, origin: ax.origin, through: [] }
    h.frame = [...new Set([...h.frame, ...groups.get(other)!])].sort()
    h.through = [...new Set([...h.through, ...l.via])].sort()
    byMover.set(key, h)
  }
  return { groups: [...groups.values()].map((g) => g.sort()), hinges: [...byMover.values()] }
}

/** Connected groups by any joint (pins and axles included): more than one means some parts are not attached. */
export function assemblies(names: string[], joints: Joint[]): string[][] {
  const adj = new Map(names.map((n) => [n, new Set<string>()]))
  for (const j of joints) {
    adj.get(j.a)?.add(j.b)
    adj.get(j.b)?.add(j.a)
  }
  const seen = new Set<string>()
  const out: string[][] = []
  for (const n of names) {
    if (seen.has(n)) continue
    const group: string[] = []
    const stack = [n]
    seen.add(n)
    while (stack.length) {
      const x = stack.pop()!
      group.push(x)
      for (const y of adj.get(x) ?? []) if (!seen.has(y)) (seen.add(y), stack.push(y))
    }
    out.push(group.sort())
  }
  return out.sort((a, b) => b.length - a.length)
}

/** The LDraw model of the bricks (.ldr): one line per brick, in LDraw units and axes, for LDraw tools (Studio, LDCad, LeoCAD). */
export function ldrModel(doc: Doc, placed: Map<string, Placed | Error>, title: string): string {
  const lines = [`0 ${title}`, `0 Name: ${title.replace(/[^\w.-]+/g, '_')}.ldr`, '0 Author: Ket', '0 // Parts by number from The LDraw Parts Library (ldraw.org), CC BY 4.0', '0 BFC CERTIFY CCW', '']
  const LDU = 0.4
  for (const f of doc.features) {
    if (f.type !== 'brick') continue
    const p = placed.get(f.name)
    if (!p || p instanceof Error) continue
    // Ket (x, y, z) = 0.4 · (x, z, -y) in LDraw: M_ldraw = C⁻¹ R C, position C⁻¹ t / 0.4.
    const R = p.pose.r
    const C = [1, 0, 0, 0, 0, 1, 0, -1, 0]
    const Ci = [1, 0, 0, 0, 0, -1, 0, 1, 0]
    const M = clean(mat.mul(Ci, mat.mul(R, C)))
    const t = mat.apply(Ci, p.pose.t).map((v) => v / LDU)
    const fmt = (v: number) => String(Math.round(v * 1e4) / 1e4 || 0)
    lines.push(`0 // ${f.name}`)
    lines.push(`1 ${f.ldraw_color} ${t.map(fmt).join(' ')} ${M.map(fmt).join(' ')} ${f.part}.dat`)
  }
  return lines.join('\n') + '\n'
}
