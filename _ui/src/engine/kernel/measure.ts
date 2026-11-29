// Measuring built features: distance and overlap between two (B-rep or
// mesh), a feature's size and mass properties, and distance to a point.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import type { Kernel } from '../kernel'
import { meshCube } from '../mesh-body'
import { bboxOf, bodyBox, overlapRegions, r3, round, safeDistance, volumeOf } from './shapes'
import type { V3 } from './types'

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
