// Solids of electronics modules (modules.ts): the board as a plate with its
// mounting holes drilled, connectors and components as boxes (round ones as
// cylinders); cased cameras as a body block with the threaded mounts as
// blind holes. Envelopes for fit and clearance, not detailed models.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { MODULES, moduleKey } from '../modules'
import type { StdSpec } from '../stdparts'

export function moduleShape(spec: StdSpec): Shape3D {
  const m = MODULES[moduleKey(spec.kind as 'sbc', spec.size)!]
  const cx = m.L / 2
  const cy = m.W / 2
  const box = (x: [number, number], y: [number, number], z: [number, number]) => R.makeBox([x[0] - cx, y[0] - cy, z[0]], [x[1] - cx, y[1] - cy, z[1]]) as Shape3D
  let s = box([0, m.L], [0, m.W], [0, m.t])
  for (const b of m.boxes) {
    if (b.round) {
      const r = Math.min(b.x[1] - b.x[0], b.y[1] - b.y[0]) / 2
      s = s.fuse(R.makeCylinder(r, b.z[1] - b.z[0], [(b.x[0] + b.x[1]) / 2 - cx, (b.y[0] + b.y[1]) / 2 - cy, b.z[0]], [0, 0, 1]) as Shape3D)
    } else s = s.fuse(box(b.x, b.y, b.z))
  }
  for (const h of m.holes) s = s.cut(R.makeCylinder(h.d / 2, m.t + 2, [h.x - cx, h.y - cy, -1], [0, 0, 1]) as Shape3D)
  for (const h of m.mounts ?? []) {
    const r = h.thread.startsWith('1/4') ? 3.175 : Number(h.thread.replace(/^M/, '')) / 2
    const o: [number, number, number] = [h.at[0] - cx, h.at[1] - cy, h.at[2]]
    // Blind hole from the face inward (dir points out of the face).
    const start: [number, number, number] = [o[0] + h.dir[0] * 0.5, o[1] + h.dir[1] * 0.5, o[2] + h.dir[2] * 0.5]
    s = s.cut(R.makeCylinder(r, h.depth + 0.5, start, [-h.dir[0], -h.dir[1], -h.dir[2]]) as Shape3D)
  }
  return s
}
