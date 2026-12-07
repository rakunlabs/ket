// Robot export: the design's mates as a kinematic tree of rigid links and
// joints for simulators, written as URDF (ROS 2, Gazebo, Isaac Lab) and MJCF
// (MuJoCo). Pure data in and out: the command gathers meshes, masses and
// the mates from the kernel; here they become links, joints and files.
//
// Conventions: the exported zero pose is the pose the design is built at
// (every joint q = 0 there); link frames are parallel to the world, the
// root at the world origin, a joint's child frame on the joint axis.
// Lengths in metres, masses in kg, angles in radians.

import { type Doc, type Feature, effectiveParameters, inputsOf } from './doc'
import { evaluate, namesIn, resolveParameters } from './expr'
import { JOINT_DOF, refX } from './mates'
import type { MateRow } from './motion'
import type { TriMesh } from './model-files'
import { actuatorData, actuatorKey, noloadRadS, reflectedInertia } from './actuators'
import { staged } from './arm'
import { servoData, servoTorque } from './servos'
import { type V3, add3, cross3, dot3, mul3, norm3, sub3 } from './vec3'

export type M3 = [number, number, number, number, number, number, number, number, number]

/** One body weighed from its triangles (world mm, g, kg·mm²). */
export interface BodyMass {
  name: string
  mesh: TriMesh
  /** g */
  mass: number
  com: V3
  /** Inertia tensor about the center of mass, world axes, kg·mm² (row-major). */
  inertia: M3
  density: number
  density_from: string
}

export interface RobotJoint {
  name: string
  type: 'revolute' | 'continuous' | 'prismatic'
  parent: string
  child: string
  /** Unit axis (world = link axes at the zero pose). */
  axis: V3
  /** World point of the child frame, mm. */
  origin: V3
  /** Relative to the zero pose: rad (revolute) or m (prismatic). */
  limits?: [number, number]
  /** N·m or N. */
  effort: number
  /** rad/s or m/s. */
  velocity: number
  damping: number
  friction: number
  armature: number
  /** Where effort / velocity came from. */
  drive: string
  /** Moved by the controller (false: a passive joint of a closed loop, or a mimic). */
  actuated: boolean
  mimic?: { joint: string; multiplier: number }
  ket: { mate_body: string; kind: string; value_at_zero: number; units: 'deg' | 'mm'; expr?: string; param?: string; param_at_zero?: number; param_per_unit?: number; solved?: boolean }
  notes?: string[]
}

export interface RobotLink {
  name: string
  bodies: string[]
  /** World point of the link frame, mm. */
  origin: V3
  parent?: string
  joint?: string
  /** kg, m (link frame), kg·m² about the CoM. */
  mass: number
  com: V3
  inertia: M3
  mesh?: TriMesh
  /** Collision box in the link frame (m): center and size. */
  box?: { center: V3; size: V3 }
}

export interface RobotSite {
  name: string
  link: string
  /** m, link frame. */
  pos: V3
  z?: V3
  size?: number
  kind: 'tool' | 'imu' | 'foot'
}

export interface Closure {
  body1: string
  body2: string
  /** Anchor in body1's frame, m. */
  anchor: V3
  from: string
  kind: 'revolute' | 'slider'
}

export interface RobotModel {
  name: string
  floating: boolean
  links: RobotLink[]
  joints: RobotJoint[]
  sites: RobotSite[]
  closures: Closure[]
  warnings: string[]
  /** Lowest point of the model, m (the floor in MJCF). */
  zmin: number
}

export interface RobotOptions {
  name: string
  floating: boolean
  continuous: string[]
  damping: number
  friction: number
  armature: number
  default_effort: number
  default_force: number
  tool?: { body: string; z?: V3; point?: V3 } | false
  legged: boolean
  /** Joints driven from elsewhere (by belt from an actuator on an earlier link): joint body → actuator (feature or catalogue size) and stage ratio. */
  drives?: Record<string, { actuator: string; reduction?: number; efficiency?: number }>
}

type F<T extends Feature['type']> = Extract<Feature, { type: T }>

export const ROOT = 'base_link'
export const safe = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_')
const DEG = Math.PI / 180
const round2 = (v: number) => Math.round(v * 100) / 100

/** The std_part a body is, through plain transforms and instances. */
export function stdOf(doc: Doc, name: string, depth = 0): F<'std_part'> | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  if (f.type === 'std_part') return f
  if (f.type === 'transform') return stdOf(doc, f.target, depth + 1)
  if (f.type === 'instance') return stdOf(doc, f.of, depth + 1)
  return undefined
}

/** Mass, center and inertia of a closed triangle mesh (mm) at a density (g/cm³), by signed tetrahedra. */
export function meshMass(mesh: TriMesh, density: number): { volume: number; mass: number; com: V3; inertia: M3 } {
  const p = mesh.positions
  const t = mesh.triangles
  // About a point inside the box, so the sums do not lose digits far from the origin.
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], p[i + k])
    hi[k] = Math.max(hi[k], p[i + k])
  }
  const ref: V3 = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3
  let V = 0
  const S: V3 = [0, 0, 0]
  const C = new Array(9).fill(0)
  const v = (i: number): V3 => [p[i * 3] - ref[0], p[i * 3 + 1] - ref[1], p[i * 3 + 2] - ref[2]]
  for (let i = 0; i < t.length; i += 3) {
    const a = v(t[i])
    const b = v(t[i + 1])
    const c = v(t[i + 2])
    const vol = dot3(a, cross3(b, c)) / 6
    V += vol
    const s = add3(add3(a, b), c)
    for (let k = 0; k < 3; k++) S[k] += (vol * s[k]) / 4
    for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) C[r * 3 + q] += (vol / 20) * (a[r] * a[q] + b[r] * b[q] + c[r] * c[q] + s[r] * s[q])
  }
  const sign = V < 0 ? -1 : 1
  V *= sign
  if (!(V > 1e-9)) return { volume: 0, mass: 0, com: ref, inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }
  const c0 = mul3(S, sign / V)
  const rho = density * 1e-3 // g/mm³
  const mass = V * rho
  // Second moments about the center (g·mm²), then the tensor (kg·mm²).
  const Cc = C.map((x, i) => (x * sign - V * c0[Math.floor(i / 3)] * c0[i % 3]) * rho)
  const tr = Cc[0] + Cc[4] + Cc[8]
  const I = Cc.map((x, i) => ((i % 4 === 0 ? tr : 0) - x) * 1e-3) as M3
  return { volume: V, mass, com: add3(c0, ref), inertia: I }
}

/** The link each feature rides on: a joint mate starts a link, other mates and derived features join the link of what they are on. */
export function linkResolver(doc: Doc, rows: MateRow[]) {
  const feats = new Map(doc.features.map((f) => [f.name, f]))
  const jointBodies = new Set(rows.filter((r) => r.dof > 0).map((r) => r.body))
  const memo = new Map<string, string>()
  const linkOf = (name: string, depth = 0): string => {
    const known = memo.get(name)
    if (known) return known
    const f = feats.get(name)
    let out = ROOT
    if (f && depth < 200) {
      const m = 'mate' in f ? f.mate : undefined
      if (m && jointBodies.has(f.name) && JOINT_DOF[m.kind].dof > 0) out = f.name
      else if (m) out = linkOf(m.to, depth + 1)
      else if (f.type === 'fasteners') out = linkOf(f.holes, depth + 1)
      else if (f.type !== 'instance') {
        const ins = inputsOf(f)
        if (ins.length) out = linkOf(ins[0], depth + 1)
      }
    }
    memo.set(name, out)
    return out
  }
  return linkOf
}

/** How a joint value follows a Ket parameter: the parameter named in the mate expression, and its rate if linear. */
function paramLink(doc: Doc, e: unknown): { param?: string; at?: number; rate?: number } {
  if (typeof e !== 'string') return {}
  const ps = effectiveParameters(doc)
  const names = namesIn(e).filter((n) => ps.some((p) => p.name === n))
  if (names.length !== 1) return {}
  const param = names[0]
  try {
    const base = resolveParameters(ps)
    const at = base.get(param)!
    const val = (x: number) => {
      const m = resolveParameters(ps.map((p) => (p.name === param ? { ...p, expr: x } : p)))
      return evaluate(e, (n) => m.get(n))
    }
    const f0 = val(at)
    const rate = val(at + 1) - f0
    const linear = Math.abs(val(at + 37) - f0 - 37 * rate) < 1e-6 && Math.abs(val(at - 53) - f0 + 53 * rate) < 1e-6
    return linear && Math.abs(rate) > 1e-12 ? { param, at, rate } : { param, at }
  } catch {
    return { param }
  }
}

/** Effort and speed of the servo or actuator that drives a joint (the body it is mated on, or itself). */
function driveOf(doc: Doc, row: MateRow, drives?: RobotOptions['drives']): { effort: number; velocity: number; armature?: number; drive: string } | undefined {
  const dr = drives?.[row.body]
  if (dr) {
    const size = stdOf(doc, dr.actuator)?.kind === 'actuator' ? stdOf(doc, dr.actuator)!.size : dr.actuator
    if (!actuatorKey(size)) throw new Error(`drives.${row.body}: "${dr.actuator}" is not an actuator std_part in the design nor a catalogue actuator (find_std_parts kind "actuator")`)
    const k = dr.reduction ?? 1
    const a = staged(actuatorData(size), k, dr.efficiency ?? 0.9)
    const arm = reflectedInertia(a)
    return { effort: a.peak_nm, velocity: noloadRadS(a), ...(arm !== undefined ? { armature: arm } : {}), drive: `actuator ${actuatorKey(size)} (${dr.actuator}) through ${k}:1: peak ${round2(a.peak_nm)} N·m (rated ${round2(a.rated_nm)}), ${round2(a.noload_rpm)} rpm no-load at ${a.volts} V` }
  }
  for (const n of [row.to, row.body]) {
    const sp = stdOf(doc, n)
    if (!sp) continue
    if (sp.kind === 'servo') {
      try {
        const t = servoTorque(sp.size)
        const s = servoData(sp.size).speed
        const sp60 = s.reduce((b, x) => (Math.abs(x.v - t.volts) < Math.abs(b.v - t.volts) ? x : b), s[0])
        return { effort: t.stall_nm, velocity: Math.PI / 3 / sp60.s60, drive: `servo ${sp.size} (${n}): stall ${t.stall_nm} N·m, ${sp60.s60} s/60° at ${t.volts} V` }
      } catch {
        continue
      }
    }
    if (sp.kind === 'actuator' && actuatorKey(sp.size)) {
      const a = actuatorData(sp.size)
      const arm = reflectedInertia(a)
      return { effort: a.peak_nm, velocity: noloadRadS(a), ...(arm !== undefined ? { armature: arm } : {}), drive: `actuator ${actuatorKey(sp.size)} (${n}): peak ${a.peak_nm} N·m (rated ${a.rated_nm}), ${a.noload_rpm} rpm no-load at ${a.volts} V` }
    }
  }
  return undefined
}

/** Combines bodies into a link's inertial (link frame m, kg, kg·m²). */
function combine(bodies: BodyMass[], origin: V3): { mass: number; com: V3; inertia: M3 } {
  const m = bodies.reduce((s, b) => s + b.mass, 0)
  if (!(m > 0)) return { mass: 0, com: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }
  const c = mul3(bodies.reduce((s, b) => add3(s, mul3(b.com, b.mass)), [0, 0, 0] as V3), 1 / m)
  const I = new Array(9).fill(0)
  for (const b of bodies) {
    const d = sub3(b.com, c)
    const d2 = dot3(d, d)
    // kg·mm² + g × mm² × 1e-3
    for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) I[r * 3 + q] += b.inertia[r * 3 + q] + b.mass * 1e-3 * ((r === q ? d2 : 0) - d[r] * d[q])
  }
  return { mass: m / 1000, com: mul3(sub3(c, origin), 1e-3), inertia: I.map((x) => x * 1e-6) as M3 }
}

/** Positive definite and the triangle inequality: what a simulator accepts. */
export function inertiaOk(I: M3): boolean {
  const [a, b, c, , e, f, , , i] = I
  const d1 = a
  const d2 = a * e - b * b
  const d3 = a * (e * i - f * f) - b * (b * i - f * c) + c * (b * f - e * c)
  const tol = 1e-18
  return d1 > tol && d2 > tol * tol && d3 > 0 && a + e >= i * (1 - 1e-6) && a + i >= e * (1 - 1e-6) && e + i >= a * (1 - 1e-6)
}

/** The kinematic tree of the design at its built pose. */
export function robotTree(doc: Doc, rows: MateRow[], masses: BodyMass[], opts: RobotOptions, warnings: string[]): RobotModel {
  const linkOf = linkResolver(doc, rows)
  const feats = new Map(doc.features.map((f) => [f.name, f]))
  const jointRows = rows.filter((r) => r.dof > 0)
  // Links: the root and one per joint mate, in feature order.
  const links = new Map<string, { name: string; origin: V3; parent?: string; row?: MateRow; bodies: BodyMass[] }>()
  links.set(ROOT, { name: ROOT, origin: [0, 0, 0], bodies: [] })
  for (const r of jointRows) {
    const origin = add3(r.origin, mul3(norm3(r.axis), r.kind === 'revolute' ? 0 : r.offset))
    links.set(r.body, { name: safe(r.body), origin, parent: linkOf(r.to), row: r, bodies: [] })
  }
  for (const b of masses) links.get(linkOf(b.name))!.bodies.push(b)
  for (const f of doc.features) {
    if (f.type !== 'boolean') continue
    const own = linkOf(f.name)
    const other = f.tools.filter((t) => linkOf(t) !== own)
    if (other.length) warnings.push(`boolean "${f.name}" joins ${other.join(', ')} (on link ${safe(linkOf(other[0]))}) into link ${safe(own)}: the joined part does not move on its own joint in the export`)
  }
  const outLinks: RobotLink[] = []
  for (const [, l] of links) {
    const ci = combine(l.bodies, l.origin)
    if (!l.bodies.length) warnings.push(`link ${l.name} has no visible body (its mated part was used up by a later feature?): it gets a token 1 g mass`)
    let inertia = ci.inertia
    if (!inertiaOk(inertia)) {
      if (l.bodies.length) warnings.push(`link ${l.name}: the inertia is not positive definite (a flat or mesh body?); a small sphere inertia is used`)
      const m = Math.max(ci.mass, 1e-3)
      const r = 0.01
      inertia = [0.4 * m * r * r, 0, 0, 0, 0.4 * m * r * r, 0, 0, 0, 0.4 * m * r * r]
    }
    const mesh = l.bodies.length ? mergeMeshes(l.bodies.map((b) => b.mesh), l.origin) : undefined
    outLinks.push({
      name: l.name,
      bodies: l.bodies.map((b) => b.name),
      origin: l.origin,
      ...(l.parent !== undefined ? { parent: safe(l.parent === ROOT ? ROOT : l.parent) } : {}),
      ...(l.row ? { joint: `${safe(l.row.body)}_joint` } : {}),
      mass: Math.max(ci.mass, 1e-3),
      com: ci.com,
      inertia,
      ...(mesh ? { mesh, box: boxOf(mesh) } : {}),
    })
  }
  // Joints.
  const joints: RobotJoint[] = []
  for (const r of jointRows) {
    const f = feats.get(r.body)
    const m = f && 'mate' in f ? f.mate : undefined
    if (!m) continue
    const rot = r.kind !== 'slider'
    if (r.kind === 'cylindrical') warnings.push(`"${r.body}" is a cylindrical mate: exported as a revolute joint at its current offset (URDF has no 2-DOF joint); make it revolute, or a slider on a revolute, if the slide matters`)
    const lim = rot ? r.limits?.angle : r.limits?.offset
    const v0 = rot ? r.angle : r.offset
    const name = `${safe(r.body)}_joint`
    const continuous = rot && (!lim || opts.continuous.includes(r.body) || opts.continuous.includes(name))
    const pl = paramLink(doc, rot ? m.angle : m.offset)
    const d = driveOf(doc, r, opts.drives)
    const notes: string[] = []
    if (!d && !r.solved) notes.push(`no servo or actuator std_part drives it: effort ${rot ? opts.default_effort + ' N·m' : opts.default_force + ' N'} is a default`)
    if (rot && !lim && !opts.continuous.includes(r.body) && !r.solved) notes.push('no mate limits: exported as continuous (give the mate limits for a revolute joint)')
    const k = rot ? DEG : 1e-3
    joints.push({
      name,
      type: rot ? (continuous ? 'continuous' : 'revolute') : 'prismatic',
      parent: safe(linkOf(r.to) === ROOT ? ROOT : linkOf(r.to)),
      child: safe(r.body),
      axis: norm3(r.axis),
      origin: links.get(r.body)!.origin,
      ...(lim && !continuous ? { limits: [(lim[0] - v0) * k, (lim[1] - v0) * k] as [number, number] } : {}),
      effort: d?.effort ?? (rot ? opts.default_effort : opts.default_force),
      velocity: d?.velocity ?? (rot ? 2 * Math.PI : 0.2),
      damping: opts.damping,
      friction: opts.friction,
      armature: d?.armature ?? opts.armature,
      drive: d?.drive ?? 'default',
      actuated: !r.solved,
      ket: {
        mate_body: r.body,
        kind: r.kind,
        value_at_zero: v0,
        units: rot ? 'deg' : 'mm',
        ...(typeof (rot ? m.angle : m.offset) === 'string' ? { expr: String(rot ? m.angle : m.offset) } : {}),
        ...(pl.param ? { param: pl.param, param_at_zero: pl.at } : {}),
        // param = param_at_zero + q × param_per_unit (q in rad or m)
        ...(pl.rate ? { param_per_unit: 1 / (pl.rate * k) } : {}),
        ...(r.solved ? { solved: true } : {}),
      },
      ...(notes.length ? { notes } : {}),
    })
  }
  // Joints that follow one parameter linearly move together: the later ones mimic the first.
  const byParam = new Map<string, RobotJoint[]>()
  for (const j of joints) if (j.ket.param && j.ket.param_per_unit && j.actuated) byParam.set(j.ket.param, [...(byParam.get(j.ket.param) ?? []), j])
  for (const [, js] of byParam) {
    const lead = js[0]
    for (const j of js.slice(1)) {
      if ((j.type === 'prismatic') !== (lead.type === 'prismatic')) continue
      j.mimic = { joint: lead.name, multiplier: lead.ket.param_per_unit! / j.ket.param_per_unit! }
      j.actuated = false
    }
  }
  for (const j of joints) for (const n of j.notes ?? []) warnings.push(`${j.name}: ${n}`)
  const passive = joints.filter((j) => j.ket.solved)
  if (passive.length) warnings.push(`closed loop: ${passive.map((j) => j.name).join(', ')} are passive (solved) joints; URDF has no loops, so the URDF is the open tree; robot.xml closes the loop with equality connect`)
  let zmin = Infinity
  for (const b of masses) for (let i = 2; i < b.mesh.positions.length; i += 3) zmin = Math.min(zmin, b.mesh.positions[i])
  return { name: opts.name, floating: opts.floating, links: outLinks, joints, sites: [], closures: [], warnings, zmin: Number.isFinite(zmin) ? zmin * 1e-3 : 0 }
}

/** Meshes moved into a link frame (mm, so the files scale by 0.001). */
export function mergeMeshes(meshes: TriMesh[], origin: V3): TriMesh {
  const n = meshes.reduce((s, m) => s + m.positions.length, 0)
  const positions = new Float32Array(n)
  const tris = meshes.reduce((s, m) => s + m.triangles.length, 0)
  const triangles = new Uint32Array(tris)
  let o = 0
  let to = 0
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i++) positions[o + i] = m.positions[i] - origin[i % 3]
    for (let i = 0; i < m.triangles.length; i++) triangles[to + i] = m.triangles[i] + o / 3
    o += m.positions.length
    to += m.triangles.length
  }
  return { positions, triangles }
}

function boxOf(mesh: TriMesh): { center: V3; size: V3 } {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  const p = mesh.positions
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], p[i + k])
    hi[k] = Math.max(hi[k], p[i + k])
  }
  return { center: [0, 1, 2].map((k) => ((lo[k] + hi[k]) / 2) * 1e-3) as V3, size: [0, 1, 2].map((k) => Math.max(hi[k] - lo[k], 0.1) * 1e-3) as V3 }
}

/** The point of a mesh farthest along a direction from a point, mm. */
export function farthestAlong(mesh: TriMesh, from: V3, dir: V3): V3 {
  let best = 0
  const p = mesh.positions
  for (let i = 0; i < p.length; i += 3) best = Math.max(best, dot3([p[i] - from[0], p[i + 1] - from[1], p[i + 2] - from[2]], dir))
  return add3(from, mul3(dir, best))
}

// ── Writers ─────────────────────────────────────────────────────────────

const n = (v: number) => {
  const s = (Math.abs(v) < 1e-12 ? 0 : +v.toPrecision(7)).toString()
  return s === '-0' ? '0' : s
}
const v3 = (v: number[]) => v.map(n).join(' ')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const comment = (s: string) => esc(s).replace(/--/g, '- -')

/** URDF roll, pitch, yaw of a frame whose z is z (x across it). */
export function rpyOfZ(z: V3): V3 {
  const zz = norm3(z)
  const x = refX(zz)
  const y = cross3(zz, x)
  // R columns x, y, z; R = Rz(yaw) Ry(pitch) Rx(roll)
  const R = [x[0], y[0], zz[0], x[1], y[1], zz[1], x[2], y[2], zz[2]]
  const pitch = Math.asin(Math.max(-1, Math.min(1, -R[6])))
  const roll = Math.atan2(R[7], R[8])
  const yaw = Math.atan2(R[3], R[0])
  return [roll, pitch, yaw]
}

export function meshFile(link: string, collision = false) {
  return `meshes/${link}${collision ? '_collision' : ''}.stl`
}

export interface WriteOptions {
  collision: 'mesh' | 'hull' | 'box'
  /** ROS package for package:// mesh paths. */
  ros_package?: string
  world_link: boolean
  actuators: 'position' | 'motor' | 'none'
  kp?: number
  floor: boolean
}

const mm = (v: V3) => mul3(v, 1e-3)

export function writeURDF(r: RobotModel, o: WriteOptions): string {
  const pre = o.ros_package ? `package://${o.ros_package}/` : ''
  const L: string[] = ['<?xml version="1.0"?>', `<!-- Exported by Ket (export_robot). Zero pose = the design as built; metres, kilograms, radians. -->`, `<robot name="${esc(r.name)}">`]
  if (!r.floating && o.world_link) {
    L.push('  <link name="world"/>', '  <joint name="world_joint" type="fixed">', '    <parent link="world"/>', `    <child link="${ROOT}"/>`, '    <origin xyz="0 0 0" rpy="0 0 0"/>', '  </joint>')
  }
  for (const l of r.links) {
    const I = l.inertia
    L.push(`  <link name="${esc(l.name)}">`)
    L.push('    <inertial>', `      <origin xyz="${v3(l.com)}" rpy="0 0 0"/>`, `      <mass value="${n(l.mass)}"/>`, `      <inertia ixx="${n(I[0])}" ixy="${n(I[1])}" ixz="${n(I[2])}" iyy="${n(I[4])}" iyz="${n(I[5])}" izz="${n(I[8])}"/>`, '    </inertial>')
    if (l.mesh) {
      const mesh = (c: boolean) => `<mesh filename="${pre}${meshFile(l.name, c)}" scale="0.001 0.001 0.001"/>`
      L.push('    <visual>', '      <origin xyz="0 0 0" rpy="0 0 0"/>', `      <geometry>${mesh(false)}</geometry>`, '    </visual>')
      if (o.collision === 'box' && l.box) L.push('    <collision>', `      <origin xyz="${v3(l.box.center)}" rpy="0 0 0"/>`, `      <geometry><box size="${v3(l.box.size)}"/></geometry>`, '    </collision>')
      else L.push('    <collision>', '      <origin xyz="0 0 0" rpy="0 0 0"/>', `      <geometry>${mesh(o.collision === 'hull')}</geometry>`, '    </collision>')
    }
    L.push('  </link>')
  }
  const linkOrigin = new Map(r.links.map((l) => [l.name, l.origin]))
  for (const j of r.joints) {
    const po = linkOrigin.get(j.parent) ?? [0, 0, 0]
    L.push(`  <joint name="${esc(j.name)}" type="${j.type}">`, `    <parent link="${esc(j.parent)}"/>`, `    <child link="${esc(j.child)}"/>`, `    <origin xyz="${v3(mm(sub3(j.origin, po)))}" rpy="0 0 0"/>`, `    <axis xyz="${v3(j.axis)}"/>`)
    if (j.type === 'continuous') L.push(`    <limit effort="${n(j.effort)}" velocity="${n(j.velocity)}"/>`)
    else L.push(`    <limit lower="${n(j.limits?.[0] ?? (j.type === 'prismatic' ? -0.1 : -Math.PI))}" upper="${n(j.limits?.[1] ?? (j.type === 'prismatic' ? 0.1 : Math.PI))}" effort="${n(j.effort)}" velocity="${n(j.velocity)}"/>`)
    L.push(`    <dynamics damping="${n(j.damping)}" friction="${n(j.friction)}"/>`)
    if (j.mimic) L.push(`    <mimic joint="${esc(j.mimic.joint)}" multiplier="${n(j.mimic.multiplier)}" offset="0"/>`)
    L.push('  </joint>')
  }
  for (const s of r.sites.filter((x) => x.kind === 'tool')) {
    L.push(`  <link name="${esc(s.name)}"/>`, `  <joint name="${esc(s.name)}_joint" type="fixed">`, `    <parent link="${esc(s.link)}"/>`, `    <child link="${esc(s.name)}"/>`, `    <origin xyz="${v3(s.pos)}" rpy="${v3(rpyOfZ(s.z ?? [0, 0, 1]))}"/>`, '  </joint>')
  }
  for (const c of r.closures) L.push(`  <!-- closed loop (not in URDF): ${comment(c.from)} pins ${c.body1} to ${c.body2} at ${v3(c.anchor)} m in ${c.body1}; robot.xml keeps it as equality connect -->`)
  L.push('</robot>', '')
  return L.join('\n')
}

/** Nested MJCF bodies with joints, actuators, sensors and loop closures. */
export function writeMJCF(r: RobotModel, o: WriteOptions): string {
  const L: string[] = ['<!-- Exported by Ket (export_robot). Zero pose = the design as built; metres, kilograms, radians. -->', `<mujoco model="${esc(r.name)}">`]
  L.push('  <compiler angle="radian" meshdir="meshes" autolimits="true" inertiafromgeom="false"/>', '  <option timestep="0.002" integrator="implicitfast"/>')
  L.push('  <default>', '    <joint damping="0.05" armature="0.01"/>', '    <default class="visual"><geom type="mesh" contype="0" conaffinity="0" group="2"/></default>', '    <default class="collision"><geom group="3" condim="3" friction="0.9 0.005 0.0001"/></default>', '  </default>')
  L.push('  <asset>')
  for (const l of r.links) {
    if (!l.mesh) continue
    L.push(`    <mesh name="${esc(l.name)}" file="${l.name}.stl" scale="0.001 0.001 0.001"/>`)
    if (o.collision === 'hull') L.push(`    <mesh name="${esc(l.name)}_collision" file="${l.name}_collision.stl" scale="0.001 0.001 0.001"/>`)
  }
  L.push('  </asset>', '  <worldbody>', '    <light name="sun" pos="0 0 3" dir="0 0 -1" directional="true"/>')
  if (o.floor) L.push(`    <geom name="floor" type="plane" size="0 0 0.05" pos="0 0 ${n(r.zmin)}" rgba="0.8 0.8 0.8 1"/>`)
  const children = new Map<string, RobotLink[]>()
  for (const l of r.links) if (l.parent) children.set(l.parent, [...(children.get(l.parent) ?? []), l])
  const joints = new Map(r.joints.map((j) => [j.child, j]))
  const write = (l: RobotLink, parentOrigin: V3, indent: string) => {
    L.push(`${indent}<body name="${esc(l.name)}" pos="${v3(mm(sub3(l.origin, parentOrigin)))}">`)
    const j = joints.get(l.name)
    if (!l.parent && r.floating) L.push(`${indent}  <freejoint name="root"/>`)
    if (j) {
      const range = j.limits ? ` range="${v3(j.limits)}"` : ''
      L.push(`${indent}  <joint name="${esc(j.name)}" type="${j.type === 'prismatic' ? 'slide' : 'hinge'}" axis="${v3(j.axis)}"${range} damping="${n(j.damping)}" frictionloss="${n(j.friction)}" armature="${n(j.armature)}"${j.effort ? ` actuatorfrcrange="${n(-j.effort)} ${n(j.effort)}"` : ''}/>`)
    }
    const I = l.inertia
    L.push(`${indent}  <inertial pos="${v3(l.com)}" mass="${n(l.mass)}" fullinertia="${n(I[0])} ${n(I[4])} ${n(I[8])} ${n(I[1])} ${n(I[2])} ${n(I[5])}"/>`)
    if (l.mesh) {
      L.push(`${indent}  <geom class="visual" mesh="${esc(l.name)}"/>`)
      if (o.collision === 'box' && l.box) L.push(`${indent}  <geom class="collision" type="box" pos="${v3(l.box.center)}" size="${v3(mul3(l.box.size, 0.5))}"/>`)
      else L.push(`${indent}  <geom class="collision" type="mesh" mesh="${esc(l.name)}${o.collision === 'hull' ? '_collision' : ''}"/>`)
    }
    for (const s of r.sites.filter((x) => x.link === l.name)) L.push(`${indent}  <site name="${esc(s.name)}" pos="${v3(s.pos)}"${s.z ? ` zaxis="${v3(s.z)}"` : ''} size="${n(s.size ?? 0.005)}"/>`)
    for (const c of children.get(l.name) ?? []) write(c, l.origin, indent + '  ')
    L.push(`${indent}</body>`)
  }
  const root = r.links.find((l) => !l.parent)!
  write(root, [0, 0, 0], '    ')
  L.push('  </worldbody>')
  if (r.joints.length) {
    L.push('  <contact>')
    for (const j of r.joints) L.push(`    <exclude body1="${esc(j.parent)}" body2="${esc(j.child)}"/>`)
    L.push('  </contact>')
  }
  const eq = [
    ...r.closures.filter((c) => c.kind === 'revolute').map((c) => `    <connect name="${esc(c.from)}_loop" body1="${esc(c.body1)}" body2="${esc(c.body2)}" anchor="${v3(c.anchor)}"/>`),
    ...r.joints.filter((j) => j.mimic).map((j) => `    <joint name="${esc(j.name)}_mimic" joint1="${esc(j.name)}" joint2="${esc(j.mimic!.joint)}" polycoef="0 ${n(j.mimic!.multiplier)} 0 0 0"/>`),
  ]
  if (eq.length) L.push('  <equality>', ...eq, '  </equality>')
  const act = r.joints.filter((j) => j.actuated)
  if (o.actuators !== 'none' && act.length) {
    L.push('  <actuator>')
    for (const j of act) {
      if (o.actuators === 'motor') L.push(`    <motor name="${esc(j.name)}" joint="${esc(j.name)}" gear="1" ctrlrange="${n(-j.effort)} ${n(j.effort)}"/>`)
      else {
        // Full effort at about 0.1 rad (or 5 mm) of error.
        const kp = o.kp ?? j.effort / (j.type === 'prismatic' ? 0.005 : 0.1)
        const ctrl = j.limits ? ` ctrlrange="${v3(j.limits)}"` : ''
        L.push(`    <position name="${esc(j.name)}" joint="${esc(j.name)}" kp="${n(kp)}" forcerange="${n(-j.effort)} ${n(j.effort)}"${ctrl}/>`)
      }
    }
    L.push('  </actuator>')
  }
  const S: string[] = []
  for (const j of r.joints) S.push(`    <jointpos name="${esc(j.name)}_pos" joint="${esc(j.name)}"/>`, `    <jointvel name="${esc(j.name)}_vel" joint="${esc(j.name)}"/>`)
  for (const s of r.sites) {
    if (s.kind === 'imu') S.push(`    <framequat name="${esc(s.name)}_quat" objtype="site" objname="${esc(s.name)}"/>`, `    <gyro name="${esc(s.name)}_gyro" site="${esc(s.name)}"/>`, `    <accelerometer name="${esc(s.name)}_acc" site="${esc(s.name)}"/>`)
    if (s.kind === 'foot') S.push(`    <touch name="${esc(s.name)}_touch" site="${esc(s.name)}"/>`)
    if (s.kind === 'tool') S.push(`    <framepos name="${esc(s.name)}_pos" objtype="site" objname="${esc(s.name)}"/>`, `    <framequat name="${esc(s.name)}_quat" objtype="site" objname="${esc(s.name)}"/>`)
  }
  if (S.length) L.push('  <sensor>', ...S, '  </sensor>')
  L.push('</mujoco>', '')
  return L.join('\n')
}

/** ket_joint_map.json: how to drive the Ket model (its parameters, servos) from simulator joint values. */
export function jointMap(r: RobotModel): Record<string, unknown> {
  return {
    note: 'q is the simulator joint value (rad for revolute, m for prismatic), 0 at the pose the design was exported at. Ket mate value = value_at_zero + q × (180/π for deg, 1000 for mm). When param_per_unit is given: Ket parameter = param_at_zero + q × param_per_unit.',
    floating: r.floating,
    joints: Object.fromEntries(r.joints.map((j) => [j.name, { type: j.type, parent: j.parent, child: j.child, ...j.ket, ...(j.limits ? { limits: j.limits } : {}), effort: j.effort, velocity: j.velocity, drive: j.drive, actuated: j.actuated, ...(j.mimic ? { mimic: j.mimic } : {}) }])),
  }
}

export function readme(r: RobotModel, o: WriteOptions): string {
  return [
    `${r.name}: robot exported from Ket (export_robot)`,
    '',
    'Files',
    '  robot.urdf          URDF (ROS 2, Gazebo, Isaac Lab URDF importer, PyBullet)',
    '  robot.xml           MJCF (MuJoCo, MuJoCo Playground / MJX)',
    '  meshes/*.stl        one mesh per link in the link frame, millimetres (scaled 0.001 in both files)',
    '  ket_joint_map.json  simulator joint → Ket mate / parameter (to drive the Ket model or the real servos from a policy)',
    '',
    `Zero pose: the design as it was built (every joint 0). Base: ${r.floating ? 'floating (MJCF freejoint)' : 'fixed to the world'}.`,
    `Collision: ${o.collision === 'mesh' ? 'the visual mesh (MuJoCo uses its convex hull per link: concave links collide as their hull)' : o.collision === 'hull' ? 'convex hull per link' : 'a box per link'}.`,
    '',
    'MuJoCo',
    '  pip install mujoco',
    '  python -m mujoco.viewer --mjcf=robot.xml',
    '',
    'ROS 2',
    `  Put the folder in a package${o.ros_package ? ` named ${o.ros_package}` : ' and export again with ros_package: "<name>" for package:// mesh paths'}, then`,
    '  ros2 run robot_state_publisher robot_state_publisher --ros-args -p robot_description:="$(cat robot.urdf)"',
    '  (and joint_state_publisher_gui, rviz2). The tool frame is tool0 (ROS-Industrial) when there is one.',
    '',
    'Isaac Lab / Isaac Sim',
    '  ./isaaclab.sh -p scripts/tools/convert_urdf.py robot.urdf robot.usd' + (r.floating ? '' : ' --fix-base'),
    '  (or the URDF importer in Isaac Sim: Fix Base Link ' + (r.floating ? 'off' : 'on') + ').',
    '',
    'Check before trusting a policy: masses come from material densities, catalogue masses and a default density',
    '(see warnings); joint damping, friction and armature are defaults unless an actuator datasheet gave them;',
    'servo torque and speed are datasheet values (clones are weaker). Closed loops exist only in robot.xml.',
    '',
    ...(r.warnings.length ? ['Warnings', ...r.warnings.map((w) => `  - ${w}`), ''] : []),
  ].join('\n')
}
