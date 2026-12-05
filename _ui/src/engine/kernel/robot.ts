// Solids of the robot standard parts: servo cases (with tabs, output hub
// and spline), horns and U-brackets, in their natural frames (servos.ts).

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { HORNS, bracketDims, servoData } from '../servos'
import type { StdSpec } from '../stdparts'

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => R.makeBox([x0, y0, z0], [x1, y1, z1]) as Shape3D
const cyl = (r: number, z0: number, h: number, x = 0, y = 0) => R.makeCylinder(r, h, [x, y, z0], [0, 0, 1]) as Shape3D

export function robotShape(spec: StdSpec): Shape3D {
  switch (spec.kind) {
    case 'servo':
      return servoShape(spec.size)
    case 'servo_horn':
      return hornShape(spec.size)
    case 'servo_bracket':
      return bracketShape(spec.size, spec.dims.reach)
    default:
      throw new Error(`${spec.kind} is not a robot part`)
  }
}

function servoShape(size: string): Shape3D {
  const s = servoData(size)
  const x1 = s.axis_from_end
  const x0 = x1 - s.L
  let body = box(x0, x1, -s.W / 2, s.W / 2, 0, s.H)
  if (s.tabs) {
    const t = s.tabs
    const cx = (x0 + x1) / 2
    let tab = box(cx - t.L / 2, cx + t.L / 2, -s.W / 2, s.W / 2, t.z, t.z + t.t)
    const ys = t.hole_y ? [-t.hole_y / 2, t.hole_y / 2] : [0]
    for (const sx of [-1, 1]) for (const y of ys) tab = tab.cut(cyl(t.d / 2, t.z - 1, t.t + 2, cx + (sx * t.hole_x) / 2, y))
    body = body.fuse(tab)
  }
  if (s.bottom_holes) {
    const b = s.bottom_holes
    const cx = (x0 + x1) / 2
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) body = body.cut(cyl(b.d / 2, -1, 5, cx + (sx * b.x) / 2, (sy * b.y) / 2))
  }
  // Output: a gear-tower boss on the case top, then the spline (or the bus servo's hub).
  const hubR = Math.min(s.W / 2 - 0.5, 6)
  if (s.top > s.H) {
    const boss = Math.min(1.5, (s.top - s.H) / 2)
    body = body.fuse(cyl(hubR, s.H - 0.01, boss + 0.01))
    body = body.fuse(cyl(s.horn === 'micro' ? 2.4 : 2.95, s.H + boss - 0.01, s.top - s.H - boss + 0.01))
  } else {
    // Bus servos: the horn hub is flush with the case; mark the output with a shallow ring.
    body = body.cut(cyl(hubR, s.top - 0.3, 1).cut(cyl(hubR - 1, s.top - 0.5, 2)))
  }
  return body
}

function hornShape(size: string): Shape3D {
  const h = HORNS[size]
  let s: Shape3D
  if (h.shape === 'round') {
    s = cyl(h.D / 2, 0, h.t)
    for (let i = 0; i < h.holes; i++) {
      const a = (2 * Math.PI * i) / h.holes
      s = s.cut(cyl(h.hole_d / 2, -1, h.t + 2, (h.hole_circle / 2) * Math.cos(a), (h.hole_circle / 2) * Math.sin(a)))
    }
  } else {
    const w = h.w!
    s = cyl(h.hub / 2, 0, h.t).fuse(R.makeBox([0, -w / 2, 0], [h.D - w / 2, w / 2, h.t]) as Shape3D).fuse(cyl(w / 2, 0, h.t, h.D - w / 2, 0))
    for (let i = 0; i < h.holes; i++) {
      const x = h.D - w / 2 - i * 3
      if (x > h.hub / 2 + h.hole_d) s = s.cut(cyl(h.hole_d / 2, -1, h.t + 2, x, 0))
    }
  }
  return s.cut(cyl(1.6, -1, h.t + 2))
}

function bracketShape(size: string, reach: number): Shape3D {
  const s = servoData(size)
  const b = bracketDims(s, reach)
  const w = b.w
  const t = b.t
  // Horn-side arm above z = 0, pivot arm below z = -gap, web at x = reach..reach+t.
  const r = w / 2
  const arm = (z0: number) => cyl(r, z0, t).fuse(box(0, b.reach + t, -r, r, z0, z0 + t))
  let u = arm(0).fuse(arm(-b.gap - t)).fuse(box(b.reach, b.reach + t, -r, r, -b.gap - t, t))
  // Horn bolt circle in the top arm, a bearing bore (623: Ø10) in the pivot arm.
  const h = b.horn
  for (let i = 0; i < h.holes; i++) {
    const a = (2 * Math.PI * i) / h.holes + Math.PI / 4
    u = u.cut(cyl(h.hole_d / 2, -1, t + 2, (h.hole_circle / 2) * Math.cos(a), (h.hole_circle / 2) * Math.sin(a)))
  }
  u = u.cut(cyl(1.6, -1, t + 2)).cut(cyl(s.L < 30 ? 1.6 : 5, -b.gap - t - 1, t + 2))
  return u
}
