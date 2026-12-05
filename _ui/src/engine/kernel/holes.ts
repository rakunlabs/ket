// Hole stacks: holes on one part (hole on a face), holes on the next parts
// that continue the same axes (hole with from), and the fasteners that go
// through a stack. Like an assembly hole series in professional CAD: each
// hole feature records its axes, so the next part's holes and the screws
// sit on exactly those axes, wherever the parts are moved to.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { type Feature, holeStack, placeChain } from '../doc'
import { num } from '../expr'
import { INSERTS, SCREWS, insert, screw, stockLength } from '../fasteners'
import type { Kernel } from '../kernel'
import type { SketchFrame } from './types'
import type { Selector } from '../doc'
import { type Pose, IDENTITY, applyPose, compose, placePose, rotate } from '../mates'
import { METRIC, stdSpec } from '../stdparts'
import { type V3, add3 as add, dot3 as dot, len3, mul3 as mul, norm3, sub3 as sub } from '../vec3'
import { matePoseOf, poseShape, stdPoseOf, stdShape } from './assembly'
import { cone, points, rod, throughDepth } from './mechanical'
import { place, vec } from './placement'
import { bboxOf, volumeOf } from './shapes'

type F<T extends Feature['type']> = Extract<Feature, { type: T }>

/** One drilled hole axis, world coordinates where the hole feature was built. */
interface AxisRec {
  /** Index of the position (at) or of the from hole's axis. */
  index: number
  /** Entry point on the part's surface (the face for face holes, where the axis meets the part for from holes). */
  origin: V3
  /** Into the material, unit. */
  dir: V3
  d: number
  /** Depth drilled into the material, mm (through: the wall the axis crosses). */
  depth: number
  kind: string
  through: boolean
  size?: string
  /** Where the screw head (or washer) sits, along dir from origin: the counterbore floor, 0 on a face, 0 for a countersink (flush head). */
  seat: number
}

interface HoleRec {
  target: string
  from?: string
  axes: AxisRec[]
  /** Indices of the from hole's axes that do not meet the target. */
  missed: number[]
}

/** A hole axis as the queries see it: where it is now (after the part moved), with the body it ends up in. */
export interface HoleAxisInfo {
  index: number
  origin: V3
  dir: V3
  d: number
  depth: number
  /** Same as depth: how deep the hole goes into its target. */
  depth_into_target: number
  kind: string
  through: boolean
  size?: string
  seat: number
  /** The body the hole is part of now (after fillets, transforms, unions). */
  body: string
}

const holeRecs = new WeakMap<Kernel, Map<string, HoleRec>>()
function recs(k: Kernel): Map<string, HoleRec> {
  let m = holeRecs.get(k)
  if (!m) holeRecs.set(k, (m = new Map()))
  return m
}

/** What a fasteners feature put in: BOM rows (designation and count). */
export interface FastenerPart {
  kind: string
  size: string
  designation: string
  count: number
}
const fastenerRecs = new WeakMap<Kernel, Map<string, FastenerPart[]>>()
function fRecs(k: Kernel): Map<string, FastenerPart[]> {
  let m = fastenerRecs.get(k)
  if (!m) fastenerRecs.set(k, (m = new Map()))
  return m
}

/** The parts of a built fasteners feature (for the BOM). */
export function fastenerParts(k: Kernel, name: string): FastenerPart[] | undefined {
  return k.has(name) ? fRecs(k).get(name) : undefined
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0
const r6v = (v: V3): V3 => [r6(v[0]), r6(v[1]), r6(v[2])]

/**
 * Where a line through o along u runs inside a shape: sorted [t0, t1]
 * intervals (t along u from o), touching pieces merged.
 */
export function raySegments(shape: Shape3D, o: V3, u: V3): [number, number][] {
  const [lo, hi] = bboxOf(shape)
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  const reach = len3(sub(c, o)) + len3(sub(hi, lo)) + 10
  const oc = R.getOC()
  const line = R.makeLine(add(o, mul(u, -reach)), add(o, mul(u, reach)))
  const progress = new oc.Message_ProgressRange()
  const op = new oc.BRepAlgoAPI_Common(shape.wrapped, line.wrapped, progress)
  const segs: [number, number][] = []
  try {
    op.Build()
    const res = R.cast(op.Shape()) as unknown as { edges: { startPoint: { toTuple(): V3 }; endPoint: { toTuple(): V3 } }[]; delete(): void }
    for (const e of res.edges) {
      const a = dot(sub(e.startPoint.toTuple(), o), u)
      const b = dot(sub(e.endPoint.toTuple(), o), u)
      segs.push(a < b ? [a, b] : [b, a])
    }
    res.delete()
  } finally {
    op.delete()
    progress.delete()
    line.delete()
  }
  segs.sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const s of segs) {
    const last = out[out.length - 1]
    if (last && s[0] <= last[1] + 1e-4) last[1] = Math.max(last[1], s[1])
    else out.push([s[0], s[1]])
  }
  return out
}

/**
 * A face frame whose u follows the part: on a moved part (mate, instance, transform) the
 * face's u is the part's own X turned with it (else world X, which differs per copy),
 * so the same at lands on the same spot of every copy of a part.
 */
function partFrame(k: Kernel, target: string, fr: SketchFrame): SketchFrame {
  const pose = bodyPose(k, target)
  if (!pose) return fr
  const n = fr.normal
  for (const ref of [[1, 0, 0], [0, 1, 0]] as V3[]) {
    const w = rotate(pose.r, ref)
    const d = dot(w, n)
    const u0: V3 = [w[0] - d * n[0], w[1] - d * n[1], w[2] - d * n[2]]
    if (len3(u0) < 0.3) continue
    const u = norm3(u0)
    const v: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]
    return { ...fr, u: r6v(u), v: r6v(v) }
  }
  return fr
}

/**
 * A face selector given in the part's own coordinates (local: true): its near / inBox points and its
 * direction words are taken in the frame the part was modelled in, then moved with the part, so the
 * selector keeps picking the same face of every copy and in every pose.
 */
function worldFace(k: Kernel, target: string, sel: Selector): Selector {
  if (!sel.local) return sel
  const pose = bodyPose(k, target) ?? IDENTITY
  const p = k.parameters
  const { local: _l, ...rest } = sel
  const out: Selector = { ...rest }
  if (sel.near) out.near = r6v(applyPose(pose, vec(sel.near, p, 'face.near')))
  if (sel.inBox) {
    // The box's 8 corners moved with the part; the world box around them (a turned box grows a little).
    const a = vec(sel.inBox[0], p, 'face.inBox[0]')
    const b = vec(sel.inBox[1], p, 'face.inBox[1]')
    const pts: V3[] = []
    for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) pts.push(applyPose(pose, [x, y, z]))
    out.inBox = [r6v([0, 1, 2].map((i) => Math.min(...pts.map((q) => q[i]))) as V3), r6v([0, 1, 2].map((i) => Math.max(...pts.map((q) => q[i]))) as V3)]
  }
  if (sel.where) out.where = undefined
  return { ...out, ...(sel.where ? { where: sel.where } : {}), __pose: pose } as Selector
}

/** Picks one flat face of target by a local selector: direction words are tested against the part's own axes. */
function localFaceIndex(k: Kernel, target: string, sel: Selector): Selector {
  const anySel = sel as Selector & { __pose?: Pose }
  const pose = anySel.__pose
  const { __pose: _p, ...plain } = anySel
  if (!pose || !sel.where) return plain
  const faces = k.faces(target, { ...plain, where: undefined })
  const terms = sel.where.split(/\s+and\s+/)
  const axisOf = (ax: string): V3 => rotate(pose.r, [ax === 'X' ? 1 : 0, ax === 'Y' ? 1 : 0, ax === 'Z' ? 1 : 0])
  let picked = faces
  for (const term of terms) {
    const m = /^(not\s+)?([<>+\-|#])([XYZ])$/.exec(term.trim())
    if (!m) throw new Error(`face selector "${term}" with local: use >Z <Z +Z -Z |Z #Z (part axes), joined with " and "`)
    const [, neg, op, ax] = m
    const u = axisOf(ax)
    let keep: (f: (typeof faces)[number]) => boolean
    if (op === '>' || op === '<') {
      const vals = picked.map((f) => dot(f.center, u))
      const ext = op === '>' ? Math.max(...vals) : Math.min(...vals)
      keep = (f) => Math.abs(dot(f.center, u) - ext) < 1e-3
    } else if (op === '+' || op === '-') keep = (f) => !!f.normal && dot(f.normal, u) * (op === '+' ? 1 : -1) > 1 - 1e-3
    else if (op === '|') keep = (f) => !!f.normal && Math.abs(dot(f.normal, u)) > 1 - 1e-3
    else keep = (f) => !!f.normal && Math.abs(dot(f.normal, u)) < 1e-3
    picked = picked.filter((f) => (neg ? !keep(f) : keep(f)))
  }
  if (picked.length !== 1) throw new Error(`the local face selector picks ${picked.length} faces of "${target}"; make it pick one (add near or inBox in the part's own coordinates; list_faces shows them)`)
  const c = picked[0].center
  return { type: 'plane', inBox: [c.map((v) => v - 1e-3) as V3, c.map((v) => v + 1e-3) as V3] }
}

/** The placement of a body from the shape it was made from: through mates, instances and transforms (undefined when it was not moved). */
function bodyPose(k: Kernel, name: string, depth = 0): Pose | undefined {
  const f = k.doc?.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  const p = k.parameters
  if (f.type === 'std_part') return stdPoseOf(k, name)?.pose
  if (f.type === 'instance' || f.type === 'transform') {
    const src = f.type === 'instance' ? f.of : f.target
    const own = f.mate ? matePoseOf(k, f.name) : f.type === 'transform' && f.align ? undefined : placePose(vec(f.rotate, p, `${f.name}.rotate`), vec(f.translate, p, `${f.name}.translate`))
    if (!own) return undefined
    const inner = bodyPose(k, src, depth + 1)
    return inner ? compose(own, inner) : own
  }
  // Changes in place (holes, fillets, unions onto it) keep the placement of what they change.
  const inputs = f.type === 'boolean' ? [f.target] : 'target' in f && typeof f.target === 'string' ? [f.target] : []
  return inputs[0] ? bodyPose(k, inputs[0], depth + 1) : undefined
}

/**
 * Where the axis runs through a part that already has a bore there (a standoff, a servo tab, a bought part):
 * no material on the axis itself, so read the material around it, 8 directions at radius r; the first wall.
 */
function aroundAxis(target: Shape3D, o: V3, dir: V3, r: number): [number, number][] {
  const u = norm3(Math.abs(dir[2]) < 0.9 ? cross(dir, [0, 0, 1]) : cross(dir, [1, 0, 0]))
  const v = cross(dir, u)
  let best: [number, number] | undefined
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    const segs = raySegments(target, add(o, add(mul(u, Math.cos(a) * r), mul(v, Math.sin(a) * r))), dir).filter((g) => g[1] > 1e-3)
    if (segs.length && (!best || segs[0][0] < best[0] - 1e-6)) best = segs[0]
  }
  return best ? [best] : []
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** The rigid move of one feature that carries a body on (identity for changes in place). */
function stepPose(k: Kernel, f: Feature): Pose | undefined {
  if (f.type !== 'transform') return IDENTITY
  const p = k.parameters
  if (f.mate) return matePoseOf(k, f.name)
  const rot = vec(f.rotate, p, `${f.name}.rotate`)
  if (f.align) {
    if (k.isMeshBody(f.target)) return undefined
    const s = place(k.shape(f.target), { rotate: f.rotate }, p, f.name)
    const t = k.alignOffset(f, bboxOf(s))
    s.delete()
    return { r: placePose(rot, [0, 0, 0]).r, t }
  }
  return placePose(rot, vec(f.translate, p, `${f.name}.translate`))
}

/** The move from where a hole feature was built to where its body is now (features before `before`), and that body. */
function moveOf(k: Kernel, name: string, before?: string): { pose: Pose; body: string } {
  let pose = IDENTITY
  let body = name
  for (const f of placeChain(k.doc!, name, before)) {
    if (!k.has(f.name)) break
    const step = stepPose(k, f)
    if (!step) break
    pose = compose(step, pose)
    body = f.name
  }
  return { pose, body }
}

function placedAxes(k: Kernel, name: string, before?: string): { rec: HoleRec; axes: (AxisRec & { body: string })[] } {
  const rec = recs(k).get(name)
  const f = k.doc?.features.find((x) => x.name === name)
  if (!f || f.type !== 'hole') throw new Error(`"${name}" is not a hole feature; list_holes lists them`)
  if (!rec || !k.has(name)) throw new Error(`hole "${name}" is not built (it failed or comes later); fix it first`)
  const { pose, body } = moveOf(k, name, before)
  return { rec, axes: rec.axes.map((a) => ({ ...a, origin: r6v(applyPose(pose, a.origin)), dir: r6v(norm3(rotate(pose.r, a.dir))), body })) }
}

/** Kernel.holeAxes: every axis of a built hole feature, where its part is now. */
export function holeAxes(k: Kernel, name: string): HoleAxisInfo[] {
  return placedAxes(k, name).axes.map((a) => ({ index: a.index, origin: a.origin, dir: a.dir, d: r6(a.d), depth: r6(a.depth), depth_into_target: r6(a.depth), kind: a.kind, through: a.through, ...(a.size ? { size: a.size } : {}), seat: r6(a.seat), body: a.body }))
}

/** list_holes: hole features with their axes, what they continue and what uses them. */
export function listHoles(k: Kernel, name?: string): Record<string, unknown>[] {
  const doc = k.doc
  if (!doc) return []
  const holes = doc.features.filter((f): f is F<'hole'> => f.type === 'hole' && (!name || f.name === name))
  if (name && !holes.length) throw new Error(`"${name}" is not a hole feature; holes are: ${doc.features.filter((f) => f.type === 'hole').map((f) => f.name).join(', ') || '(none)'}`)
  return holes.map((f) => {
    const usedBy = [
      ...doc.features.filter((g) => g.type === 'hole' && g.from === f.name).map((g) => g.name),
      ...doc.features.filter((g) => g.type === 'fasteners' && (g.holes === f.name || holeStack(doc, g.holes, g.name).includes(f.name))).map((g) => g.name),
    ]
    const base = { name: f.name, target: f.target, ...(f.from ? { from: f.from } : {}), kind: f.kind ?? 'plain', ...(f.size ? { size: f.size } : {}), used_by: usedBy }
    try {
      const { rec, axes } = placedAxes(k, f.name)
      return { ...base, body: axes[0]?.body ?? f.name, axes: holeAxes(k, f.name).map(({ body: _b, depth_into_target: _d, ...a }) => a), ...(rec.missed.length ? { missed: rec.missed.map((i) => `axis ${i} of ${f.from} does not meet ${f.target}`) } : {}) }
    } catch (e) {
      return { ...base, error: (e as Error).message }
    }
  })
}

/** The screw size of a hole: its own, else the hole it continues. */
function sizeOf(k: Kernel, f: F<'hole'>, depth = 0): string | undefined {
  if (f.size || !f.from || depth > 50) return f.size
  const g = k.doc?.features.find((x) => x.name === f.from)
  return g?.type === 'hole' ? sizeOf(k, g, depth + 1) : undefined
}

export function makeHole(k: Kernel, f: F<'hole'>, warnings: string[]): Shape3D {
  const p = k.parameters
  const n = (e: Parameters<typeof num>[0], field: string, fb?: number) => num(e, p, `${f.name}.${field}`, fb)
  recs(k).delete(f.name)
  const kind = f.kind ?? 'plain'
  const size = sizeOf(k, f)
  const s = size ? screw(size, f.name) : undefined
  const extra = n(f.clearance, 'clearance', 0)
  if ((kind === 'counterbore' || kind === 'countersink') && !s) throw new Error(`a ${kind} needs size (M2..M6) for the head`)
  if (kind === 'insert' && !size) throw new Error('an insert hole needs size (M2..M5): the insert sets the hole')
  const ins = kind === 'insert' ? insert(size!, f.name) : undefined

  // Axes: from the face (u, v), or from the hole this one continues.
  let entries: { index: number; origin: V3; dir: V3; seg?: [number, number] }[]
  let fromD: number | undefined
  const missed: number[] = []
  const target = k.shape(f.target)
  try {
    if (f.from) {
      if (f.from === f.name) throw new Error('a hole cannot continue itself; from names the hole on the part before this one')
      if (f.face || f.at) warnings.push('face and at are not used with from: the holes follow the axes of the from hole')
      const src = placedAxes(k, f.from, f.name)
      if (src.axes[0]?.body === f.target) throw new Error(`from "${f.from}" is a hole in "${f.target}" itself; from names the hole on the other part (the one this part is fastened to)`)
      fromD = src.axes[0]?.d
      entries = []
      for (const a of src.axes) {
        let segs = raySegments(target, a.origin, a.dir).filter((g) => g[1] > 1e-3)
        if (!segs.length) segs = aroundAxis(target, a.origin, a.dir, a.d / 2 + 0.4)
        if (!segs.length) {
          missed.push(a.index)
          continue
        }
        const g = segs[0]
        const t0 = Math.max(g[0], 0)
        entries.push({ index: a.index, origin: add(a.origin, mul(a.dir, t0)), dir: a.dir, seg: [t0, g[1]] })
      }
      // A part that takes only some axes on purpose (one standoff of four, one bracket of two) is fine when the
      // missed axes are taken by other holes continuing the same from; warn only about axes nothing takes.
      const takenElsewhere = new Set<number>()
      for (const g of k.doc!.features) {
        if (g.type !== 'hole' || g.from !== f.from || g.name === f.name) continue
        const r = recs(k).get(g.name)
        if (r) for (const a of r.axes) takenElsewhere.add(a.index)
      }
      const lone = missed.filter((i) => !takenElsewhere.has(i))
      const sibling = k.doc!.features.some((g) => g.type === 'hole' && g.from === f.from && g.name !== f.name)
      if (!sibling) for (const i of lone) warnings.push(`hole ${i} of ${f.from} misses ${f.target}: the parts are not aligned (the axis runs from the ${f.from} entry face along its direction and never meets ${f.target}); move ${f.target} under the holes, or check list_holes`)
      if (!entries.length) throw new Error(`no axis of "${f.from}" meets "${f.target}": the parts are not aligned. The axes go from the face of ${f.from} into its part and on; ${f.target} must lie further along them (list_holes shows the axes; measure_between the parts)`)
    } else {
      if (!f.face || !f.at) throw new Error('give face and at (holes on a face of target), or from (the hole on the part this one is fastened to)')
      const fr = partFrame(k, f.target, k.faceFrame(f.target, localFaceIndex(k, f.target, worldFace(k, f.target, f.face)), 0, f.name))
      const into = mul(fr.normal, -1)
      entries = points(fr, f.at, p, f.name).map((c, index) => {
        // The wall under the point, for the record (through depth, entry below a step). Where the part already
        // has a hole there (a servo tab, a bought part), the axis finds no material: read the wall beside it.
        let segs = raySegments(target, c, into).filter((g) => g[1] > 1e-3 && g[0] > -1e-3)
        if (!segs.length || segs[0][0] > 1e-3) {
          // Around the hole in 8 directions, just outside its radius: the thinnest wall that starts at the face.
          const r0 = (s?.normal ?? (f.d !== undefined ? n(f.d, 'd') : 3)) / 2 + 0.4
          let best: [number, number] | undefined
          for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4
            const off = add(mul(fr.u, Math.cos(a) * r0), mul(fr.v, Math.sin(a) * r0))
            const ring = raySegments(target, add(c, off), into).filter((g) => g[1] > 1e-3 && g[0] > -1e-3 && g[0] < 1e-3)
            if (ring.length && (!best || ring[0][1] < best[1])) best = ring[0]
          }
          if (best) segs = [best]
        }
        return { index, origin: c, dir: into, ...(segs[0] ? { seg: segs[0] } : {}) }
      })
    }
  } finally {
    target.delete()
  }

  let d: number
  if (f.d !== undefined) d = n(f.d, 'd')
  else if (ins) d = ins.hole
  else if (s) d = kind === 'tapped' ? s.tap : f.fit === 'close' ? s.close : s.normal
  else if (fromD !== undefined && kind === 'plain') d = fromD
  else throw new Error('give size (M2..M6) or d')
  d += extra
  if (!(d > 0)) throw new Error('the hole diameter must be > 0')

  // Depth: given, else the engagement for blind kinds, else through.
  const given = f.depth !== undefined ? n(f.depth, 'depth') : undefined
  if (given !== undefined && !(given > 0)) throw new Error('depth must be > 0')
  const blindDefault = ins ? ins.length + 0.5 : kind === 'tapped' && f.from && s ? 2 * s.d : undefined
  if (f.depth === undefined && kind === 'tapped' && !f.from) warnings.push('a tapped hole through the whole body: give depth for a blind hole')
  const faceThrough = !f.from && f.face ? throughDepth(k, f.target, k.faceFrame(f.target, localFaceIndex(k, f.target, worldFace(k, f.target, f.face)), 0, f.name)) : undefined

  const tools: Shape3D[] = []
  const axes: AxisRec[] = []
  const lift = 0.5
  const seat = kind === 'counterbore' ? s!.head_h + 0.2 : 0
  for (const e of entries) {
    const wall = e.seg ? e.seg[1] - Math.max(e.seg[0], 0) : undefined
    let depth: number
    let through = false
    if (given !== undefined) depth = given
    else if (blindDefault !== undefined) depth = blindDefault
    else {
      through = true
      // Through the wall under the point (a tab, a flange), not the whole body behind it; the box depth when the wall is unknown.
      depth = f.from ? wall! + 1 : wall !== undefined ? wall + 1 : faceThrough!
    }
    if (blindDefault !== undefined && given === undefined && wall !== undefined && depth >= wall - 1e-6) {
      warnings.push(`hole ${e.index}: the ${kind === 'insert' ? `insert hole (${depth.toFixed(1)} mm)` : `tapped hole (${depth.toFixed(1)} mm)`} goes through the ${wall.toFixed(1)} mm wall of ${f.target}; make the part thicker there or give depth`)
    }
    if ((kind === 'counterbore' || kind === 'countersink') && wall !== undefined) {
      const head = kind === 'counterbore' ? seat : (s!.csk_d - s!.d) / 2
      if (head > wall - 0.8 - 1e-6) warnings.push(`hole ${e.index}: the ${kind} (${head.toFixed(1)} mm deep) leaves ${Math.max(0, wall - head).toFixed(1)} mm of the ${wall.toFixed(1)} mm wall under the head; the head would sink into the next part. Make the wall at least ${(head + 1.2).toFixed(1)} mm, or use a plain hole with the head on the face`)
    }
    const top = add(e.origin, mul(e.dir, -lift))
    tools.push(rod(top, e.dir, d / 2, depth + lift))
    if (kind === 'counterbore') tools.push(rod(top, e.dir, (s!.head_d + 0.4 + extra) / 2, s!.head_h + 0.2 + lift))
    if (kind === 'countersink') {
      const rh = (s!.csk_d + extra) / 2
      tools.push(cone(top, e.dir, rh + lift, d / 2, rh - d / 2 + lift))
    }
    const real = through ? (wall ?? depth - 1) : wall !== undefined ? Math.min(depth, wall) : depth
    axes.push({ index: e.index, origin: r6v(e.origin), dir: r6v(norm3(e.dir)), d, depth: real, kind, through, ...(size ? { size } : {}), seat })
  }

  let body = k.shape(f.target)
  const before = volumeOf(body)
  const holes = tools.length === 1 ? tools[0] : (tools.reduce((a, b) => a.fuse(b) as Shape3D) as Shape3D)
  body = body.cut(holes)
  if (Math.abs(volumeOf(body) - before) < 1e-6) warnings.push(`the holes removed no material: they are not on "${f.target}" (check at; the face center is the origin)`)
  recs(k).set(f.name, { target: f.target, ...(f.from ? { from: f.from } : {}), axes, missed })
  return body
}

/** The turn taking +Z onto z. */
function turnTo(z: V3): number[] {
  const u = norm3(z)
  const c = u[2]
  if (c > 1 - 1e-12) return IDENTITY.r
  if (c < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1]
  // Rodrigues about k = Z × u.
  const k: V3 = norm3([-u[1], u[0], 0])
  const s = Math.sqrt(1 - c * c)
  const C = 1 - c
  const [x, y, w] = k
  return [c + x * x * C, x * y * C - w * s, x * w * C + y * s, y * x * C + w * s, c + y * y * C, y * w * C - x * s, w * x * C - y * s, w * y * C + x * s, c + w * w * C]
}

/** A countersunk screw ISO 10642 in its natural frame: head top at z = 0, cone down to the shank, overall length L. */
function countersunk(sz: string, L: number): Shape3D {
  const s = SCREWS[sz]
  const h = (s.csk_d - s.d) / 2
  const head = cone([0, 0, 0], [0, 0, -1], s.csk_d / 2, s.d / 2, h)
  return head.fuse(R.makeCylinder(s.d / 2, L - h + 0.01, [0, 0, -L], [0, 0, 1])) as Shape3D
}

export function makeFasteners(k: Kernel, f: F<'fasteners'>, warnings: string[]): Shape3D {
  const p = k.parameters
  const doc = k.doc!
  fRecs(k).delete(f.name)
  const first = doc.features.find((x) => x.name === f.holes)
  if (!first || first.type !== 'hole') throw new Error(`holes must name a hole feature (the first of the stack, where the heads go); "${f.holes}" is ${first ? `a ${first.type}` : 'not a feature'}. list_holes lists the holes`)
  const { axes: heads } = placedAxes(k, first.name, f.name)
  const members = holeStack(doc, first.name, f.name).map((m) => ({ name: m, axes: placedAxes(k, m, f.name).axes }))
  const size = (f.size ?? heads[0]?.size ?? sizeOf(k, first))?.toUpperCase()
  if (!size) throw new Error(`give size: "${first.name}" has no screw size (it was drilled by d)`)
  const m = METRIC[size]
  if (!m) throw new Error(`unknown size "${size}"; sizes: ${Object.keys(METRIC).join(', ')}`)
  const kind = f.kind ?? 'screw'
  const csk = heads.some((a) => a.kind === 'countersink')
  if (csk && kind === 'bolt') warnings.push('a hex bolt head does not sit in a countersink; use kind screw (countersunk ISO 10642 there) or a counterbore')
  if (kind === 'bolt' && heads.some((a) => a.kind === 'counterbore')) warnings.push(`a hex bolt head (${m.hex.s} mm across flats) does not fit the socket head counterbore; use kind screw or a plain hole`)
  const washerH = f.washer ? m.washer.h : 0
  const fixedLen = f.length !== undefined && f.length !== 'auto' ? num(f.length, p, `${f.name}.length`) : undefined
  if (fixedLen !== undefined && !(fixedLen > 0)) throw new Error('length must be > 0 (or "auto")')

  const shapes: Shape3D[] = []
  const counts = new Map<string, FastenerPart>()
  const count = (part: Omit<FastenerPart, 'count'>) => {
    const r = counts.get(part.designation) ?? { ...part, count: 0 }
    r.count++
    counts.set(part.designation, r)
  }
  const lengths = new Set<number>()
  const noWasher = new Set<number>()
  for (const h of heads) {
    const u = h.dir
    // The stack on this axis: the first hole and every member axis on the same line.
    const onLine = (a: AxisRec) => dot(a.dir, u) > 1 - 1e-4 && len3(sub(sub(a.origin, h.origin), mul(u, dot(sub(a.origin, h.origin), u)))) < 0.05
    const parts = [{ hole: first.name, a: h as AxisRec, t: 0 }, ...members.flatMap((mb) => mb.axes.filter(onLine).map((a) => ({ hole: mb.name, a: a as AxisRec, t: dot(sub(a.origin, h.origin), u) })))]
    parts.sort((x, y) => x.t - y.t)
    const last = parts[parts.length - 1]
    const end = Math.max(...parts.map((x) => x.t + x.a.depth))
    const blind = last.a.kind === 'tapped' || last.a.kind === 'insert'
    const where = `axis ${h.index}`
    if (parts.length === 1) warnings.push(`${where}: no hole continues it (only ${first.name}), so the screw holds nothing; add a hole with from: "${first.name}" on the part it fastens`)
    // Under the head: from the seat (counterbore floor, face, or the countersink top) less a washer.
    // A washer under the head only where it fits: not in a countersink, not in a counterbore narrower than the washer.
    const headWasher = f.washer && !(csk && kind === 'screw') && !(h.kind === 'counterbore' && m.washer.d2 > (SCREWS[size]?.head_d ?? 0) + 0.4)
    if (f.washer && h.kind === 'counterbore' && !headWasher) noWasher.add(h.index)
    const headAt = csk && kind === 'screw' ? 0 : h.seat - (headWasher ? washerH : 0)
    let L: number
    let nutAt: number | undefined
    if (fixedLen !== undefined) L = fixedLen
    else if (blind) {
      const want = end - headAt - 0.5
      const got = stockLength(size, want, 'down')
      if (got === undefined) throw new Error(`${where}: the stack is only ${want.toFixed(1)} mm deep under the head, shorter than the shortest ${size} screw; make the tapped / insert hole deeper or give length`)
      L = got
    } else if (f.nut) {
      const want = end + washerH - headAt + m.nut.m + 1
      const got = stockLength(size, want, 'up')
      if (got === undefined) throw new Error(`${where}: the stack needs a ${want.toFixed(1)} mm ${size} screw with the nut, longer than stock; use a larger size or a tapped / insert hole in the last part`)
      L = got
    } else {
      L = stockLength(size, end - headAt, 'down') ?? stockLength(size, end - headAt, 'up')!
      if (parts.length > 1) warnings.push(`${where}: the stack ends in a clearance hole (${last.hole}), so nothing takes the thread; make the last hole kind tapped or insert, or set nut: true`)
    }
    lengths.add(L)
    const tip = headAt + L
    if (blind && tip > end + 1e-6) warnings.push(`${where}: the ${L} mm screw is ${(tip - end).toFixed(1)} mm longer than the ${last.a.kind} hole in ${last.hole}: it bottoms out; make the hole deeper or the screw shorter`)
    if (!blind && !f.nut && tip > end + 1e-6 && parts.length > 1) warnings.push(`${where}: the screw sticks out ${(tip - end).toFixed(1)} mm past ${last.hole}`)
    if (blind) {
      const engage = tip - last.t
      if (last.a.kind === 'tapped' && engage < 1.5 * m.d - 1e-6) warnings.push(`${where}: only ${Math.max(engage, 0).toFixed(1)} mm of thread in the tapped hole of ${last.hole} (want ≥ ${(1.5 * m.d).toFixed(1)} mm = 1.5 × d in plastic); a longer screw or a deeper hole`)
      const ins = INSERTS[size]
      if (last.a.kind === 'insert' && ins && engage < Math.min(ins.length, 1.5 * m.d) - 1e-6) warnings.push(`${where}: the screw reaches only ${Math.max(engage, 0).toFixed(1)} mm into the ${ins.length} mm insert in ${last.hole}; a longer screw`)
    }
    if (f.nut) {
      nutAt = end + washerH
      if (tip < nutAt + m.nut.m - 1e-6) warnings.push(`${where}: the ${L} mm screw does not reach through the nut; a longer screw`)
    }

    // Shapes: natural frames along +Z, turned so -Z (the shank) runs along u.
    const r = turnTo(mul(u, -1))
    const at = (t: number): Pose => ({ r, t: add(h.origin, mul(u, t)) })
    if (csk && kind === 'screw') {
      shapes.push(poseShape(countersunk(size, L), at(0)))
      count({ kind: 'screw', size, designation: `Countersunk screw ISO 10642 ${size}×${L}` })
    } else {
      const spec = stdSpec(kind, size, L)
      shapes.push(poseShape(stdShape(spec, 0), at(headAt)))
      count({ kind, size, designation: spec.designation })
    }
    if (headWasher) {
      const w = stdSpec('washer', size)
      // Washers stand on z = 0..h: under the head they reach from headAt to the seat.
      shapes.push(poseShape(stdShape(w, 0), at(h.seat)))
      count({ kind: 'washer', size, designation: w.designation })
    }
    if (nutAt !== undefined) {
      const rUp = turnTo(u)
      const nut = stdSpec('nut', size)
      if (f.washer) {
        const w = stdSpec('washer', size)
        shapes.push(poseShape(stdShape(w, 0), { r: rUp, t: add(h.origin, mul(u, end)) }))
        count({ kind: 'washer', size, designation: w.designation })
      }
      shapes.push(poseShape(stdShape(nut, 0), { r: rUp, t: add(h.origin, mul(u, nutAt)) }))
      count({ kind: 'nut', size, designation: nut.designation })
    }
  }
  if (!shapes.length) throw new Error(`"${first.name}" has no hole axes`)
  if (noWasher.size) warnings.push(`no washer under the heads in the counterbore of ${first.name} (a ${size} washer is wider than the bore); the washer goes under the nut only`)
  if (lengths.size > 1) warnings.push(`the axes need different lengths (${[...lengths].sort((a, b) => a - b).join(', ')} mm); get_bom lists each`)
  fRecs(k).set(f.name, [...counts.values()])
  return (shapes.length === 1 ? shapes[0] : R.makeCompound(shapes)) as Shape3D
}
