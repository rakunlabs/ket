// Mates: placing a body so a connector on it meets a connector on another.
// A connector is a frame: an origin, a z axis (out of a flat face, along a
// cylinder's axis) and an x reference (world X projected onto the plane
// across z, or world Y when z runs along X), so the turn about z is fixed
// and angle turns from it. Pure math, no kernel: rigid poses as a row-major
// 3×3 rotation and a translation.

import { z } from 'zod'

import { expr, featureRef, selector, vec2, vec3 } from './schema'
import { type V3, add3, cross3, dot3, mul3, norm3, sub3 } from './vec3'

const connectorSchema = z
  .object({
    name: z.string().optional().describe('A named connector of a std_part: "bore", "outer", "top", "bottom" (bearings, nuts, washers), "axis", "start", "end", "side_x", "side_y" (rods, extrusion), "head_seat", "head_top", "shank", "tip" (screws); list_connectors shows them'),
    face: selector.optional().describe('A face picked by selector: one flat face (origin at its center, z out of it) or one cylinder, a shaft or a bore (origin on the axis, z along it, toward +X/+Y/+Z). Add type: "cylinder" / "plane" and near / inBox to pick one'),
    at: z.enum(['middle', 'start', 'end']).optional().describe('Cylinders: where on the axis (default middle); start is the low end along z, end the high end'),
    reverse: z.boolean().optional().describe('Turn z the other way (e.g. a bore entered from its high end)'),
    point: vec3.optional().describe('Explicit connector origin (with axis), in the body\'s coordinates as built'),
    axis: vec3.optional().describe('Explicit connector z (with point)'),
    local: z.boolean().optional().describe('point + axis on the fixed (to) body: in that body\'s own coordinates before its mate move, so the connector moves with it (a pin on a link that turns, a closed loop); default: world coordinates as built'),
    turn_z: z.number().optional().describe('Degrees: angle 0 of this connector is where it would be if the connector were turned back by this about world Z (repeat_assembly sets it on turned copies, so their joint angles mean the same as the original\'s)'),
  })
  .describe('A connector: name (std_part), face (selector) or point + axis')

export const mateSchema = z
  .object({
    to: featureRef.describe('The fixed body, built earlier; it is read, not consumed'),
    to_connector: connectorSchema.describe('The connector on the fixed body'),
    connector: connectorSchema.describe('The connector on the body being placed'),
    kind: z
      .enum(['fastened', 'concentric', 'planar', 'revolute', 'slider', 'cylindrical'])
      .describe(
        'fastened: the frames meet with z opposite, like setting a part on a face or a screw head on its seat; concentric: the z axes in line and the same way (shaft in a bore, bearing on a shaft), offset slides along; planar: face on face, offset_uv moves in the plane. Motion joints (axes in line like concentric): revolute = a hinge, angle is its value; slider = a slide along the fixed z, offset is its value, no turn; cylindrical = both. Make angle / offset an expression of a parameter and Play, get_motion and sweep_motion move the body (and everything mated to it) without set_motion joints',
      ),
    offset: expr.optional().describe('Along the fixed connector\'s z, mm: a gap (fastened, planar), how far along the axis (concentric) or the slide value (slider, cylindrical). Default 0'),
    angle: expr.optional().describe('Turn about the shared axis, degrees (default 0); the hinge value of a revolute / cylindrical mate, e.g. "lid_angle"'),
    limits: z.tuple([z.number(), z.number()]).optional().describe('revolute / cylindrical: [min, max] of angle, degrees; slider: [min, max] of offset, mm. get_motion and get_mates report a value outside, Play bounces and sweep_motion stays within'),
    offset_limits: z.tuple([z.number(), z.number()]).optional().describe('cylindrical: [min, max] of offset, mm'),
    flip: z.boolean().optional().describe('Turn the placed body end for end on the axis'),
    offset_uv: vec2.optional().describe('planar: [u, v] mm in the fixed face; u is world X across the face (world Y when the face faces ±X)'),
    solve: z
      .boolean()
      .optional()
      .describe('Closed loops (four-bar, slider-crank, scissor, Jansen/Klann legs): a revolute (angle) or slider (offset) whose value is unknown and is solved so every close joint holds. angle / offset is then only the starting guess: it picks the branch (elbow up or down). Play, get_motion and sweep_motion follow the solve; solve_linkage reports it'),
    close: z
      .object({
        to: featureRef.describe('The other body of the closing joint, built earlier (a link of the same loop, or the ground)'),
        to_connector: connectorSchema.describe('The pin on that body'),
        connector: connectorSchema.describe('The pin on this body (its coordinates before the mate move, like connector)'),
        kind: z.enum(['revolute', 'slider']).optional().describe('revolute (default): the two pin centers meet (axes parallel in a planar linkage); slider: this pin rides on the line of the other connector\'s z (a pin in a slot, a piston pin on its guide)'),
      })
      .optional()
      .describe('Closes a loop: besides its mate, this body\'s connector must also meet a connector of another body (the coupler of a four-bar is mated to the crank and closes on the rocker). The loop needs as many solve mates as the closures fix: a planar pin closure fixes 2 (e.g. the rocker angle and the coupler angle), a slot closure 1'),
  })
  .describe('Place the body by connectors instead of translate/rotate: its connector goes onto the connector of another body')

export interface Pose {
  /** Row-major 3×3 rotation. */
  r: number[]
  t: V3
}

export interface Frame {
  origin: V3
  z: V3
  /** The x reference carried by the part (named std_part connectors turn with their part); default refX(z). */
  x?: V3
}

/** A frame's x reference: its own x made square to z, else world X (world Y) across z. */
export function frameX(f: Frame): V3 {
  const z = norm3(f.z)
  if (f.x) {
    const x = sub3(f.x, mul3(z, dot3(f.x, z)))
    if (Math.hypot(...x) > 1e-6) return norm3(x)
  }
  return refX(z)
}

export const IDENTITY: Pose = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }

export function rotation(axis: V3, deg: number): number[] {
  const [x, y, z] = norm3(axis)
  const a = (deg * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const C = 1 - c
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C]
}

export function mulR(a: number[], b: number[]): number[] {
  const o = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return o
}

export function rotate(r: number[], v: V3): V3 {
  return [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]]
}

export function applyPose(p: Pose, v: V3): V3 {
  return add3(rotate(p.r, v), p.t)
}

/** a after b. */
export function compose(a: Pose, b: Pose): Pose {
  return { r: mulR(a.r, b.r), t: applyPose(a, b.t) }
}

/** The pose of place(): rotate about X, then Y, then Z (degrees, about the origin), then translate. */
export function placePose(rot: V3, tr: V3): Pose {
  const r = mulR(rotation([0, 0, 1], rot[2]), mulR(rotation([0, 1, 0], rot[1]), rotation([1, 0, 0], rot[0])))
  return { r, t: tr }
}

/** The turn that takes +Z to an axis name. */
export function axisPose(axis: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z' | undefined): Pose {
  switch (axis ?? 'Z') {
    case 'X':
      return { r: rotation([0, 1, 0], 90), t: [0, 0, 0] }
    case '-X':
      return { r: rotation([0, 1, 0], -90), t: [0, 0, 0] }
    case 'Y':
      return { r: rotation([1, 0, 0], -90), t: [0, 0, 0] }
    case '-Y':
      return { r: rotation([1, 0, 0], 90), t: [0, 0, 0] }
    case '-Z':
      return { r: rotation([1, 0, 0], 180), t: [0, 0, 0] }
    default:
      return IDENTITY
  }
}

/** The x reference of a frame: world X across z, or world Y when z runs along X. */
export function refX(z: V3): V3 {
  const pick: V3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  return norm3(sub3(pick, mul3(z, dot3(pick, z))))
}

export type MateKind = 'fastened' | 'concentric' | 'planar' | 'revolute' | 'slider' | 'cylindrical'

/** Mates whose axes are in line pointing the same way. */
export const AXIAL: readonly MateKind[] = ['concentric', 'revolute', 'slider', 'cylindrical']

/** Mates that are motion joints: what they let move. */
export const JOINT_DOF: Record<MateKind, { rotate: boolean; slide: boolean; dof: number }> = {
  fastened: { rotate: false, slide: false, dof: 0 },
  concentric: { rotate: false, slide: false, dof: 0 },
  planar: { rotate: false, slide: false, dof: 0 },
  revolute: { rotate: true, slide: false, dof: 1 },
  slider: { rotate: false, slide: true, dof: 1 },
  cylindrical: { rotate: true, slide: true, dof: 2 },
}

export interface MateSpec {
  kind: MateKind
  offset: number
  angle: number
  flip: boolean
  uv: [number, number]
}

/**
 * The pose that takes the moving connector (in the body's coordinates) onto
 * the fixed one: fastened and planar put z against z (faces touching, offset
 * a gap), concentric puts the axes in line pointing the same way (offset
 * slides along it). angle turns about the shared axis, flip turns the body
 * end for end, uv moves a planar mate in the fixed face's plane.
 */
export function matePose(fixed: Frame, moving: Frame, m: MateSpec): Pose {
  const zf = norm3(fixed.z)
  const xf = frameX(fixed)
  const yf = cross3(zf, xf)
  const a = (m.angle * Math.PI) / 180
  const xt = add3(mul3(xf, Math.cos(a)), mul3(yf, Math.sin(a)))
  let zt = AXIAL.includes(m.kind) ? zf : mul3(zf, -1)
  if (m.flip) zt = mul3(zt, -1)
  const yt = cross3(zt, xt)
  const zm = norm3(moving.z)
  const xm = frameX(moving)
  const ym = cross3(zm, xm)
  // R = [xt yt zt] · [xm ym zm]ᵀ
  const r = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = xt[i] * xm[j] + yt[i] * ym[j] + zt[i] * zm[j]
  const target = add3(add3(fixed.origin, mul3(zf, m.offset)), add3(mul3(xf, m.uv[0]), mul3(yf, m.uv[1])))
  return { r, t: sub3(target, rotate(r, moving.origin)) }
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4 || 0
const r4v = (v: V3) => v.map(r4) as V3

/** The [min, max] of a joint mate's angle (degrees) and offset (mm), where it has them. */
export function jointLimits(m: { kind: MateKind; limits?: [number, number]; offset_limits?: [number, number] }): { angle?: [number, number]; offset?: [number, number] } {
  const d = JOINT_DOF[m.kind]
  if (m.kind === 'slider') return m.limits ? { offset: m.limits } : {}
  return { ...(d.rotate && m.limits ? { angle: m.limits } : {}), ...(d.slide && m.offset_limits ? { offset: m.offset_limits } : {}) }
}

/** Says when a joint's value is outside its limits. */
export function limitProblems(m: { kind: MateKind; limits?: [number, number]; offset_limits?: [number, number] }, angle: number, offset: number, label = ''): string[] {
  const l = jointLimits(m)
  const out: string[] = []
  const eps = 1e-9
  if (l.angle && (angle < l.angle[0] - eps || angle > l.angle[1] + eps)) out.push(`${label}${m.kind} angle ${r4(angle)}° is outside its limits [${l.angle[0]}, ${l.angle[1]}]°`)
  if (l.offset && (offset < l.offset[0] - eps || offset > l.offset[1] + eps)) out.push(`${label}${m.kind} offset ${r4(offset)} mm is outside its limits [${l.offset[0]}, ${l.offset[1]}] mm`)
  return out
}

/** A solved mate as built: the fixed connector in world coordinates and the values the body was placed at. */
export interface MateInfo {
  body: string
  to: string
  kind: MateKind
  /** Fixed connector origin and z: the hinge line, the slide direction. */
  origin: V3
  axis: V3
  angle: number
  offset: number
}

/** How well the moved connector sits on the fixed one: distance between origins along and across the fixed z, and the angle between the axes. */
export function mateReport(fixed: Frame, moved: Frame) {
  const zf = norm3(fixed.z)
  const d = sub3(moved.origin, fixed.origin)
  const along = dot3(d, zf)
  const across = Math.hypot(...sub3(d, mul3(zf, along)))
  const cos = Math.max(-1, Math.min(1, dot3(zf, norm3(moved.z))))
  return {
    fixed: { origin: r4v(fixed.origin), z: r4v(zf) },
    moved: { origin: r4v(moved.origin), z: r4v(norm3(moved.z)) },
    along: r4(along),
    across: r4(across),
    axis_angle: r4((Math.acos(cos) * 180) / Math.PI),
  }
}
