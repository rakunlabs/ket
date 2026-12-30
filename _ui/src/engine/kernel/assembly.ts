// Assemblies in the kernel: connector frames read from faces (flat faces
// and cylinders), mates that place a body by them, and standard parts
// (bearings, extrusion, rods, nuts, washers, screws) as B-rep solids.

import * as R from 'replicad'
import type { Face, Shape3D } from 'replicad'

import { type Feature, type MateConnector, type Selector, effectiveParameters } from '../doc'
import { num } from '../expr'
import type { Kernel } from '../kernel'
import { type Frame, type MateInfo, type Pose, IDENTITY, JOINT_DOF, applyPose, axisPose, compose, limitProblems, frameX, matePose, mateReport, placePose, refX, rotate, rotation } from '../mates'
import { type StdSpec, EXTRUSIONS, LINEAR_BEARINGS, stdSpec } from '../stdparts'
import { type V3, dot3, len3, mul3, norm3, sub3 } from '../vec3'
import { type LinkModel, type LinkRec, round as lround, solveLoops, unknownsOf } from '../linkage'
import { cylinderOf } from './cylinders'
import { actuatorShape } from './actuator'
import { batteryShape } from './battery'
import { moduleShape } from './modules'
import { robotShape } from './robot'
import { vec } from './placement'
import { centerOf, directionOf, friendlyType, selectIndexed } from './selectors'
import { type Body, isMesh } from './shapes'

type F<T extends Feature['type']> = Extract<Feature, { type: T }>
type Mated = F<'transform'> | F<'instance'> | F<'std_part'>

/** A connector frame in world coordinates, with what it was read from. */
export interface ConnectorFrame extends Frame {
  type: 'plane' | 'cylinder' | 'point' | 'named'
  radius?: number
  /** Cylinders: the ends of the face on the axis and its length; hole: a bore (material outside). */
  start?: V3
  end?: V3
  length?: number
  hole?: boolean
  area?: number
  faces?: number
}

interface PartRecord {
  /** Pose of a std_part (from its natural frame), or the mate move of a mated transform / instance. */
  pose: Pose
  spec?: StdSpec
  mate?: ReturnType<typeof mateReport> & { to: string; kind: string }
}

const records = new WeakMap<Kernel, Map<string, PartRecord>>()
function recs(k: Kernel): Map<string, PartRecord> {
  let m = records.get(k)
  if (!m) records.set(k, (m = new Map()))
  return m
}

const mateRecords = new WeakMap<Kernel, Map<string, MateInfo>>()
function mateRecs(k: Kernel): Map<string, MateInfo> {
  let m = mateRecords.get(k)
  if (!m) mateRecords.set(k, (m = new Map()))
  return m
}

/** The solved mates of the built bodies, in feature order (for motion and get_mates). */
export function mateInfos(k: Kernel): MateInfo[] {
  const out: MateInfo[] = []
  for (const f of k.doc?.features ?? []) {
    if (!('mate' in f) || !f.mate || !k.has(f.name)) continue
    const m = mateRecs(k).get(f.name)
    if (m && m.to === f.mate.to && m.kind === f.mate.kind) out.push(m)
  }
  return out
}

/** Closed loops: each mated body's frames in local coordinates, the solved values of solve mates, and why a loop does not close. */
interface LinkState {
  recs: Map<string, LinkRec>
  /** The mate move of each mated body (from its coordinates before the move). */
  poses: Map<string, Pose>
  values: Map<string, number>
  errors: Map<string, string>
  warnings: Map<string, string[]>
}
const linkStates = new WeakMap<Kernel, LinkState>()
function links(k: Kernel): LinkState {
  let s = linkStates.get(k)
  if (!s) linkStates.set(k, (s = { recs: new Map(), poses: new Map(), values: new Map(), errors: new Map(), warnings: new Map() }))
  return s
}

const invert = (p: Pose): Pose => {
  const rt = [p.r[0], p.r[3], p.r[6], p.r[1], p.r[4], p.r[7], p.r[2], p.r[5], p.r[8]]
  const t = rotate(rt, p.t)
  return { r: rt, t: [-t[0], -t[1], -t[2]] }
}

/** A world frame in the coordinates of a body before its mate move (unchanged for a body that is not mated). */
function toLocal(k: Kernel, body: string, f: Frame): Frame {
  const p = links(k).poses.get(body)
  // The x reference goes along, so the solve measures angles from it as the build did and turns it with the body.
  const x = frameX(f)
  if (!p) return { origin: f.origin, z: norm3(f.z), x }
  const inv = invert(p)
  return { origin: applyPose(inv, f.origin), z: norm3(rotate(inv.r, f.z)), x: rotate(inv.r, x) }
}

/** What a mated feature's build depends on besides its definition: its solved loop value, error and warnings. */
export function linkKey(k: Kernel, name: string): string | undefined {
  const s = linkStates.get(k)
  if (!s) return undefined
  const v = s.values.get(name)
  const e = s.errors.get(name)
  const w = s.warnings.get(name)
  return v === undefined && !e && !w ? undefined : JSON.stringify([v, e, w])
}

/** The closed-loop model of the built design (frames in local coordinates), for motion and solve_linkage; undefined without loops. */
export function linkModel(k: Kernel): LinkModel | undefined {
  const s = linkStates.get(k)
  if (!s || !k.doc) return undefined
  const recs: LinkRec[] = []
  for (const f of k.doc.features) {
    if (!('mate' in f) || !f.mate) continue
    const r = s.recs.get(f.name)
    if (r && JSON.stringify(r.mate) === JSON.stringify(f.mate)) recs.push(r)
  }
  if (!recs.some((r) => r.mate.solve || r.close)) return undefined
  return { recs, parameters: effectiveParameters(k.doc) }
}

/**
 * After a build pass: solves the loops from the guesses in the document
 * (so the result depends on the document only, not on earlier builds) and
 * says whether the solved values, errors or warnings changed, in which case
 * the mated bodies are built again.
 */
export function solveBuiltLinks(k: Kernel): boolean {
  const s = links(k)
  const before = JSON.stringify([[...s.values].sort(), [...s.errors].sort(), [...s.warnings].sort()])
  const values = new Map<string, number>()
  const errors = new Map<string, string>()
  const warnings = new Map<string, string[]>()
  const m = linkModel(k)
  if (m) {
    const warn = (body: string, w: string) => warnings.set(body, [...(warnings.get(body) ?? []), w])
    const params = k.parameters
    const unknowns = unknownsOf(m, params)
    const closers = m.recs.filter((r) => r.close)
    if (!closers.length) for (const u of unknowns) warn(u.body, 'mate.solve without any close joint: nothing fixes its value, so it stays at its guess; add close to the link that closes the loop')
    else if (!unknowns.length) for (const r of closers) warn(r.body, 'close without any solve mate: nothing can move to close the loop; mark the dependent joints (rocker, coupler) solve: true')
    else {
      const sol = solveLoops(m, params, unknowns, unknowns.map((u) => u.guess))
      if (sol.ok) for (const [b, v] of sol.values) values.set(b, Math.round(v * 1e9) / 1e9)
      else {
        for (const r of closers) errors.set(r.body, `the loop closed by "${r.body}" on "${r.close!.to}" cannot close at these parameter values: the closing joint stays ${lround(sol.gap, 3)} mm apart (a link is too short or too long for this position, or the driven joint is past a dead point); change the link lengths or the driven value. solve_linkage shows over which values it closes`)
      }
      if (sol.ok && sol.rank < unknowns.length) for (const u of unknowns) warn(u.body, `the closures fix only ${sol.rank} of ${unknowns.length} solve values, so the loop can still move by itself and the solve keeps the guesses where it can; drive one of them or add a closure`)
      if (sol.ok && sol.cond < 1e-3) for (const r of closers) warn(r.body, 'the loop is at a toggle (dead) position here: a small change of the driven value moves the solved joints a lot; move away from it')
    }
  }
  s.values = values
  s.errors = errors
  s.warnings = warnings
  return JSON.stringify([[...values].sort(), [...errors].sort(), [...warnings].sort()]) !== before
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0
const r6v = (v: V3) => v.map(r6) as V3

/** Moves a shape by a rigid pose (a real copy of the geometry); consumes s. */
export function poseShape(s: Shape3D, p: Pose): Shape3D {
  const ident = p.r.every((v, i) => Math.abs(v - IDENTITY.r[i]) < 1e-12) && p.t.every((v) => Math.abs(v) < 1e-12)
  if (ident) return s
  const oc = R.getOC()
  const tr = new oc.gp_Trsf()
  const r = p.r
  tr.SetValues(r[0], r[1], r[2], p.t[0], r[3], r[4], r[5], p.t[1], r[6], r[7], r[8], p.t[2])
  const b = new oc.BRepBuilderAPI_Transform(s.wrapped, tr, true, false)
  const out = R.cast(b.Shape()) as Shape3D
  b.delete()
  tr.delete()
  s.delete()
  return out
}

function poseBody(b: Body, p: Pose): Body {
  return isMesh(b) ? b.pose(p.r, p.t) : poseShape(b, p)
}

function describeSel(sel: Selector): string {
  return JSON.stringify(sel)
}

/**
 * The connector frame of the faces a selector picks on a shape. Pieces of
 * one flat face (a face split by a slot) or of one cylinder (a bore split
 * in halves) count as one; anything else must be exactly one face.
 */
export function faceConnector(shape: Shape3D, sel: Selector, params: Map<string, number>, what: string, feature: string): ConnectorFrame {
  const { all, picked } = selectIndexed(shape, sel, true, params, `${what}.face`)
  const faces = picked.map((i) => all[i] as Face)
  const types = new Map<string, number>()
  for (const f of faces) types.set(friendlyType(f.geomType), (types.get(friendlyType(f.geomType)) ?? 0) + 1)
  const typeList = [...types].map(([t, n]) => `${n} ${t}`).join(', ')
  const fail = (why: string) =>
    new Error(
      `${what}: the face selector ${describeSel(sel)} matches ${faces.length} face${faces.length === 1 ? '' : 's'} of "${feature}"${faces.length ? ` (${typeList})` : ''} (it has ${all.length}); ${why}. A connector needs one flat face or one cylinder (shaft or bore): add type ("plane" / "cylinder"), near or inBox; list_connectors shows each face's frame`,
    )
  if (!faces.length) throw fail('nothing to connect to')
  if (faces.every((f) => f.geomType === 'PLANE')) {
    const ns = faces.map((f) => directionOf(f, true))
    if (ns.some((n) => !n)) throw fail('a face has no normal')
    const n = norm3(ns[0]!)
    const c0 = centerOf(faces[0])
    const same = faces.every((f, i) => dot3(norm3(ns[i]!), n) > 1 - 1e-6 && Math.abs(dot3(sub3(centerOf(f), c0), n)) < 1e-4)
    if (!same) throw fail('they are not one plane')
    const lo: V3 = [Infinity, Infinity, Infinity]
    const hi: V3 = [-Infinity, -Infinity, -Infinity]
    for (const f of faces) {
      const [a, b] = f.boundingBox.bounds as [V3, V3]
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], a[i])
        hi[i] = Math.max(hi[i], b[i])
      }
    }
    const origin: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
    // Project the box center onto the plane (a tilted face's box center lies off it).
    const off = dot3(sub3(origin, c0), n)
    const o = sub3(origin, mul3(n, off))
    return { type: 'plane', origin: r6v(o), z: r6v(n), area: r6(faces.reduce((s, f) => s + R.measureArea(f), 0)), faces: faces.length }
  }
  if (faces.every((f) => f.geomType === 'CYLINDRE')) {
    const cyls = faces.map((f) => cylinderOf(f))
    const c = cyls[0]
    const onAxis = (p: V3) => {
      const d = sub3(p, c.start)
      return len3(sub3(d, mul3(c.dir, dot3(d, c.dir))))
    }
    const same = cyls.every((x) => Math.abs(x.radius - c.radius) < 1e-4 && Math.abs(Math.abs(dot3(x.dir, c.dir)) - 1) < 1e-6 && onAxis(x.start) < 1e-4)
    if (!same) throw fail('they are not one cylinder')
    let t0 = Infinity
    let t1 = -Infinity
    for (const x of cyls) {
      const a = dot3(sub3(x.start, c.start), c.dir)
      const b = a + x.length * dot3(x.dir, c.dir)
      t0 = Math.min(t0, a, b)
      t1 = Math.max(t1, a, b)
    }
    const at = (t: number): V3 => r6v([c.start[0] + c.dir[0] * t, c.start[1] + c.dir[1] * t, c.start[2] + c.dir[2] * t])
    return { type: 'cylinder', origin: at((t0 + t1) / 2), z: c.dir, radius: c.radius, start: at(t0), end: at(t1), length: r6(t1 - t0), hole: c.hole, faces: faces.length }
  }
  throw fail(faces.length > 1 ? 'they are not one flat face or one cylinder' : `a ${typeList.replace(/^1 /, '')} face has no connector`)
}

/** The rigid move a mated transform / instance / std_part made when it was built (undefined for others). */
export function matePoseOf(k: Kernel, name: string): Pose | undefined {
  return recs(k).get(name)?.pose
}

/** The std part a body is (through plain transforms, instances and mates), with its pose from the part's natural frame. */
export function stdPoseOf(k: Kernel, name: string, depth = 0): { pose: Pose; spec: StdSpec; mated?: boolean } | undefined {
  if (depth > 100) return undefined
  const f = k.doc?.features.find((x) => x.name === name)
  if (!f) return undefined
  const p = k.parameters
  const rec = recs(k).get(name)
  if (f.type === 'std_part') return rec?.spec ? { pose: rec.pose, spec: rec.spec, mated: !!f.mate } : undefined
  if (f.type !== 'transform' && f.type !== 'instance') return undefined
  const src = f.type === 'transform' ? f.target : f.of
  const inner = stdPoseOf(k, src, depth + 1)
  if (!inner) return undefined
  if (f.mate) return rec ? { pose: compose(rec.pose, inner.pose), spec: inner.spec, mated: true } : undefined
  if (f.type === 'transform' && f.align) return undefined
  const move = placePose(vec(f.rotate, p, `${f.name}.rotate`), vec(f.translate, p, `${f.name}.translate`))
  return { pose: compose(move, inner.pose), spec: inner.spec, mated: inner.mated }
}

/** Where a library screw or bolt sits: the way it goes in, a point on its axis and its thread. */
export function screwFrame(k: Kernel, name: string): { axis: V3; origin: V3; d: number; pitch: number; head_d: number } | undefined {
  const std = stdPoseOf(k, name)
  if (!std || (std.spec.kind !== 'screw' && std.spec.kind !== 'bolt')) return undefined
  const { d, pitch, dk, s } = std.spec.dims
  return { axis: r6v(rotate(std.pose.r, [0, 0, -1])), origin: r6v(applyPose(std.pose, [0, 0, 0])), d, pitch, head_d: dk ?? s }
}

const ROBOT_KINDS = ['servo', 'servo_horn', 'servo_bracket', 'actuator']

function namedConnectors(spec: StdSpec, pose: Pose, carryX = false): (ConnectorFrame & { name: string; note: string })[] {
  // carryX: the x reference turns with the part, so a part mated onto a turned (mated) part keeps the turn.
  return spec.connectors.map((c) => ({ name: c.name, type: 'named', origin: r6v(applyPose(pose, c.origin)), z: r6v(rotate(pose.r, c.z)), ...(carryX ? { x: r6v(rotate(pose.r, refX(c.z))) } : {}), ...(c.radius ? { radius: c.radius } : {}), note: c.note }))
}

/**
 * A connector on a body. shape is the body as it is before the move (for
 * the moving side) or as built (for the fixed side); std gives the std part
 * the body is, for named connectors.
 */
function connector(k: Kernel, body: Body, c: MateConnector, std: { pose: Pose; spec: StdSpec; mated?: boolean } | undefined, what: string, feature: string): ConnectorFrame {
  const p = k.parameters
  const given = [c.name !== undefined, c.face !== undefined, c.point !== undefined || c.axis !== undefined].filter(Boolean).length
  if (given !== 1) throw new Error(`${what}: give one of name (a std_part connector), face (a selector) or point + axis`)
  let fr: ConnectorFrame
  if (c.name !== undefined) {
    if (!std) throw new Error(`${what}: "${feature}" is not a std_part (or a plain transform / instance / mate of one), so it has no named connectors; pick a face with face: { ... } or give point + axis`)
    const hit = namedConnectors(std.spec, std.pose, !!std.mated || ROBOT_KINDS.includes(std.spec.kind)).find((x) => x.name === c.name)
    if (!hit) throw new Error(`${what}: ${std.spec.designation} has no connector "${c.name}"; it has ${std.spec.connectors.map((x) => x.name).join(', ')}`)
    fr = hit
  } else if (c.face !== undefined) {
    if (isMesh(body)) throw new Error(`${what}: "${feature}" is a triangle mesh and has no faces to pick; give point and axis instead`)
    fr = faceConnector(body, c.face, p, what, feature)
  } else {
    if (!c.point || !c.axis) throw new Error(`${what}: an explicit connector needs both point and axis`)
    const z = vec(c.axis, p, `${what}.axis`)
    if (len3(z) < 1e-9) throw new Error(`${what}: axis must not be [0, 0, 0]`)
    fr = { type: 'point', origin: vec(c.point, p, `${what}.point`), z: norm3(z) }
    // On a mated body: from its own coordinates to where it is built.
    // A body changed in place after its mate (holes, fillets, a union onto it) has the pose of what it changed.
    let src = feature
    for (let g = 0; g < 200 && c.local && !links(k).poses.has(src); g++) {
      const f = k.doc?.features.find((x) => x.name === src)
      const next = f && f.type !== 'transform' && f.type !== 'instance' ? (f.type === 'boolean' ? f.target : 'target' in f && typeof f.target === 'string' ? f.target : undefined) : undefined
      if (!next) break
      src = next
    }
    const mp = c.local ? links(k).poses.get(src) : undefined
    if (mp) fr = { ...fr, origin: applyPose(mp, fr.origin), z: norm3(rotate(mp.r, fr.z)) }
  }
  if (fr.type === 'cylinder' && c.at && c.at !== 'middle') fr = { ...fr, origin: c.at === 'start' ? fr.start! : fr.end! }
  else if (c.at && c.at !== 'middle' && fr.type !== 'cylinder') throw new Error(`${what}: at "${c.at}" is for cylindrical faces (a shaft or bore); this connector is ${fr.type === 'plane' ? 'a flat face' : fr.type}`)
  if (c.reverse) fr = { ...fr, z: mul3(fr.z, -1) }
  if (c.turn_z) {
    const back = rotation([0, 0, 1], -c.turn_z)
    fr = { ...fr, x: rotate(rotation([0, 0, 1], c.turn_z), frameX({ origin: fr.origin, z: rotate(back, fr.z), ...(fr.x ? { x: rotate(back, fr.x) } : {}) })) }
  }
  return fr
}

/** The natural shape of a std part (axis Z, see stdparts.ts). */
export function stdShape(spec: StdSpec, chamfer: number): Shape3D {
  const d = spec.dims
  const cyl = (r: number, h: number, z = 0) => R.makeCylinder(r, h, [0, 0, z], [0, 0, 1])
  const tube = (ro: number, ri: number, h: number, z = 0) => cyl(ro, h, z).cut(cyl(ri, h + 2, z - 1))
  const hex = (s: number, h: number, z = 0) => (R.drawPolysides(s / Math.sqrt(3), 6).sketchOnPlane('XY', z) as R.Sketch).extrude(h) as Shape3D
  switch (spec.kind) {
    case 'servo':
    case 'servo_horn':
    case 'servo_bracket':
      return robotShape(spec)
    case 'battery':
    case 'battery_holder':
      return batteryShape(spec)
    case 'actuator':
      return actuatorShape(spec)
    case 'sbc':
    case 'camera_module':
    case 'imu':
      return moduleShape(spec)
    case 'bearing': {
      // Inner and outer ring with the shield between them recessed on both sides.
      const t = (d.D - d.d) / 2
      const ri = d.d / 2 + 0.3 * t
      const ro = d.D / 2 - 0.3 * t
      const rec = Math.min(0.3, d.B * 0.06)
      let s = tube(d.D / 2, d.d / 2, d.B)
      s = s.cut(tube(ro, ri, rec + 1, -1)).cut(tube(ro, ri, rec + 1, d.B - rec))
      return s
    }
    case 'tube': {
      if (spec.dims.d === undefined) throw new Error('tube without an inside size')
      if (spec.beam?.section.shape === 'rect_tube') {
        const ro = Math.min(1, d.t)
        const out = R.drawRoundedRectangle(d.D, d.D, ro).cut(R.drawRoundedRectangle(d.d, d.d, Math.max(0.2, ro - d.t / 2)))
        return (out.sketchOnPlane('XY') as R.Sketch).extrude(d.length) as Shape3D
      }
      return tube(d.D / 2, d.d / 2, d.length)
    }
    case 'gas_spring': {
      // Tube (body) from just above the stud, rod out of the top, M-thread studs at both ends.
      const body = Math.min(d.body, d.length - 2)
      let s = cyl(d.tube / 2, body, 0).fuse(cyl(d.rod / 2, d.length - body + 0.5, body - 0.5))
      s = s.fuse(cyl(d.thread / 2, d.stud + 0.5, -d.stud)).fuse(cyl(d.thread / 2, d.stud + 0.5, d.length - 0.5))
      return s
    }
    case 'linear_bearing': {
      const lb = LINEAR_BEARINGS[spec.size.toUpperCase()]
      let s = tube(d.D / 2, d.d / 2, d.L)
      // Retaining ring grooves (DIN 471 style) near both ends.
      for (const zc of [d.L / 2 - lb.B / 2, d.L / 2 + lb.B / 2 - lb.W]) s = s.cut(tube(d.D / 2 + 1, lb.D1 / 2, lb.W, zc))
      return s
    }
    case 'extrusion': {
      const e = EXTRUSIONS[spec.size]
      const cells = Math.round(e.h / e.w)
      let dr: R.Drawing = R.drawRoundedRectangle(e.w, e.h, 0.5)
      const rect = (w: number, h: number, x: number, y: number) => R.drawRoundedRectangle(w, h).translate(x, y)
      for (let i = 0; i < cells; i++) {
        const cy = -e.h / 2 + e.w / 2 + i * e.w
        const slots: [number, number, number][] = [
          [1, 0, cy],
          [-1, 0, cy],
        ]
        if (i === cells - 1) slots.push([0, 1, e.h / 2])
        if (i === 0) slots.push([0, -1, -e.h / 2])
        for (const [sx, sy, at] of slots) {
          if (sx) {
            const edge = (sx * e.w) / 2
            dr = dr.cut(rect(e.wall + 1, e.slot, edge - (sx * (e.wall - 1)) / 2, at))
            dr = dr.cut(rect(e.depth - e.wall, e.inner, edge - sx * (e.wall + (e.depth - e.wall) / 2), at))
          } else {
            dr = dr.cut(rect(e.slot, e.wall + 1, 0, at - (sy * (e.wall - 1)) / 2))
            dr = dr.cut(rect(e.inner, e.depth - e.wall, 0, at - sy * (e.wall + (e.depth - e.wall) / 2)))
          }
        }
        dr = dr.cut(R.drawCircle(e.bore / 2).translate(0, cy))
      }
      return (dr.sketchOnPlane('XY') as R.Sketch).extrude(d.length) as Shape3D
    }
    case 'rod': {
      const s = cyl(d.d / 2, d.length)
      if (chamfer > 0) {
        if (chamfer >= d.d / 2 || 2 * chamfer >= d.length) throw new Error(`chamfer ${chamfer} is too large for a Ø${d.d} × ${d.length} rod`)
        return s.chamfer(chamfer, (e) => e.ofCurveType('CIRCLE'))
      }
      return s
    }
    case 'nut':
      return hex(d.s, d.m).cut(cyl(d.d / 2, d.m + 2, -1))
    case 'standoff': {
      // Hex body with tapped (tap drill) bores at both ends; male-female: a stud below.
      const tap = d.d * 0.8
      let s = hex(d.s, d.length).cut(cyl(tap / 2, d.length + 2, -1))
      if (d.stud) s = s.fuse(cyl(d.d / 2, d.stud + 0.01, -d.stud))
      return s
    }
    case 'washer':
      return tube(d.d2 / 2, d.d1 / 2, d.h)
    case 'screw': {
      const head = cyl(d.dk / 2, d.k).cut(hex(d.socket, d.k, d.k - Math.min(d.k * 0.6, d.socket * 0.8)).translate(0, 0, 0.5))
      return head.fuse(cyl(d.d / 2, d.length + 0.5, -d.length))
    }
    case 'bolt':
      return hex(d.s, d.k).fuse(cyl(d.d / 2, d.length + 0.5, -d.length))
  }
}

/** Builds a std_part feature: its shape in its natural frame, turned to axis, then placed or mated. */
export function makeStdPart(k: Kernel, f: F<'std_part'>, warnings: string[]): Shape3D {
  const p = k.parameters
  const length = f.length !== undefined ? num(f.length, p, `${f.name}.length`) : undefined
  const spec = stdSpec(f.kind, f.size, length)
  if (f.length !== undefined && !['extrusion', 'rod', 'tube', 'gas_spring', 'screw', 'bolt', 'standoff', 'servo_bracket'].includes(f.kind)) warnings.push(`length is not used by a ${f.kind} (its size fixes it)`)
  const chamfer = num(f.chamfer, p, `${f.name}.chamfer`, 0)
  if (chamfer && f.kind !== 'rod') warnings.push('chamfer is only used by rods')
  const pre = axisPose(f.axis)
  const base = poseShape(stdShape(spec, chamfer), pre)
  if (f.mate) {
    const { shape, pose } = mated(k, f, base, { pose: pre, spec }, warnings)
    recs(k).set(f.name, { pose: compose(pose, pre), spec, mate: recs(k).get(f.name)?.mate })
    return shape as Shape3D
  }
  recs(k).delete(f.name)
  const move = placePose(vec(f.rotate, p, `${f.name}.rotate`), vec(f.translate, p, `${f.name}.translate`))
  recs(k).set(f.name, { pose: compose(move, pre), spec })
  return poseShape(base, move)
}

/** A mated transform or instance: the source as it is, moved so its connector meets the other body's. */
export function makeMatedBody(k: Kernel, f: F<'transform'> | F<'instance'>, warnings?: string[]): Body {
  const src = f.type === 'transform' ? f.target : f.of
  const base = k.body(src)
  const std = stdPoseOf(k, src)
  const { shape, pose } = mated(k, f, base, std, warnings)
  recs(k).set(f.name, { pose, mate: recs(k).get(f.name)?.mate })
  return shape
}

function mated(k: Kernel, f: Mated, base: Body, std: { pose: Pose; spec: StdSpec } | undefined, warnings?: string[]): { shape: Body; pose: Pose } {
  const m = f.mate!
  const p = k.parameters
  mateRecs(k).delete(f.name)
  const ls = links(k)
  ls.recs.delete(f.name)
  ls.poses.delete(f.name)
  try {
    if (f.translate || f.rotate || (f.type === 'transform' && f.align)) throw new Error('use mate or translate / rotate / align, not both: mate places the body by itself (move it with mate.offset, mate.angle and mate.offset_uv)')
    if (m.to === f.name) throw new Error('a body cannot be mated to itself')
    if (!k.has(m.to)) throw new Error(`mate.to "${m.to}" is not built (it is missing, failed or comes later)`)
    const dof = JOINT_DOF[m.kind]
    if (m.limits && !dof.dof) throw new Error(`limits are for joint mates (revolute, slider, cylindrical); a ${m.kind} mate does not move`)
    if (m.offset_limits && m.kind !== 'cylindrical') throw new Error('offset_limits is for cylindrical mates; a slider gives its offset range in limits')
    for (const [key, l] of [['limits', m.limits], ['offset_limits', m.offset_limits]] as const) if (l && !(l[0] <= l[1])) throw new Error(`mate.${key} [${l[0]}, ${l[1]}]: min must not be above max`)
    const toBody = k.body(m.to)
    let fixed: ConnectorFrame
    try {
      fixed = connector(k, toBody, m.to_connector, stdPoseOf(k, m.to), `${f.name}.mate.to_connector`, m.to)
    } finally {
      toBody.delete()
    }
    // Angle 0 (the frame's x) turns with the link it is mated to: taken in the parent's own coordinates,
    // not from world X, so a chain of joints keeps its zero when an earlier joint turns (and never flips
    // where world X runs along the axis).
    const parentPose = ls.poses.get(m.to)
    if (parentPose && !fixed.x) {
      const local = rotate(invert(parentPose).r, fixed.z)
      fixed = { ...fixed, x: rotate(parentPose.r, refX(norm3(local))) }
    }
    const src = f.type === 'transform' ? f.target : f.type === 'instance' ? f.of : f.name
    const moving = connector(k, base, m.connector, std, `${f.name}.mate.connector`, src)
    const uv = m.offset_uv ? ([num(m.offset_uv[0], p, `${f.name}.mate.offset_uv[0]`), num(m.offset_uv[1], p, `${f.name}.mate.offset_uv[1]`)] as [number, number]) : ([0, 0] as [number, number])
    if (m.offset_uv && m.kind !== 'planar') throw new Error('offset_uv is for planar mates; use offset (along the axis) for fastened and concentric')
    if (m.solve && m.kind !== 'revolute' && m.kind !== 'slider') throw new Error(`mate.solve is for revolute (its angle) and slider (its offset) mates; a ${m.kind} mate has no single value to solve`)
    const solved = m.solve ? ls.values.get(f.name) : undefined
    const offset = m.solve && m.kind === 'slider' && solved !== undefined ? solved : num(m.offset, p, `${f.name}.mate.offset`, 0)
    const angle = m.solve && m.kind === 'revolute' && solved !== undefined ? solved : num(m.angle, p, `${f.name}.mate.angle`, 0)
    const pose = matePose(fixed, moving, { kind: m.kind, offset, angle, flip: !!m.flip, uv })
    // Closed loops: frames in local coordinates, so the solver can move the bodies.
    const rec: LinkRec = { body: f.name, to: m.to, mate: m, fixed: toLocal(k, m.to, fixed), moving: toLocal(k, '', moving) }
    if (m.close) {
      const c = m.close
      if (c.to === f.name) throw new Error('mate.close.to: a body cannot close a loop on itself; name the other link (or the ground) the pin sits on')
      if (!k.has(c.to)) throw new Error(`mate.close.to "${c.to}" is not built (it is missing, failed or comes later); a loop closes on a body built before this one`)
      const other = k.body(c.to)
      let b: ConnectorFrame
      try {
        b = connector(k, other, c.to_connector, stdPoseOf(k, c.to), `${f.name}.mate.close.to_connector`, c.to)
      } finally {
        other.delete()
      }
      const a = connector(k, base, c.connector, std, `${f.name}.mate.close.connector`, src)
      rec.close = { to: c.to, kind: c.kind ?? 'revolute', a: toLocal(k, '', a), b: toLocal(k, c.to, b) }
    }
    ls.recs.set(f.name, rec)
    ls.poses.set(f.name, pose)
    const loopError = ls.errors.get(f.name)
    if (loopError) throw new Error(loopError)
    for (const w of ls.warnings.get(f.name) ?? []) warnings?.push(w)
    const report = mateReport(fixed, { origin: applyPose(pose, moving.origin), z: rotate(pose.r, moving.z) })
    const prev = recs(k).get(f.name)
    recs(k).set(f.name, { ...(prev ?? { pose }), mate: { to: m.to, kind: m.kind, ...report } })
    mateRecs(k).set(f.name, { body: f.name, to: m.to, kind: m.kind, origin: fixed.origin, axis: norm3(fixed.z), angle, offset })
    for (const v of limitProblems(m, angle, offset)) warnings?.push(v)
    return { shape: poseBody(base, pose), pose }
  } catch (e) {
    base.delete()
    throw e
  }
}

/** list_connectors: the frame of each face a selector picks, the named connectors of a std part, and the mate of a mated body. */
export function listConnectors(k: Kernel, name: string, sel: Selector | undefined, limit: number): Record<string, unknown> {
  const body = k.body(name)
  try {
    const std = stdPoseOf(k, name)
    const rec = recs(k).get(name)
    const out: Record<string, unknown> = {}
    if (std) out.std_part = { designation: std.spec.designation, connectors: namedConnectors(std.spec, std.pose) }
    if (rec?.mate && k.doc?.features.some((f) => f.name === name && 'mate' in f && f.mate)) out.mate = rec.mate
    // How the body was moved from its source's coordinates (a point p of the source is at r·p + t).
    if (rec) out.pose = { r: rec.pose.r.map(r6), t: r6v(rec.pose.t) }
    if (isMesh(body)) {
      out.faces = []
      out.note = 'a triangle mesh has no faces: mate it with point + axis connectors'
      return out
    }
    const { all, picked } = selectIndexed(body, sel, true, k.parameters, 'selector')
    const faces = picked.slice(0, limit).map((i) => {
      const f = all[i] as Face
      const base = { index: i, type: friendlyType(f.geomType) }
      try {
        if (f.geomType === 'PLANE') {
          const n = directionOf(f, true)
          if (n) return { ...base, origin: r6v(centerOf(f)), z: r6v(n), area: r6(R.measureArea(f)) }
        }
        if (f.geomType === 'CYLINDRE') {
          const c = cylinderOf(f)
          const end: V3 = r6v([c.start[0] + c.dir[0] * c.length, c.start[1] + c.dir[1] * c.length, c.start[2] + c.dir[2] * c.length])
          const mid: V3 = r6v([(c.start[0] + end[0]) / 2, (c.start[1] + end[1]) / 2, (c.start[2] + end[2]) / 2])
          return { ...base, origin: mid, z: c.dir, radius: c.radius, diameter: r6(2 * c.radius), start: c.start, end, length: c.length, hole: c.hole }
        }
      } catch {
        // A face without a readable frame is listed by type only.
      }
      return { ...base, center: r6v(centerOf(f)) }
    })
    out.count = picked.length
    out.faces = faces
    if (picked.length > limit) out.truncated = true
    return out
  } finally {
    body.delete()
  }
}

