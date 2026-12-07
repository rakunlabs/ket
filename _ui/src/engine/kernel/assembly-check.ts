// check_assembly: does every part have something that holds it? Floating
// bodies and groups, holes that point into another part with no hole there
// (or into nothing), parts resting on each other with nothing fastening
// them, and a board without mounting holes or with holes that hold nothing.
//
// Contacts are box-prefiltered, then measured exactly (OpenCascade or mesh
// distance). Hole axes are probed with line segments: OpenCascade gives a
// segment inside a solid distance 0, so a segment "hits" a body when its
// distance is 0. Each axis is probed on the axis and on four lines around it
// (just outside the hole radius): material around the axis with the axis
// itself free means the other part has a hole there.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { type Doc, type Feature, bodies, inputsOf } from '../doc'
import { num } from '../expr'
import { SCREWS } from '../fasteners'
import type { Kernel } from '../kernel'
import { MeshBody, meshCube } from '../mesh-body'
import { boxGap } from './shapes'
import { BOARD, PART_PREFIX, type BBox, type V3 } from './types'

export interface AssemblyOptions {
  /** Contact tolerance, mm (default 0.05). */
  tol?: number
  /** Bodies left out of every rule. */
  ignore?: string[]
  /** Bodies that hold the rest (default: the largest body by volume). */
  ground?: string[]
  /** Look for parts resting on each other with nothing fastening them (default true). */
  contacts?: boolean
}

export interface AssemblyProblem {
  id: string
  rule: 'floating' | 'open_hole' | 'unfastened_hole' | 'no_thread' | 'hole_unused' | 'unfastened_contact' | 'board_no_mounting_holes' | 'board_holes_unused'
  severity: 'error' | 'warning' | 'info'
  message: string
  objects: string[]
  fix: string
  /** A point in the model where it is (mm). */
  at?: V3
}

export interface AssemblyReport {
  ok: boolean
  counts: { errors: number; warnings: number; info: number }
  bodies: number
  ground: string[]
  /** Groups of bodies that touch or are joined (the first holds the ground). */
  groups: string[][]
  holes: { axes: number; checked: number }
  problems: AssemblyProblem[]
  skipped: string[]
  limitations: string[]
}

/** One hole axis: origin on the face the hole starts from, dir into the material. */
export interface HoleAxis {
  origin: V3
  dir: V3
  d: number
  depth: number
  kind: string
  /** No depth given: the hole goes through the part. */
  through?: boolean
}

type F<T extends Feature['type']> = Extract<Feature, { type: T }>
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
const r2 = (v: number) => Math.round(v * 100) / 100
const p3 = (v: V3): V3 => [r2(v[0]), r2(v[1]), r2(v[2])]
const fmt = (v: V3) => `[${p3(v).join(', ')}]`
const list = (xs: string[]) => (xs.length <= 6 ? xs.join(', ') : `${xs.slice(0, 6).join(', ')} and ${xs.length - 6} more`)

/** Two unit vectors perpendicular to u. */
function perp(u: V3): [V3, V3] {
  const a: V3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2]
  const p0: V3 = [a[0] - d * u[0], a[1] - d * u[1], a[2] - d * u[2]]
  const l = Math.hypot(...p0)
  const p: V3 = [p0[0] / l, p0[1] / l, p0[2] / l]
  const q: V3 = [u[1] * p[2] - u[2] * p[1], u[2] * p[0] - u[0] * p[2], u[0] * p[1] - u[1] * p[0]]
  return [p, q]
}

/** Segment and point tests against built bodies; holds one copy of each body for the run. */
class Probe {
  private held = new Map<string, Shape3D | MeshBody>()
  constructor(private k: Kernel) {}

  private get(name: string): Shape3D | MeshBody {
    let s = this.held.get(name)
    if (!s) {
      s = this.k.isMeshBody(name) ? this.k.meshOf(name) : this.k.shape(name)
      this.held.set(name, s)
    }
    return s
  }

  private pointIn(m: MeshBody, p: V3): boolean {
    const c = meshCube([p[0] - 0.01, p[1] - 0.01, p[2] - 0.01], [p[0] + 0.01, p[1] + 0.01, p[2] + 0.01])
    try {
      return m.distance(c) < 1e-3 || m.overlap(c).volume > 0
    } finally {
      c.delete()
    }
  }

  /** Whether the segment a→b touches or runs through the body. */
  hits(name: string, a: V3, b: V3): boolean {
    const s = this.get(name)
    if (s instanceof MeshBody) return this.firstMesh(s, a, b) !== undefined
    const e = R.makeLine(a, b)
    try {
      return R.measureDistanceBetween(s, e) < 1e-4
    } catch {
      return false
    } finally {
      e.delete()
    }
  }

  private firstMesh(m: MeshBody, a: V3, b: V3): number | undefined {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    const n = Math.max(1, Math.ceil(len / 0.3))
    for (let i = 0; i <= n; i++) {
      const t = (len * i) / n
      if (this.pointIn(m, add(a, mul([(b[0] - a[0]) / len, (b[1] - a[1]) / len, (b[2] - a[2]) / len], t)))) return t
    }
    return undefined
  }

  /** Distance along u from a to where the segment first meets the body (it is known to hit within len). */
  first(name: string, a: V3, u: V3, len: number): number {
    const s = this.get(name)
    if (s instanceof MeshBody) return this.firstMesh(s, a, add(a, mul(u, len))) ?? len
    let lo = 0
    let hi = len
    if (this.hits(name, a, add(a, mul(u, 1e-3)))) return 0
    for (let i = 0; i < 12 && hi - lo > 0.02; i++) {
      const mid = (lo + hi) / 2
      if (this.hits(name, a, add(a, mul(u, mid)))) hi = mid
      else lo = mid
    }
    return hi
  }

  dispose() {
    for (const s of this.held.values()) s.delete()
    this.held.clear()
  }
}

/** The body a feature ends up in, following what consumes it; undefined when a transform moves it (axes would be wrong). */
function ownerOf(doc: Doc, name: string, visible: Set<string>): { body?: string; moved?: string } {
  let cur = name
  for (let guard = 0; guard < 200; guard++) {
    if (visible.has(cur)) return { body: cur }
    const next = doc.features.find((f) => inputsOf(f).includes(cur))
    if (!next) return {}
    if (next.type === 'transform' || next.type === 'pattern' || next.type === 'mirror') return { moved: next.name }
    if (next.type === 'boolean' && next.target !== cur && next.op !== 'union') return {}
    cur = next.name
  }
  return {}
}

/** Axes of a built hole feature: the kernel's own (holeAxes) when it has it, else from the feature's face and positions. */
export function holeAxesOf(k: Kernel, f: F<'hole'>): HoleAxis[] {
  const own = (k as unknown as { holeAxes?: (n: string) => HoleAxis[] }).holeAxes
  if (own) {
    const axes = own.call(k, f.name)
    return axes.map((a) => ({ ...a, through: a.through ?? f.depth === undefined }))
  }
  const p = k.parameters
  const n = (e: Parameters<typeof num>[0], field: string, fb?: number) => num(e, p, `${f.name}.${field}`, fb)
  if (!f.face || !f.at) throw new Error(`${f.name} follows ${f.from ?? 'another hole'}; this kernel cannot list its axes (holeAxes)`)
  const fr = k.faceFrame(f.target, f.face, 0, f.name)
  const into = mul(fr.normal, -1)
  const kind = (f.kind ?? 'plain') as string
  const s = f.size ? SCREWS[f.size] : undefined
  let d = f.d !== undefined ? n(f.d, 'd') : !s ? 3 : kind === 'tapped' ? s.tap : f.fit === 'close' ? s.close : s.normal
  d += n(f.clearance, 'clearance', 0)
  let depth: number
  if (f.depth !== undefined) depth = n(f.depth, 'depth')
  else {
    const box = k.cache.get(f.target)?.status.bbox
    depth = 1
    if (box) {
      const [lo, hi] = box
      for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) depth = Math.max(depth, (x - fr.origin[0]) * into[0] + (y - fr.origin[1]) * into[1] + (z - fr.origin[2]) * into[2])
    }
  }
  return f.at.map((q, i) => {
    const u = n(q[0], `at[${i}][0]`)
    const v = n(q[1], `at[${i}][1]`)
    return { origin: add(fr.origin, add(mul(fr.u, u), mul(fr.v, v))), dir: into, d, depth, kind, through: f.depth === undefined }
  })
}

type Hit = { body: string; t: number; at: V3; how: 'blocked' | 'open' }

const FASTENER_KINDS = new Set(['screw', 'bolt'])
const THREAD_KINDS = new Set(['nut', 'standoff'])
/** std_part kinds that sit in or on other parts by design (press fits, horns on splines): never "resting with nothing holding". */
const SEATED_KINDS = new Set(['screw', 'bolt', 'nut', 'washer', 'standoff', 'bearing', 'linear_bearing', 'rod', 'tube', 'servo_horn'])

export function assemblyCheck(k: Kernel, doc: Doc, opts: AssemblyOptions = {}): AssemblyReport {
  const tol = opts.tol ?? 0.05
  const ignore = new Set(opts.ignore ?? [])
  const physics = new Set(doc.motion?.physics?.bodies.map((b) => b.name) ?? [])
  const skipped: string[] = []
  const feature = new Map(doc.features.map((f) => [f.name, f]))
  const names = [
    ...bodies(doc).map((f) => f.name),
    ...(doc.pcb ? [...k.cache.keys()].filter((n) => n === BOARD || n.startsWith(PART_PREFIX)) : []),
  ].filter((n) => k.has(n) && !ignore.has(n) && !physics.has(n))
  const visible = new Set(names)
  for (const n of opts.ignore ?? []) if (!k.has(n)) skipped.push(`ignore: no body "${n}"`)
  for (const n of opts.ground ?? []) if (!visible.has(n)) throw new Error(`ground: "${n}" is not a visible body; bodies are: ${list(names)}`)
  const box = (n: string): BBox | undefined => k.cache.get(n)?.status.bbox
  const volume = (n: string) => k.cache.get(n)?.status.volume ?? 0
  const std = (n: string) => {
    const f = feature.get(n)
    return f?.type === 'std_part' ? f.kind : undefined
  }
  const isFastenerBody = (n: string) => FASTENER_KINDS.has(std(n) ?? '') || feature.get(n)?.type === 'fasteners'
  const problems: AssemblyProblem[] = []
  const report = (p: Omit<AssemblyProblem, 'id'>) => {
    const id = `assembly:${p.rule}:${encodeURIComponent([...p.objects].sort().join('|'))}`
    if (!problems.some((x) => x.id === id)) problems.push({ ...p, id })
  }

  // Declared joins: joints that carry a body without touching (a pin in a bore with clearance), gears, bricks, board parts.
  const joins: [string, string][] = []
  for (const f of doc.features) {
    const mate = 'mate' in f ? f.mate : undefined
    if (mate && ['revolute', 'slider', 'cylindrical', 'concentric'].includes(mate.kind)) {
      joins.push([f.name, mate.to])
      if (mate.close) joins.push([f.name, mate.close.to])
    }
    if (f.type === 'gear' && (f.mesh?.with ?? f.coaxial?.with)) joins.push([f.name, (f.mesh?.with ?? f.coaxial?.with)!])
    if (f.type === 'brick' && f.attach) joins.push([f.name, f.attach.to])
  }
  for (const n of names) if (n.startsWith(PART_PREFIX)) joins.push([n, BOARD])
  // A mate names the body it was made against; later changes in place (a hole, a fillet, a union onto it)
  // carry that body on under a new name: follow them to the visible body.
  const consumer = new Map<string, string>()
  for (const f of doc.features) {
    const into = f.type === 'boolean' ? [f.target] : f.type === 'transform' || f.type === 'instance' ? [] : 'target' in f && typeof f.target === 'string' ? [f.target] : []
    for (const i of into) if (!consumer.has(i)) consumer.set(i, f.name)
  }
  const shown = new Set(names)
  const bodyOf = (n: string) => {
    let cur = n
    for (let g = 0; g < 500 && !shown.has(cur) && consumer.has(cur); g++) cur = consumer.get(cur)!
    return cur
  }
  const mated = new Set<string>()
  for (const f of doc.features) {
    const mate = 'mate' in f ? f.mate : undefined
    if (mate) mated.add([bodyOf(f.name), bodyOf(mate.to)].sort().join('|'))
  }
  for (const j of joins) {
    j[0] = bodyOf(j[0])
    j[1] = bodyOf(j[1])
  }

  // ── Contacts ────────────────────────────────────────────────────────
  const parent = new Map(names.map((n) => [n, n]))
  const find = (n: string): string => {
    let r = n
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(n, r)
    return r
  }
  const union = (a: string, b: string) => {
    if (visible.has(a) && visible.has(b)) parent.set(find(a), find(b))
  }
  for (const [a, b] of joins) union(a, b)
  const contacts = opts.contacts !== false
  const pairs: { a: string; b: string; gap: number }[] = []
  for (let i = 0; i < names.length; i++) {
    const ba = box(names[i])
    if (!ba) continue
    for (let j = i + 1; j < names.length; j++) {
      const bb = box(names[j])
      if (!bb) continue
      const gap = boxGap(ba, bb)
      if (gap <= tol) pairs.push({ a: names[i], b: names[j], gap })
    }
  }
  pairs.sort((x, y) => x.gap - y.gap)
  const touching: [string, string][] = []
  for (const { a, b } of pairs) {
    const boardPair = (a === BOARD || a.startsWith(PART_PREFIX)) && (b === BOARD || b.startsWith(PART_PREFIX))
    // Without the contact rule only the groups matter: bodies already joined need no exact distance.
    if ((!contacts || boardPair) && find(a) === find(b)) continue
    const d = k.pair('distance', a, b, () => k.distanceOf(a, b), tol)
    if (d <= tol) {
      union(a, b)
      touching.push([a, b])
    }
  }

  // ── Ground and floating groups ──────────────────────────────────────
  const ground = opts.ground?.length ? opts.ground : names.length ? [names.reduce((m, n) => (volume(n) > volume(m) ? n : m))] : []
  const groupsMap = new Map<string, string[]>()
  for (const n of names) {
    const r = find(n)
    if (!groupsMap.has(r)) groupsMap.set(r, [])
    groupsMap.get(r)!.push(n)
  }
  const grounded = new Set(ground.map(find))
  const groups = [...groupsMap.values()].sort((x, y) => Number(grounded.has(find(y[0]))) - Number(grounded.has(find(x[0]))) || y.length - x.length)
  if (names.length > 1) {
    for (const g of groups) {
      if (grounded.has(find(g[0]))) continue
      const main = g.reduce((m, n) => (volume(n) > volume(m) ? n : m))
      const b = box(main)
      const at = b ? p3(mul(add(b[0], b[1]), 0.5)) : undefined
      const pcb = g.includes(BOARD)
      const who = g.length === 1 ? `${main} floats: it touches nothing` : `${list(g)} float together: they touch each other but nothing that holds them`
      report({
        rule: 'floating',
        severity: 'error',
        message: `${who} (it is not joined to ${list(ground)})`,
        objects: g,
        fix: pcb
          ? `Put the board on standoffs (std_part standoff, or bosses) under its mounting holes and fasten it with screws (fasteners), or move it onto the part that holds it.`
          : `Fasten ${main} to the part that holds it (hole on both parts with from, then fasteners; a standoff; or a mate onto a face of that part) or move it onto its support. If it is held by something not modelled, leave it out with ignore.`,
        at,
      })
    }
  }

  // ── Hole axes ───────────────────────────────────────────────────────
  const probe = new Probe(k)
  const holeFeatures = doc.features.filter((f): f is F<'hole'> => f.type === 'hole' && k.has(f.name))
  // Holes joined by from are one stack: the screw goes through all of them.
  const stackParent = new Map(holeFeatures.map((f) => [f.name, f.name]))
  const stackOf = (n: string): string => {
    let r = n
    while (stackParent.get(r) !== r && stackParent.has(r)) r = stackParent.get(r)!
    return r
  }
  for (const f of holeFeatures) {
    if (f.from && stackParent.has(f.from)) stackParent.set(stackOf(f.name), stackOf(f.from))
  }
  const fastenedStacks = new Set<string>()
  for (const f of doc.features) if (f.type === 'fasteners' && stackParent.has(f.holes)) fastenedStacks.add(stackOf(f.holes))
  const owners = new Map<string, string>()
  for (const f of holeFeatures) {
    const o = ownerOf(doc, f.name, visible)
    if (o.body) owners.set(f.name, o.body)
    else if (o.moved) skipped.push(`${f.name}: moved by ${o.moved} after it was drilled; its axes are not checked`)
  }
  const stackBodies = new Map<string, Set<string>>()
  const stackKinds = new Map<string, { kind: string; sized: boolean }[]>()
  for (const f of holeFeatures) {
    const s = stackOf(f.name)
    if (!stackBodies.has(s)) (stackBodies.set(s, new Set()), stackKinds.set(s, []))
    const o = owners.get(f.name)
    if (o) stackBodies.get(s)!.add(o)
    stackKinds.get(s)!.push({ kind: f.kind ?? 'plain', sized: !!f.size && f.d === undefined })
  }

  /** What lies on an axis within reach: bodies whose material covers it (blocked) or surrounds it (open: a hole there). */
  const probeAxis = (owner: string, a: HoleAxis, exclude: (n: string) => boolean, reach = 2 * a.d + 5): Hit[] => {
    const ring = a.d / 2 + 0.6
    const [p, q] = perp(a.dir)
    const rays: { start: V3; u: V3; len: number }[] = [{ start: a.origin, u: mul(a.dir, -1), len: reach }]
    if (a.through) rays.push({ start: add(a.origin, mul(a.dir, 0.05)), u: a.dir, len: a.depth + reach })
    const hits = new Map<string, Hit>()
    for (const r of rays) {
      const end = add(r.start, mul(r.u, r.len))
      const lo: V3 = [0, 1, 2].map((i) => Math.min(r.start[i], end[i]) - ring) as V3
      const hi: V3 = [0, 1, 2].map((i) => Math.max(r.start[i], end[i]) + ring) as V3
      for (const n of names) {
        if (n === owner || exclude(n)) continue
        const b = box(n)
        if (!b || boxGap(b, [lo, hi]) > 1e-6) continue
        const offs = [p, mul(p, -1), q, mul(q, -1)].map((o) => mul(o, ring))
        const ringHit = offs.filter((o) => probe.hits(n, add(r.start, o), add(end, o)))
        const axisHit = probe.hits(n, r.start, end)
        if (!axisHit && ringHit.length < 3) continue
        const tRing = ringHit.length ? Math.min(...ringHit.map((o) => probe.first(n, add(r.start, o), r.u, r.len))) : Infinity
        const tAxis = axisHit ? probe.first(n, r.start, r.u, r.len) : Infinity
        const t = Math.min(tRing, tAxis)
        const how = axisHit && (tAxis - t < 0.3 || ringHit.length < 3) ? 'blocked' : 'open'
        const prev = hits.get(n)
        if (!prev || t < prev.t) hits.set(n, { body: n, t, at: p3(add(r.start, mul(r.u, tAxis < Infinity ? tAxis : t))), how })
      }
    }
    return [...hits.values()].sort((x, y) => x.t - y.t)
  }

  let axesCount = 0
  let checked = 0
  for (const f of holeFeatures) {
    const owner = owners.get(f.name)
    if (!owner) continue
    let axes: HoleAxis[]
    try {
      axes = holeAxesOf(k, f)
    } catch (e) {
      skipped.push(`${f.name}: ${(e as Error).message}`)
      continue
    }
    axesCount += axes.length
    const stack = stackOf(f.name)
    const inStack = stackBodies.get(stack) ?? new Set<string>()
    const blocked = new Map<string, { idx: number[]; at: V3 }>()
    const lined = new Map<string, number[]>()
    const unused: number[] = []
    const noThread: number[] = []
    axes.forEach((a, i) => {
      checked++
      const hits = probeAxis(owner, a, () => false)
      const fastened = fastenedStacks.has(stack) || hits.some((h) => isFastenerBody(h.body))
      for (const h of hits) {
        if (isFastenerBody(h.body) || inStack.has(h.body)) continue
        if (h.how === 'blocked') {
          const e = blocked.get(h.body) ?? { idx: [], at: h.at }
          e.idx.push(i + 1)
          blocked.set(h.body, e)
        } else if (!fastened) lined.set(h.body, [...(lined.get(h.body) ?? []), i + 1])
      }
      if (!hits.length && !fastened && inStack.size < 2) unused.push(i + 1)
      if (fastened) {
        const kinds = stackKinds.get(stack) ?? []
        const thread =
          kinds.some((x) => x.kind === 'tapped' || x.kind === 'insert' || !x.sized) ||
          hits.some((h) => THREAD_KINDS.has(std(h.body) ?? '') || (h.how === 'open' && !isFastenerBody(h.body) && !inStack.has(h.body)))
        if (!thread) noThread.push(i + 1)
      }
    })
    const which = (idx: number[]) => `${idx.length === 1 ? 'hole' : 'holes'} ${idx.join(', ')} of ${f.name}`
    for (const [body, e] of blocked) {
      report({
        rule: 'open_hole',
        severity: 'error',
        message: `${which(e.idx)} (in ${owner}) ${e.idx.length === 1 ? 'points' : 'point'} into ${body} at ${fmt(e.at)}, but ${body} has no hole there`,
        objects: [f.name, owner, body],
        fix: `Add a hole on ${body} with from: "${f.name}" (kind insert or tapped, or a clearance hole and a nut), then fasteners on the stack; or move the hole off ${body} if it is not meant to fasten it.`,
        at: e.at,
      })
    }
    for (const [body, idx] of lined) {
      if (blocked.has(body)) continue
      report({
        rule: 'unfastened_hole',
        severity: 'warning',
        message: `${which(idx)} (in ${owner}) line up with a hole in ${body}, but nothing goes through them`,
        objects: [f.name, owner, body],
        fix: `Add fasteners on the stack (fasteners holes: "${stack}"), or a screw (std_part screw mated into the hole).`,
        at: p3(axes[idx[0] - 1].origin),
      })
    }
    // A stack of holes in several parts (from) with no fasteners: once, on the first hole of the stack.
    if (stack === f.name && inStack.size > 1 && !fastenedStacks.has(stack) && !axes.some((a) => probeAxis(owner, a, () => false).some((h) => isFastenerBody(h.body)))) {
      const members = holeFeatures.filter((h) => stackOf(h.name) === stack).map((h) => h.name)
      report({
        rule: 'unfastened_hole',
        severity: 'warning',
        message: `the hole stack ${list(members)} through ${list([...inStack])} has no fasteners: nothing goes through it`,
        objects: [...members, ...inStack],
        fix: `Add fasteners on the stack (fasteners holes: "${stack}"), or a screw (std_part screw mated into the hole).`,
        at: p3(axes[0].origin),
      })
    }
    if (unused.length && !blocked.size && !lined.size)
      report({
        rule: 'hole_unused',
        severity: 'info',
        message: `${which(unused)} (in ${owner}) ${unused.length === 1 ? 'faces' : 'face'} nothing and no fastener uses ${unused.length === 1 ? 'it' : 'them'}: not fastening anything; intended?`,
        objects: [f.name, owner],
        fix: `If it should hold a part, put that part over it and continue the hole there (hole with from: "${f.name}"), then fasteners; otherwise ignore this (a lightening or cable hole).`,
        at: p3(axes[unused[0] - 1].origin),
      })
    if (noThread.length)
      report({
        rule: 'no_thread',
        severity: 'warning',
        message: `the screw in ${which(noThread)} goes through clearance holes only: it has nothing to thread into`,
        objects: [f.name, owner],
        fix: `Make the last hole of the stack tapped or insert (heat-set insert), or add a nut (std_part nut) on the far side.`,
        at: p3(axes[noThread[0] - 1].origin),
      })
  }

  // ── Resting with nothing holding ────────────────────────────────────
  if (contacts) {
    const fastenerTouches = new Map<string, Set<string>>()
    for (const [a, b] of touching) {
      for (const [x, y] of [[a, b], [b, a]]) {
        if (isFastenerBody(x) || std(x) === 'standoff') fastenerTouches.set(y, new Set([...(fastenerTouches.get(y) ?? []), x]))
      }
    }
    const stackPairs = new Set<string>()
    for (const [s, set] of stackBodies) {
      if (!fastenedStacks.has(s)) continue
      const arr = [...set]
      for (const a of arr) for (const b of arr) if (a < b) stackPairs.add(`${a}|${b}`)
    }
    const exempt = (n: string) => n === BOARD || n.startsWith(PART_PREFIX) || SEATED_KINDS.has(std(n) ?? '') || ['brick', 'gear', 'brick_interface', 'fasteners'].includes(feature.get(n)?.type ?? '')
    for (const [a, b] of touching) {
      if (exempt(a) || exempt(b)) continue
      const key = [a, b].sort().join('|')
      if (mated.has(key) || stackPairs.has(key)) continue
      const shared = [...(fastenerTouches.get(a) ?? [])].some((s) => fastenerTouches.get(b)?.has(s))
      if (shared) continue
      if (k.pair('overlap', a, b, () => k.overlapOf(a, b).volume) > 1e-3) continue
      const ba = box(a)!
      const bb = box(b)!
      const at = p3([0, 1, 2].map((i) => (Math.max(ba[0][i], bb[0][i]) + Math.min(ba[1][i], bb[1][i])) / 2) as V3)
      report({
        rule: 'unfastened_contact',
        severity: 'warning',
        message: `${a} rests on ${b} with nothing holding it (no screw, mate or shared fastener)`,
        objects: [a, b],
        fix: `Fasten them: holes through both (hole, then hole with from on the other part) and fasteners, a fastened mate if it is held some other way, or union them if they are one printed part.`,
        at,
      })
    }
  }

  // ── Board mounting ──────────────────────────────────────────────────
  if (doc.pcb && visible.has(BOARD)) {
    const p = k.parameters
    const b = box(BOARD)!
    const mech = names.filter((n) => n !== BOARD && !n.startsWith(PART_PREFIX))
    const holes = doc.pcb.holes.map((h, i) => ({ x: num(h.at[0], p, `board hole ${i + 1} x`), y: num(h.at[1], p, `board hole ${i + 1} y`), d: num(h.d, p, `board hole ${i + 1} d`) }))
    if (!holes.length)
      report({
        rule: 'board_no_mounting_holes',
        severity: mech.length ? 'error' : 'warning',
        message: `the board has no mounting holes${mech.length ? ', so nothing in the enclosure can hold it' : ''}`,
        objects: [BOARD],
        fix: 'add_mounting_hole (e.g. d 2.7 for M2.5, d 3.2 for M3) at positions driven by the same parameters as the standoffs or bosses under them, then fasteners through them.',
        at: p3(mul(add(b[0], b[1]), 0.5)),
      })
    else if (mech.length) {
      const free: number[] = []
      holes.forEach((h, i) => {
        const axis: HoleAxis = { origin: [h.x, h.y, b[1][2]], dir: [0, 0, -1], d: h.d, depth: b[1][2] - b[0][2], kind: 'plain', through: true }
        checked++
        // Held means touching: a standoff or boss at the hole, or a screw through it.
        if (!probeAxis(BOARD, axis, (n) => n.startsWith(PART_PREFIX), tol + 0.05).length) free.push(i + 1)
      })
      if (free.length)
        report({
          rule: 'board_holes_unused',
          severity: 'warning',
          message: `board mounting ${free.length === 1 ? 'hole' : 'holes'} ${free.join(', ')} hold nothing: no standoff, boss or screw at ${free.length === 1 ? 'it' : 'them'}`,
          objects: [BOARD],
          fix: 'Put a standoff or boss under each mounting hole (same parameters as the hole positions) and fasteners through them.',
          at: [r2(holes[free[0] - 1].x), r2(holes[free[0] - 1].y), r2(b[1][2])],
        })
    }
  }
  probe.dispose()

  const rank = { error: 0, warning: 1, info: 2 }
  problems.sort((x, y) => rank[x.severity] - rank[y.severity] || x.id.localeCompare(y.id))
  const count = (s: AssemblyProblem['severity']) => problems.filter((x) => x.severity === s).length
  return {
    ok: count('error') === 0,
    counts: { errors: count('error'), warnings: count('warning'), info: count('info') },
    bodies: names.length,
    ground,
    groups,
    holes: { axes: axesCount, checked },
    problems,
    skipped,
    limitations: [
      'Contact is geometric (distance ≤ tol): a part that merely touches counts as held for floating; unfastened_contact then names contacts with no screw, mate or shared fastener.',
      'Hole axes are probed along the axis for 2·d + 5 mm past each open end; parts further away, and holes moved by transform/pattern/mirror after drilling (or instance copies), are not checked.',
      'Strength of the joint, screw length and thread engagement are not verified.',
    ],
  }
}
