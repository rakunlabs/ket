// Measuring built features: distance and overlap between two (B-rep or
// mesh), a feature's size and mass properties, and distance to a point.

import * as R from 'replicad'
import type { Edge, Face, Shape3D } from 'replicad'

import type { Kernel } from '../kernel'
import { meshCube } from '../mesh-body'
import { bboxOf, bodyBox, overlapRegions, r3, round, safeDistance, volumeOf } from './shapes'
import type { V3 } from './types'
import { cylinderOf } from './cylinders'
import { centerOf, friendlyType } from './selectors'

/** Distance between two built features: OpenCascade for two B-rep solids, meshes when either is a mesh. */
export function distanceOf(k: Kernel, a: string, b: string): number {
  if (k.isMeshBody(a) || k.isMeshBody(b)) {
    const [ma, mb] = [k.meshOf(a), k.meshOf(b)]
    try {
      return ma.distance(mb)
    } finally {
      ma.delete()
      mb.delete()
    }
  }
  const [sa, sb] = [k.shape(a), k.shape(b)]
  try {
    return safeDistance(sa, sb)
  } finally {
    sa.delete()
    sb.delete()
  }
}

/** Overlap volume of two built features and a box per separate piece of it. */
export function overlapOf(k: Kernel, a: string, b: string): { volume: number; regions: { box: [V3, V3]; volume: number }[] } {
  if (k.isMeshBody(a) || k.isMeshBody(b)) {
    const [ma, mb] = [k.meshOf(a), k.meshOf(b)]
    try {
      const o = ma.overlap(mb)
      return { volume: o.volume, regions: o.regions.map((r) => ({ box: [r3(r.box[0]), r3(r.box[1])] as [V3, V3], volume: round(r.volume, 4) })) }
    } finally {
      ma.delete()
      mb.delete()
    }
  }
  const [sa, sb] = [k.shape(a), k.shape(b)]
  try {
    return overlapRegions(sa, sb)
  } finally {
    sa.delete()
    sb.delete()
  }
}

/** Size, volume, area and center of mass of a feature; with b, also distance and overlap to it. */
export function measure(k: Kernel, a: string, b?: string): Record<string, unknown> {
  if (k.isMeshBody(a)) {
    const m = k.meshOf(a)
    try {
      const [lo, hi] = bodyBox(m)
      const out: Record<string, unknown> = {
        name: a,
        bbox: [lo, hi],
        size: r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]),
        volume: round(m.volume(), 3),
        area: round(m.area(), 3),
        center_of_mass: r3(m.centerOfMass()),
        triangles: m.triangles,
      }
      if (b) {
        out.other = b
        out.distance = round(distanceOf(k, a, b), 4)
        out.overlap_volume = round(overlapOf(k, a, b).volume, 4)
      }
      return out
    } finally {
      m.delete()
    }
  }
  const sa = k.shape(a)
  try {
    const out: Record<string, unknown> = {
      name: a,
      bbox: bboxOf(sa),
      size: (() => {
        const [lo, hi] = bboxOf(sa)
        return r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]])
      })(),
      volume: round(volumeOf(sa), 3),
      area: round(R.measureArea(sa), 3),
    }
    try {
      const props = R.measureShapeVolumeProperties(sa)
      out.center_of_mass = r3(props.centerOfMass as V3)
    } catch {
      // not a solid
    }
    if (b) {
      out.other = b
      out.distance = round(distanceOf(k, a, b), 4)
      out.overlap_volume = round(overlapOf(k, a, b).volume, 4)
    }
    return out
  } finally {
    sa.delete()
  }
}

/**
 * One face or edge of a body by its index (list_faces / list_edges, the
 * viewport's pick): the sizes a person reads off it. Faces: plane (box size,
 * area, the nearest parallel face facing the other way = wall or slot
 * thickness), cylinder (diameter, axis, length, hole or shaft), sphere.
 * Edges: length; circles and arcs: radius, diameter, center, arc angle.
 */
export function elementFacts(k: Kernel, name: string, kind: 'face' | 'edge', index: number): Record<string, unknown> {
  if (k.isMeshBody(name)) throw new Error(`"${name}" is a triangle mesh (imported STL/3MF): it has no faces or edges to measure; use section or measure_between with points`)
  const s = k.shape(name)
  try {
    const all = kind === 'face' ? s.faces : s.edges
    if (!Number.isInteger(index) || index < 0 || index >= all.length) throw new Error(`"${name}" has ${all.length} ${kind}s (0..${all.length - 1}); ${kind} ${index} does not exist (list_${kind}s shows them)`)
    return kind === 'face' ? faceFacts(all as Face[], index) : edgeFacts(all[index] as Edge, index)
  } finally {
    s.delete()
  }
}

function faceFacts(faces: Face[], index: number): Record<string, unknown> {
  const f = faces[index]
  const [lo, hi] = f.boundingBox.bounds as [V3, V3]
  const out: Record<string, unknown> = { kind: 'face', index, type: friendlyType(f.geomType), center: r3(centerOf(f)), area: round(R.measureArea(f), 3), size: r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]), bbox: [r3(lo), r3(hi)] }
  if (f.geomType === 'PLANE') {
    const n = f.normalAt().toTuple() as V3
    out.normal = r3(n)
    const onPlane = f.pointOnSurface(0.5, 0.5).toTuple() as V3
    // The nearest face on a parallel plane that faces the other way: the wall (or slot) thickness here.
    let best: { index: number; distance: number; across: 'material' | 'gap' } | undefined
    faces.forEach((g, j) => {
      if (j === index || g.geomType !== 'PLANE') return
      const m = g.normalAt().toTuple() as V3
      if (dot(n, m) > -0.9999) return
      const q = g.pointOnSurface(0.5, 0.5).toTuple() as V3
      const d = Math.abs(dot([q[0] - onPlane[0], q[1] - onPlane[1], q[2] - onPlane[2]], n))
      if (d < 1e-6) return
      // Only faces that lie across from this one (their boxes overlap when seen along the normal).
      const [glo, ghi] = g.boundingBox.bounds as [V3, V3]
      const across = [0, 1, 2].every((i) => Math.abs(n[i]) > 0.999 || (glo[i] <= hi[i] + 1e-6 && ghi[i] >= lo[i] - 1e-6))
      if (!across) return
      // Behind the face is material (a wall); in front of it is air (a slot or a gap).
      const along = dot([q[0] - onPlane[0], q[1] - onPlane[1], q[2] - onPlane[2]], n)
      if (!best || d < best.distance) best = { index: j, distance: d, across: along < 0 ? 'material' : 'gap' }
    })
    if (best) out.opposite = { face: best.index, distance: round(best.distance, 4), across: best.across }
  } else if (f.geomType === 'CYLINDRE') {
    const c = cylinderOf(f)
    Object.assign(out, { radius: c.radius, diameter: round(2 * c.radius, 6), axis: c.dir, start: c.start, length: c.length, hole: c.hole })
  } else if (f.geomType === 'SPHERE') {
    const oc = R.getOC()
    const ad = new oc.BRepAdaptor_Surface(f.wrapped, true)
    try {
      const sp = ad.Sphere()
      const l = sp.Location()
      Object.assign(out, { radius: round(sp.Radius(), 6), diameter: round(2 * sp.Radius(), 6), center: r3([l.X(), l.Y(), l.Z()]) })
      l.delete()
      sp.delete()
    } finally {
      ad.delete()
    }
  }
  return out
}

function edgeFacts(e: Edge, index: number): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: 'edge', index, type: friendlyType(e.geomType), length: round(e.length, 4), start: r3(e.startPoint.toTuple() as V3), end: r3(e.endPoint.toTuple() as V3) }
  if (e.geomType === 'LINE') {
    const t = e.tangentAt(0.5).toTuple() as V3
    out.direction = r3(t)
  } else if (e.geomType === 'CIRCLE') {
    const oc = R.getOC()
    const ad = new oc.BRepAdaptor_Curve(e.wrapped)
    try {
      const c = ad.Circle()
      const l = c.Location()
      const ax = c.Axis()
      const d = ax.Direction()
      const r = c.Radius()
      const angle = (e.length / r) * (180 / Math.PI)
      Object.assign(out, { radius: round(r, 6), diameter: round(2 * r, 6), center: r3([l.X(), l.Y(), l.Z()]), axis: r3([d.X(), d.Y(), d.Z()]), arc_angle: round(Math.min(angle, 360), 3), closed: e.isClosed })
      for (const x of [d, ax, l, c]) x.delete()
    } finally {
      ad.delete()
    }
  }
  return out
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/**
 * Distance between two things, each a feature name or a point [x, y, z]:
 * the minimum distance, and for two points the vector between them.
 */
export function between(k: Kernel, a: string | V3, b: string | V3): Record<string, unknown> {
  const isPt = (v: string | V3): v is V3 => Array.isArray(v)
  if (isPt(a) && isPt(b)) {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    return { distance: round(Math.hypot(...d), 4), delta: r3(d), from: a, to: b }
  }
  const meshy = (!isPt(a) && k.isMeshBody(a)) || (!isPt(b) && k.isMeshBody(b))
  if (meshy) {
    if (!isPt(a) && !isPt(b)) {
      const ov = overlapOf(k, a, b)
      const out: Record<string, unknown> = { a, b, distance: round(distanceOf(k, a, b), 4), overlap_volume: round(ov.volume, 4) }
      if (ov.volume > 1e-6) out.overlap = ov.regions.slice(0, 8)
      return out
    }
    const pt = (isPt(a) ? a : b) as V3
    const name = (isPt(a) ? b : a) as string
    const probe = meshCube([pt[0] - 1e-4, pt[1] - 1e-4, pt[2] - 1e-4], [pt[0] + 1e-4, pt[1] + 1e-4, pt[2] + 1e-4])
    const m = k.meshOf(name)
    try {
      const inside = m.overlap(probe).volume > 0
      const out: Record<string, unknown> = { a, b, distance: inside ? 0 : round(Math.max(0, m.distance(probe) - 1e-4), 4) }
      if (out.distance === 0) out.note = 'the point is on or inside the feature'
      return out
    } finally {
      m.delete()
      probe.delete()
    }
  }
  const shape = (v: string | V3) => (isPt(v) ? (R.makeSphere(1e-4).translate(v[0], v[1], v[2]) as Shape3D) : k.shape(v))
  const sa = shape(a)
  const sb = shape(b)
  try {
    const out: Record<string, unknown> = { a, b, distance: round(Math.max(0, safeDistance(sa, sb) - (isPt(a) || isPt(b) ? 1e-4 : 0)), 4) }
    if (!isPt(a) && !isPt(b)) {
      const ov = overlapRegions(sa, sb)
      out.overlap_volume = round(ov.volume, 4)
      // Where they clash: one box per separate piece of the overlap (largest first).
      if (ov.volume > 1e-6) out.overlap = ov.regions.slice(0, 8)
    }
    if (out.distance === 0 && (isPt(a) || isPt(b))) out.note = 'the point is on or inside the feature'
    return out
  } finally {
    sa.delete()
    sb.delete()
  }
}
