// Solid of a QDD actuator std_part (actuators.ts): the pancake housing on
// z = 0..L - flange, an output flange disc on top with its tapped bolt
// circle and centre bore, the mount bolt circle in the back face, and a
// cable / connector stub on the side toward +X.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { actuatorData, boltCircle, screwDiameter } from '../actuators'
import type { StdSpec } from '../stdparts'

const cyl = (r: number, z0: number, h: number, x = 0, y = 0) => R.makeCylinder(r, h, [x, y, z0], [0, 0, 1]) as Shape3D

export function actuatorShape(spec: StdSpec): Shape3D {
  const a = actuatorData(spec.size)
  const flangeT = Math.min(6, a.L * 0.15)
  const flangeR = Math.min(a.D / 2 - 3, Math.max(a.output.pcd / 2 + screwDiameter(a.output.screw) * 1.5, a.D * 0.22))
  let s = cyl(a.D / 2, 0, a.L - flangeT + 0.01)
  // A shallow groove between stator housing and gearbox, so the parts read.
  s = s.cut(cyl(a.D / 2 + 1, a.L * 0.45, 0.6).cut(cyl(a.D / 2 - 0.6, a.L * 0.45 - 1, 3)))
  s = s.fuse(cyl(flangeR, a.L - flangeT, flangeT))
  if (a.output.pilot && a.output.pilot / 2 < a.output.pcd / 2 - screwDiameter(a.output.screw)) s = s.cut(cyl(a.output.pilot / 2, a.L - 2, 3))
  for (const [x, y] of boltCircle(a.output)) s = s.cut(cyl(screwDiameter(a.output.screw) / 2, a.L - a.output.depth, a.output.depth + 1, x, y))
  for (const [x, y] of boltCircle(a.mount)) {
    if (a.mount.pcd / 2 + screwDiameter(a.mount.screw) / 2 >= a.D / 2) continue
    s = s.cut(cyl(screwDiameter(a.mount.screw) / 2, -1, a.mount.depth + 1, x, y))
  }
  // Power / CAN connector housing on the side of the driver end.
  const h = Math.min(10, a.L * 0.35)
  s = s.fuse(R.makeBox([a.D / 2 - 4, -8, 1], [a.D / 2 + 6, 8, 1 + h]) as Shape3D)
  return s
}
