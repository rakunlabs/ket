// Cylindrical faces as axes: where a shaft or a bore runs, its radius, the
// stretch of axis it covers and whether it is a shaft (material inside) or
// a hole (material outside). Shaft features and fit checks build on it.

import * as R from 'replicad'
import type { Face } from 'replicad'

import type { Selector } from '../doc'
import { selectIndexed } from './selectors'
import { friendlyType } from './selectors'
import type { V3 } from './types'

export interface Cylinder {
  /** Point on the axis at the low end of the face. */
  start: V3
  /** Unit axis, pointing so its largest component is positive (low end → high end). */
  dir: V3
  length: number
  radius: number
  /** true: material is outside the face (a bore); false: a shaft. */
  hole: boolean
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** The cylinder a face lies on, with its extent along the axis. */
export function cylinderOf(face: Face): Cylinder {
  const oc = R.getOC()
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true)
  try {
    const cyl = ad.Cylinder()
    const ax = cyl.Axis()
    const loc = ax.Location()
    const d = ax.Direction()
    const o: V3 = [loc.X(), loc.Y(), loc.Z()]
    let dir: V3 = [d.X(), d.Y(), d.Z()]
    const radius = cyl.Radius()
    let v0 = ad.FirstVParameter()
    let v1 = ad.LastVParameter()
    // Point the axis toward positive world coordinates.
    const big = [0, 1, 2].reduce((m, i) => (Math.abs(dir[i]) > Math.abs(dir[m]) ? i : m), 0)
    if (dir[big] < 0) {
      dir = [-dir[0], -dir[1], -dir[2]]
      ;[v0, v1] = [-v1, -v0]
    }
    const start: V3 = [o[0] + dir[0] * v0, o[1] + dir[1] * v0, o[2] + dir[2] * v0]
    // Shaft or hole: the outward normal points away from the axis on a shaft.
    const p = face.pointOnSurface(0.5, 0.5).toTuple() as V3
    const n = face.normalAt(p).toTuple() as V3
    const rel: V3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
    const along = dot(rel, dir)
    const radial: V3 = [rel[0] - dir[0] * along, rel[1] - dir[1] * along, rel[2] - dir[2] * along]
    for (const x of [cyl, ax, loc, d]) x.delete()
    return { start: r6(start), dir: r6(dir), length: r6v(v1 - v0), radius: r6v(radius), hole: dot(radial, n) < 0 }
  } finally {
    ad.delete()
  }
}

const r6v = (v: number) => Math.round(v * 1e6) / 1e6 + 0
const r6 = (v: V3) => v.map(r6v) as V3

/** Picks exactly one cylindrical face of a shape and returns it with its cylinder. */
export function pickCylinder(shape: R.Shape3D, sel: Selector, params: Map<string, number>, what: string, feature: string): { face: Face; cyl: Cylinder } {
  const { all, picked } = selectIndexed(shape, sel, true, params, `${what}.face`)
  const cyls = picked.filter((i) => (all[i] as Face).geomType === 'CYLINDRE')
  if (cyls.length !== 1) {
    const types = picked.map((i) => friendlyType((all[i] as Face).geomType))
    throw new Error(
      `${what}: the face selector picks ${picked.length} face${picked.length === 1 ? '' : 's'} of "${feature}"${types.length ? ` (${[...new Set(types)].join(', ')})` : ''}, ${cyls.length} of them cylindrical; it must pick exactly one cylinder (add type: "cylinder" and near: a point on it; list_faces shows them)`,
    )
  }
  const face = all[cyls[0]] as Face
  return { face, cyl: cylinderOf(face) }
}

/** A unit vector across the axis: +Z for a horizontal axis, else +X, turned by angle degrees about the axis. */
export function crossRef(dir: V3, angle: number): V3 {
  const pick: V3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const d = dot(pick, dir)
  const u0: V3 = [pick[0] - d * dir[0], pick[1] - d * dir[1], pick[2] - d * dir[2]]
  const l = Math.hypot(...u0)
  const u: V3 = [u0[0] / l, u0[1] / l, u0[2] / l]
  const w: V3 = [dir[1] * u[2] - dir[2] * u[1], dir[2] * u[0] - dir[0] * u[2], dir[0] * u[1] - dir[1] * u[0]]
  const a = (angle * Math.PI) / 180
  return r6([u[0] * Math.cos(a) + w[0] * Math.sin(a), u[1] * Math.cos(a) + w[1] * Math.sin(a), u[2] * Math.cos(a) + w[2] * Math.sin(a)])
}
