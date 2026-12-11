// Texture baking for game export: ambient occlusion and a tangent-space
// normal map from the detailed model onto its simplified (low-poly) mesh,
// rasterised in the low mesh's atlas UVs (uv-atlas.ts). Rays are traced
// against a BVH of the detailed mesh. Pure math, deterministic (a fixed
// sample pattern instead of random rays).

type V3 = [number, number, number]

interface Node {
  lo: V3
  hi: V3
  left: number
  right: number
  /** Leaf: first triangle (in order) and count. */
  first: number
  count: number
}

export class Bvh {
  private nodes: Node[] = []
  private order: Uint32Array
  private v: Float32Array
  private t: Uint32Array

  constructor(positions: Float32Array, triangles: Uint32Array) {
    this.v = positions
    this.t = triangles
    const n = triangles.length / 3
    this.order = new Uint32Array(n)
    const cent = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      this.order[i] = i
      for (let d = 0; d < 3; d++) cent[i * 3 + d] = (positions[triangles[i * 3] * 3 + d] + positions[triangles[i * 3 + 1] * 3 + d] + positions[triangles[i * 3 + 2] * 3 + d]) / 3
    }
    if (n) this.build(0, n, cent)
  }

  private bounds(first: number, count: number): { lo: V3; hi: V3 } {
    const lo: V3 = [Infinity, Infinity, Infinity]
    const hi: V3 = [-Infinity, -Infinity, -Infinity]
    for (let i = first; i < first + count; i++) {
      const tri = this.order[i]
      for (let k = 0; k < 3; k++) {
        const vi = this.t[tri * 3 + k] * 3
        for (let d = 0; d < 3; d++) {
          lo[d] = Math.min(lo[d], this.v[vi + d])
          hi[d] = Math.max(hi[d], this.v[vi + d])
        }
      }
    }
    return { lo, hi }
  }

  private build(first: number, count: number, cent: Float32Array): number {
    const { lo, hi } = this.bounds(first, count)
    const id = this.nodes.length
    this.nodes.push({ lo, hi, left: -1, right: -1, first, count })
    if (count <= 4) return id
    // Split at the median along the longest axis.
    const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
    const ax = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2
    const slice = Array.from(this.order.subarray(first, first + count)).sort((a, b) => cent[a * 3 + ax] - cent[b * 3 + ax])
    this.order.set(slice, first)
    const half = count >> 1
    const left = this.build(first, half, cent)
    const right = this.build(first + half, count - half, cent)
    this.nodes[id] = { lo, hi, left, right, first, count: 0 }
    return id
  }

  /**
   * Nearest hit distance along the ray within [tmin, tmax], and the hit
   * triangle; Infinity when none. facing: 1 only triangles the ray enters
   * (front faces), -1 only those it leaves, 0 any.
   */
  cast(o: V3, d: V3, tmin: number, tmax: number, facing: -1 | 0 | 1 = 0): { t: number; tri: number } {
    let best = tmax
    let hit = -1
    if (!this.nodes.length) return { t: Infinity, tri: -1 }
    const inv: V3 = [1 / d[0], 1 / d[1], 1 / d[2]]
    const stack = [0]
    const v = this.v
    while (stack.length) {
      const node = this.nodes[stack.pop()!]
      // Slab test.
      let t0 = tmin
      let t1 = best
      for (let a = 0; a < 3; a++) {
        let ta = (node.lo[a] - o[a]) * inv[a]
        let tb = (node.hi[a] - o[a]) * inv[a]
        if (ta > tb) [ta, tb] = [tb, ta]
        t0 = Math.max(t0, ta)
        t1 = Math.min(t1, tb)
        if (t0 > t1) break
      }
      if (t0 > t1) continue
      if (node.count) {
        for (let i = node.first; i < node.first + node.count; i++) {
          const tri = this.order[i]
          const a = this.t[tri * 3] * 3
          const b = this.t[tri * 3 + 1] * 3
          const c = this.t[tri * 3 + 2] * 3
          // Möller–Trumbore.
          const e1x = v[b] - v[a], e1y = v[b + 1] - v[a + 1], e1z = v[b + 2] - v[a + 2]
          const e2x = v[c] - v[a], e2y = v[c + 1] - v[a + 1], e2z = v[c + 2] - v[a + 2]
          const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x
          const det = e1x * px + e1y * py + e1z * pz
          if (Math.abs(det) < 1e-12) continue
          // det = −d·(e1×e2): positive when the ray meets the triangle's front.
          if ((facing === 1 && det < 0) || (facing === -1 && det > 0)) continue
          const id = 1 / det
          const sx = o[0] - v[a], sy = o[1] - v[a + 1], sz = o[2] - v[a + 2]
          const u = (sx * px + sy * py + sz * pz) * id
          if (u < 0 || u > 1) continue
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
          const w = (d[0] * qx + d[1] * qy + d[2] * qz) * id
          if (w < 0 || u + w > 1) continue
          const t = (e2x * qx + e2y * qy + e2z * qz) * id
          if (t > tmin && t < best) {
            best = t
            hit = tri
          }
        }
      } else stack.push(node.left, node.right)
    }
    return { t: hit >= 0 ? best : Infinity, tri: hit }
  }

  /** The unit normal of a triangle. */
  normal(tri: number): V3 {
    const v = this.v
    const a = this.t[tri * 3] * 3
    const b = this.t[tri * 3 + 1] * 3
    const c = this.t[tri * 3 + 2] * 3
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2]
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2]
    const n: V3 = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]
    const l = Math.hypot(n[0], n[1], n[2]) || 1
    return [n[0] / l, n[1] / l, n[2] / l]
  }
}

/** Fixed cosine-weighted hemisphere directions about +Z (Hammersley points). */
function hemisphere(count: number): V3[] {
  const out: V3[] = []
  for (let i = 0; i < count; i++) {
    let bits = i
    bits = ((bits << 16) | (bits >>> 16)) >>> 0
    bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0
    bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0
    bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0
    bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0
    const u = (i + 0.5) / count
    const v = bits / 4294967296
    const r = Math.sqrt(u)
    const phi = 2 * Math.PI * v
    out.push([r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - u))])
  }
  return out
}

export interface BakeInput {
  /** The low mesh in atlas form (uv-atlas.ts), model units. */
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  /** xyz + w handedness per vertex. */
  tangents: Float32Array
  indices: Uint32Array
  /** The detailed mesh the details come from. */
  high: Bvh
  /** Model size (largest extent): sets ray lengths. */
  size: number
}

export interface BakeResult {
  /** RGBA, resolution², tangent-space normal map (rgb), 255 alpha where baked. */
  normal: Uint8Array
  /** RGBA grey ambient occlusion. */
  ao: Uint8Array
  /** Share of texels covered by the charts. */
  coverage: number
  /** Texels whose detailed surface was found (the rest keep the low normal). */
  matched: number
}

/**
 * Bakes AO and a normal map. For each texel inside a triangle: the low
 * surface point and frame; a ray along ± the low normal finds the detailed
 * surface (within cage, a share of the model size), whose normal goes into
 * the low tangent frame; AO casts hemisphere rays from the detailed hit.
 * Empty texels are filled from their neighbours (dilation) so mipmaps and
 * filtering do not pull in black at chart borders.
 */
export function bake(input: BakeInput, opts: { resolution?: number; aoSamples?: number; aoDistance?: number; cage?: number; cageMm?: number } = {}): BakeResult {
  const R = opts.resolution ?? 512
  const samples = hemisphere(opts.aoSamples ?? 24)
  const aoDist = (opts.aoDistance ?? 0.25) * input.size
  // Far enough to reach the detail the simplification moved (cageMm), never under 2% of the size.
  const cage = Math.max((opts.cage ?? 0.02) * input.size, opts.cageMm ?? 0)
  const eps = input.size * 1e-5
  const nrm = new Float32Array(R * R * 3)
  const ao = new Float32Array(R * R)
  const filled = new Uint8Array(R * R)
  const { positions: P, normals: N, uvs: UV, tangents: T, indices: I, high } = input
  let matched = 0
  let covered = 0
  for (let f = 0; f < I.length; f += 3) {
    const ia = I[f], ib = I[f + 1], ic = I[f + 2]
    const ax = UV[ia * 2] * R, ay = UV[ia * 2 + 1] * R
    const bx = UV[ib * 2] * R, by = UV[ib * 2 + 1] * R
    const cx = UV[ic * 2] * R, cy = UV[ic * 2 + 1] * R
    const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(d) < 1e-12) continue
    // Conservative: one texel around the triangle, so seams are covered.
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1))
    const x1 = Math.min(R - 1, Math.ceil(Math.max(ax, bx, cx) + 1))
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1))
    const y1 = Math.min(R - 1, Math.ceil(Math.max(ay, by, cy) + 1))
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const o = y * R + x
        if (filled[o] === 2) continue
        const px = x + 0.5, py = y + 0.5
        let wa = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / d
        let wb = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / d
        let wc = 1 - wa - wb
        const inside = wa >= 0 && wb >= 0 && wc >= 0
        // Just outside: clamp onto the triangle (fills the border texel, gets overwritten by a true owner).
        if (!inside) {
          if (filled[o]) continue
          const m = -1.5 / Math.max(Math.abs(d), 1)
          if (wa < m || wb < m || wc < m) continue
          wa = Math.max(0, wa)
          wb = Math.max(0, wb)
          wc = Math.max(0, wc)
          const s = wa + wb + wc
          wa /= s
          wb /= s
          wc /= s
        }
        const lerp3 = (A: Float32Array, k: number): V3 => [A[ia * k] * wa + A[ib * k] * wb + A[ic * k] * wc, A[ia * k + 1] * wa + A[ib * k + 1] * wb + A[ic * k + 1] * wc, A[ia * k + 2] * wa + A[ib * k + 2] * wb + A[ic * k + 2] * wc]
        const p = lerp3(P, 3)
        let n = lerp3(N, 3)
        const nl = Math.hypot(n[0], n[1], n[2]) || 1
        n = [n[0] / nl, n[1] / nl, n[2] / nl]
        let t: V3 = [T[ia * 4] * wa + T[ib * 4] * wb + T[ic * 4] * wc, T[ia * 4 + 1] * wa + T[ib * 4 + 1] * wb + T[ic * 4 + 1] * wc, T[ia * 4 + 2] * wa + T[ib * 4 + 2] * wb + T[ic * 4 + 2] * wc]
        const td = t[0] * n[0] + t[1] * n[1] + t[2] * n[2]
        t = [t[0] - n[0] * td, t[1] - n[1] * td, t[2] - n[2] * td]
        const tl = Math.hypot(t[0], t[1], t[2]) || 1
        t = [t[0] / tl, t[1] / tl, t[2] / tl]
        const w = T[ia * 4 + 3] < 0 ? -1 : 1
        const bt: V3 = [(n[1] * t[2] - n[2] * t[1]) * w, (n[2] * t[0] - n[0] * t[2]) * w, (n[0] * t[1] - n[1] * t[0]) * w]
        // The detailed surface: the nearest front face met coming in from the cage,
        // or, when the low surface lies inside the detail (simplification cut a bump), the face met going out.
        const from: V3 = [p[0] + n[0] * cage, p[1] + n[1] * cage, p[2] + n[2] * cage]
        let hn: V3 = n
        let hp: V3 = p
        const inward = high.cast(from, [-n[0], -n[1], -n[2]], 0, 2 * cage, 1)
        const outward = inward.tri < 0 ? high.cast(p, n, 0, cage, -1) : undefined
        if (inward.tri >= 0) {
          hp = [from[0] - n[0] * inward.t, from[1] - n[1] * inward.t, from[2] - n[2] * inward.t]
          hn = high.normal(inward.tri)
        } else if (outward && outward.tri >= 0) {
          hp = [p[0] + n[0] * outward.t, p[1] + n[1] * outward.t, p[2] + n[2] * outward.t]
          hn = high.normal(outward.tri)
        }
        if (hn !== n) {
          if (hn[0] * n[0] + hn[1] * n[1] + hn[2] * n[2] < 0.05) {
            hn = n
            hp = p
          } else matched++
        }
        nrm[o * 3] = hn[0] * t[0] + hn[1] * t[1] + hn[2] * t[2]
        nrm[o * 3 + 1] = hn[0] * bt[0] + hn[1] * bt[1] + hn[2] * bt[2]
        nrm[o * 3 + 2] = hn[0] * n[0] + hn[1] * n[1] + hn[2] * n[2]
        // AO from the detailed point, about its normal.
        const [hu, hv] = basis(hn)
        const start: V3 = [hp[0] + hn[0] * eps * 20, hp[1] + hn[1] * eps * 20, hp[2] + hn[2] * eps * 20]
        let open = 0
        for (const s of samples) {
          const dir: V3 = [hu[0] * s[0] + hv[0] * s[1] + hn[0] * s[2], hu[1] * s[0] + hv[1] * s[1] + hn[1] * s[2], hu[2] * s[0] + hv[2] * s[1] + hn[2] * s[2]]
          if (high.cast(start, dir, eps, aoDist).tri < 0) open++
        }
        ao[o] = open / samples.length
        if (inside) covered++
        filled[o] = inside ? 2 : 1
      }
  }
  // Dilate: empty texels take the mean of filled neighbours, a few rings out.
  for (let ring = 0; ring < 8; ring++) {
    const add: [number, number, number, number, number][] = []
    for (let y = 0; y < R; y++)
      for (let x = 0; x < R; x++) {
        const o = y * R + x
        if (filled[o]) continue
        let k = 0
        const s = [0, 0, 0, 0]
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy
          if (xx < 0 || yy < 0 || xx >= R || yy >= R) continue
          const q = yy * R + xx
          if (!filled[q]) continue
          s[0] += nrm[q * 3]
          s[1] += nrm[q * 3 + 1]
          s[2] += nrm[q * 3 + 2]
          s[3] += ao[q]
          k++
        }
        if (k) add.push([o, s[0] / k, s[1] / k, s[2] / k, s[3] / k])
      }
    for (const [o, a, b, c, e] of add) {
      nrm[o * 3] = a
      nrm[o * 3 + 1] = b
      nrm[o * 3 + 2] = c
      ao[o] = e
      filled[o] = 1
    }
  }
  const normal = new Uint8Array(R * R * 4)
  const aoPx = new Uint8Array(R * R * 4)
  for (let i = 0; i < R * R; i++) {
    let a = nrm[i * 3], b = nrm[i * 3 + 1], c = nrm[i * 3 + 2]
    if (!filled[i]) [a, b, c] = [0, 0, 1]
    const l = Math.hypot(a, b, c) || 1
    normal[i * 4] = Math.round((a / l * 0.5 + 0.5) * 255)
    normal[i * 4 + 1] = Math.round((b / l * 0.5 + 0.5) * 255)
    normal[i * 4 + 2] = Math.round((c / l * 0.5 + 0.5) * 255)
    normal[i * 4 + 3] = 255
    const g = Math.round((filled[i] ? ao[i] : 1) * 255)
    aoPx[i * 4] = aoPx[i * 4 + 1] = aoPx[i * 4 + 2] = g
    aoPx[i * 4 + 3] = 255
  }
  return { normal, ao: aoPx, coverage: covered / (R * R), matched: matched / Math.max(covered, 1) }
}

function basis(n: V3): [V3, V3] {
  const a: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  let u: V3 = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]]
  const l = Math.hypot(u[0], u[1], u[2]) || 1
  u = [u[0] / l, u[1] / l, u[2] / l]
  return [u, [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]]
}
