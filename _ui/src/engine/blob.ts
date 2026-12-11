// Organic shapes from signed distance fields: spheres, capsules, ellipsoids,
// boxes and cones joined with a smooth union (smin), so a model builds a
// character, an animal, a tree or a rock the way artists block them out in
// a sculpting tool, then refines with cuts and other Ket features. The
// field is meshed by Manifold's levelSet into a closed mesh body. Pure math
// here; meshing is in kernel/features.ts.

export type V3 = [number, number, number]

export type BlobPrimitive =
  | { shape: 'sphere'; at: V3; r: number }
  | { shape: 'ellipsoid'; at: V3; radii: V3; rotate?: V3 }
  | { shape: 'capsule'; a: V3; b: V3; r: number; r2?: number }
  | { shape: 'box'; at: V3; size: V3; round?: number; rotate?: V3 }
  | { shape: 'torus'; at: V3; R: number; r: number; rotate?: V3 }

export interface BlobPart {
  prim: BlobPrimitive
  /** union (default), cut (smooth subtraction) or intersect. */
  op: 'union' | 'cut' | 'intersect'
  /** Blend radius with what came before, mm (0: sharp). */
  blend: number
}

/** Rotation matrix (X then Y then Z, degrees), as Ket's rotate. */
function rotation(deg: V3 | undefined): number[] | undefined {
  if (!deg || (!deg[0] && !deg[1] && !deg[2])) return undefined
  const [x, y, z] = deg.map((d) => (d * Math.PI) / 180)
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z)
  // R = Rz·Ry·Rx, row-major.
  return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, -sy, cy * sx, cy * cx]
}

/** World point into a primitive's frame: p − at, then the inverse rotation (Rᵀ). */
function toLocal(p: V3, at: V3, R: number[] | undefined): V3 {
  const d: V3 = [p[0] - at[0], p[1] - at[1], p[2] - at[2]]
  if (!R) return d
  return [R[0] * d[0] + R[3] * d[1] + R[6] * d[2], R[1] * d[0] + R[4] * d[1] + R[7] * d[2], R[2] * d[0] + R[5] * d[1] + R[8] * d[2]]
}

/** A primitive's distance function (negative inside, mm). */
export function primitiveSdf(prim: BlobPrimitive): (p: V3) => number {
  switch (prim.shape) {
    case 'sphere':
      return (p) => Math.hypot(p[0] - prim.at[0], p[1] - prim.at[1], p[2] - prim.at[2]) - prim.r
    case 'ellipsoid': {
      const R = rotation(prim.rotate)
      const [a, b, c] = prim.radii
      // Bound-correct approximation (Quilez): k0·(k0 − 1)/k1.
      return (p) => {
        const q = toLocal(p, prim.at, R)
        const k0 = Math.hypot(q[0] / a, q[1] / b, q[2] / c)
        const k1 = Math.hypot(q[0] / (a * a), q[1] / (b * b), q[2] / (c * c))
        return k1 > 0 ? (k0 * (k0 - 1)) / k1 : -Math.min(a, b, c)
      }
    }
    case 'capsule': {
      // A capsule with a radius from r at a to r2 at b (a tapered limb, a horn).
      const ab: V3 = [prim.b[0] - prim.a[0], prim.b[1] - prim.a[1], prim.b[2] - prim.a[2]]
      const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1e-12
      const r1 = prim.r
      const r2 = prim.r2 ?? prim.r
      return (p) => {
        const ap: V3 = [p[0] - prim.a[0], p[1] - prim.a[1], p[2] - prim.a[2]]
        const h = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2))
        return Math.hypot(ap[0] - ab[0] * h, ap[1] - ab[1] * h, ap[2] - ab[2] * h) - (r1 + (r2 - r1) * h)
      }
    }
    case 'box': {
      const R = rotation(prim.rotate)
      const rr = Math.min(prim.round ?? 0, ...prim.size.map((s) => s / 2))
      const h = prim.size.map((s) => s / 2 - rr) as V3
      return (p) => {
        const q = toLocal(p, prim.at, R).map((v, i) => Math.abs(v) - h[i]) as V3
        const out = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0))
        return out + Math.min(Math.max(q[0], q[1], q[2]), 0) - rr
      }
    }
    case 'torus': {
      const R = rotation(prim.rotate)
      return (p) => {
        const q = toLocal(p, prim.at, R)
        return Math.hypot(Math.hypot(q[0], q[1]) - prim.R, q[2]) - prim.r
      }
    }
  }
}

/** Polynomial smooth min (k = blend radius, mm). */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b)
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - (h * h * k) / 4
}

/** The whole field: parts folded in order. */
export function blobSdf(parts: BlobPart[]): (p: V3) => number {
  const fs = parts.map((x) => ({ f: primitiveSdf(x.prim), op: x.op, k: x.blend }))
  return (p) => {
    let d = Infinity
    for (const { f, op, k } of fs) {
      const e = f(p)
      if (op === 'union') d = d === Infinity ? e : smin(d, e, k)
      else if (op === 'cut') d = -smin(-d, e, k)
      else d = -smin(-d, -e, k)
    }
    return d
  }
}

/** Bounds of the union parts, grown by margin (cuts and intersections only shrink it). */
export function blobBounds(parts: BlobPart[], margin: number): { min: V3; max: V3 } {
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  const grow = (c: V3, r: number) => {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], c[i] - r)
      hi[i] = Math.max(hi[i], c[i] + r)
    }
  }
  for (const { prim, op } of parts) {
    if (op !== 'union') continue
    switch (prim.shape) {
      case 'sphere':
        grow(prim.at, prim.r)
        break
      case 'ellipsoid':
        grow(prim.at, Math.max(...prim.radii))
        break
      case 'capsule':
        grow(prim.a, prim.r)
        grow(prim.b, prim.r2 ?? prim.r)
        break
      case 'box':
        grow(prim.at, Math.hypot(...prim.size) / 2)
        break
      case 'torus':
        grow(prim.at, prim.R + prim.r)
        break
    }
  }
  return { min: lo.map((v) => v - margin) as V3, max: hi.map((v) => v + margin) as V3 }
}

/**
 * Surface noise (displaces the field: bark, rock, skin). Value noise in 3D,
 * amplitude amp mm at a feature size of scale mm, seeded.
 */
export function noise3(amp: number, scale: number, seed: number): (p: V3) => number {
  const hash = (x: number, y: number, z: number) => {
    let h = (x * 374761393 + y * 668265263 + z * 1274126177 + seed * 2147483647) | 0
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295
  }
  const vn = (x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
    const fx = x - xi, fy = y - yi, fz = z - zi
    const s = (t: number) => t * t * (3 - 2 * t)
    const [u, v, w] = [s(fx), s(fy), s(fz)]
    const l = (a: number, b: number, t: number) => a + (b - a) * t
    return l(
      l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), u), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u), v),
      l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u), v),
      w,
    )
  }
  return (p) => {
    let sum = 0
    let a = 1
    let f = 1 / scale
    let norm = 0
    for (let o = 0; o < 3; o++) {
      sum += (vn(p[0] * f, p[1] * f, p[2] * f) - 0.5) * a
      norm += a
      a *= 0.5
      f *= 2
    }
    return (2 * amp * sum) / norm
  }
}
