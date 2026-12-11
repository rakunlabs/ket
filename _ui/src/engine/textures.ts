// Procedural texture patterns and UV mapping, shared by the viewport
// (lib/materials.ts draws them with three) and the game export (gltf.ts
// writes them as PNG). Each pattern is a tileable height field h(x, y) in
// 0..1 on the unit square; maps derive from it (albedo mixes, roughness
// shifts, normal from its gradient, AO from its depth). Pure math.

import type { Material, TextureMap, TexturePattern, UVMapping } from './doc'

// ── UV mapping ─────────────────────────────────────────────────────────

const AXIS = { X: 0, Y: 1, Z: 2 } as const

/**
 * UVs in mm / scale from positions and normals, so a texture tiles at the
 * same physical size on every body. box picks per vertex the plane facing
 * its normal (triplanar without blending), planar projects along one axis,
 * cylindrical wraps around an axis (u = arc length on the mean radius).
 */
export function computeUV(positions: ArrayLike<number>, normals: ArrayLike<number>, uv: UVMapping | undefined): Float32Array {
  const n = positions.length / 3
  const out = new Float32Array(n * 2)
  const proj = uv?.projection ?? 'box'
  const scale = uv?.scale ?? 10
  const rot = ((uv?.rotation ?? 0) * Math.PI) / 180
  const [ou, ov] = uv?.offset ?? [0, 0]
  const c = Math.cos(rot)
  const s = Math.sin(rot)
  const ax = AXIS[uv?.axis ?? 'Z']

  let radius = 1
  if (proj === 'cylindrical') {
    let sum = 0
    for (let i = 0; i < n; i++) {
      const a = (ax + 1) % 3
      const b = (ax + 2) % 3
      sum += Math.hypot(positions[i * 3 + a], positions[i * 3 + b])
    }
    radius = sum / Math.max(n, 1) || 1
  }

  for (let i = 0; i < n; i++) {
    const p = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]
    let u: number
    let v: number
    if (proj === 'planar') {
      const a = (ax + 1) % 3
      const b = (ax + 2) % 3
      u = p[a]
      v = p[b]
    } else if (proj === 'cylindrical') {
      const a = (ax + 1) % 3
      const b = (ax + 2) % 3
      u = Math.atan2(p[b], p[a]) * radius
      v = p[ax]
    } else {
      const nx = Math.abs(normals[i * 3])
      const ny = Math.abs(normals[i * 3 + 1])
      const nz = Math.abs(normals[i * 3 + 2])
      if (nz >= nx && nz >= ny) {
        u = p[0]
        v = p[1]
      } else if (nx >= ny) {
        u = p[1]
        v = p[2]
      } else {
        u = p[0]
        v = p[2]
      }
    }
    u = (u + ou) / scale
    v = (v + ov) / scale
    out[i * 2] = u * c - v * s
    out[i * 2 + 1] = u * s + v * c
  }
  return out
}

/**
 * Cylindrical UVs for a triangle mesh with the wrap seam split: a triangle
 * across the seam gets its own copies of the corners on the far side, so it
 * does not stretch the whole texture across itself. Same mapping as
 * computeUV otherwise.
 */
export function cylindricalSeams(positions: Float32Array, normals: Float32Array, indices: Uint32Array, uv: UVMapping): { positions: Float32Array; normals: Float32Array; indices: Uint32Array; uvs: Float32Array } {
  const base = computeUV(positions, normals, { ...uv, rotation: 0, offset: [0, 0] })
  const scale = uv.scale ?? 10
  const ax = AXIS[uv.axis ?? 'Z']
  const n = positions.length / 3
  let radius = 0
  for (let i = 0; i < n; i++) radius += Math.hypot(positions[i * 3 + ((ax + 1) % 3)], positions[i * 3 + ((ax + 2) % 3)])
  radius = radius / Math.max(n, 1) || 1
  const period = (2 * Math.PI * radius) / scale
  const pos = Array.from(positions)
  const nor = Array.from(normals)
  const raw = Array.from(base)
  const idx = new Uint32Array(indices)
  const moved = new Map<number, number>()
  for (let t = 0; t < idx.length; t += 3) {
    const us = [0, 1, 2].map((k) => raw[idx[t + k] * 2])
    if (Math.max(...us) - Math.min(...us) <= period / 2) continue
    for (let k = 0; k < 3; k++) {
      const v = idx[t + k]
      if (raw[v * 2] >= 0) continue
      let c = moved.get(v)
      if (c === undefined) {
        c = pos.length / 3
        pos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])
        nor.push(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2])
        raw.push(raw[v * 2] + period, raw[v * 2 + 1])
        moved.set(v, c)
      }
      idx[t + k] = c
    }
  }
  const rot = ((uv.rotation ?? 0) * Math.PI) / 180
  const [ou, ov] = uv.offset ?? [0, 0]
  const c = Math.cos(rot)
  const sn = Math.sin(rot)
  const uvs = new Float32Array(raw.length)
  for (let i = 0; i < raw.length; i += 2) {
    const u = raw[i] + ou / scale
    const v = raw[i + 1] + ov / scale
    uvs[i] = u * c - v * sn
    uvs[i + 1] = u * sn + v * c
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: idx, uvs }
}

// ── Procedural patterns ────────────────────────────────────────────────

function hash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

/** Tileable value noise with period p cells. */
function valueNoise(x: number, y: number, p: number, seed: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const fx = x - xi
  const fy = y - yi
  const w = (i: number) => ((i % p) + p) % p
  const a = hash(w(xi), w(yi), seed)
  const b = hash(w(xi + 1), w(yi), seed)
  const c = hash(w(xi), w(yi + 1), seed)
  const d = hash(w(xi + 1), w(yi + 1), seed)
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

function fbm(x: number, y: number, base: number, octaves: number, seed: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let p = base
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(x * p, y * p, p, seed + o * 17) * amp
    norm += amp
    amp *= 0.5
    p *= 2
  }
  return sum / norm
}

/** Side of a pattern texture, pixels. */
export const TEXTURE_SIZE = 256
const SIZE = TEXTURE_SIZE

function heightField(pattern: TexturePattern, seed: number): Float32Array {
  const h = new Float32Array(SIZE * SIZE)
  // Scratches: a few random line segments, drawn once.
  let lines: [number, number, number, number, number][] = []
  if (pattern === 'scratches') {
    lines = Array.from({ length: 60 }, (_, i) => {
      const x = hash(i, 1, seed)
      const y = hash(i, 2, seed)
      const a = hash(i, 3, seed) * Math.PI
      const l = 0.05 + hash(i, 4, seed) * 0.35
      return [x, y, Math.cos(a) * l, Math.sin(a) * l, 0.3 + hash(i, 5, seed) * 0.7]
    })
  }
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const x = i / SIZE
      const y = j / SIZE
      let v = 0
      switch (pattern) {
        case 'noise':
          v = fbm(x, y, 8, 5, seed)
          break
        case 'brushed':
          // Long streaks along u: high frequency across, low along.
          v = 0.6 * valueNoise(x * 2, y * 180, 180, seed) + 0.4 * valueNoise(x * 6, y * 60, 60, seed + 3)
          break
        case 'scratches': {
          v = 0.5 + 0.08 * (fbm(x, y, 16, 3, seed) - 0.5)
          for (const [lx, ly, dx, dy, depth] of lines) {
            for (const ox of [-1, 0, 1])
              for (const oy of [-1, 0, 1]) {
                const px = x - (lx + ox)
                const py = y - (ly + oy)
                const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)))
                const d = Math.hypot(px - dx * t, py - dy * t)
                if (d < 0.003) v = Math.min(v, 0.5 - depth * 0.5 * (1 - d / 0.003))
              }
          }
          break
        }
        case 'wood': {
          const warp = fbm(x, y, 4, 3, seed) * 0.6
          const rings = Math.sin((y * 12 + warp * 3) * Math.PI * 2)
          v = 0.5 + 0.35 * rings + 0.15 * (valueNoise(x * 4, y * 128, 128, seed + 9) - 0.5)
          break
        }
        case 'leather': {
          // Cellular: distance to the nearest of jittered points.
          const cells = 14
          const cx = Math.floor(x * cells)
          const cy = Math.floor(y * cells)
          let d1 = 9
          let d2 = 9
          for (let oy = -1; oy <= 1; oy++)
            for (let ox = -1; ox <= 1; ox++) {
              const gx = cx + ox
              const gy = cy + oy
              const wx = ((gx % cells) + cells) % cells
              const wy = ((gy % cells) + cells) % cells
              const px = (gx + hash(wx, wy, seed)) / cells
              const py = (gy + hash(wx, wy, seed + 1)) / cells
              const d = Math.hypot(x - px, y - py) * cells
              if (d < d1) {
                d2 = d1
                d1 = d
              } else if (d < d2) d2 = d
            }
          v = Math.min(1, (d2 - d1) * 2.2) * 0.85 + 0.15 * fbm(x, y, 32, 2, seed)
          break
        }
        case 'checker':
          v = (Math.floor(x * 2) + Math.floor(y * 2)) % 2
          break
        case 'grid': {
          const gx = Math.abs(((x * 4) % 1) - 0.5)
          const gy = Math.abs(((y * 4) % 1) - 0.5)
          v = Math.max(gx, gy) > 0.45 ? 0 : 1
          break
        }
        case 'dots': {
          const dx = ((x * 4) % 1) - 0.5
          const dy = ((y * 4) % 1) - 0.5
          v = Math.max(0, 1 - Math.hypot(dx, dy) / 0.32)
          break
        }
        case 'knurl': {
          // Diamond knurl: two crossing ridges at ±45°.
          const a = Math.abs((((x + y) * 4) % 1) - 0.5) * 2
          const b = Math.abs((((x - y + 4) * 4) % 1) - 0.5) * 2
          v = Math.min(a, b)
          break
        }
      }
      h[j * SIZE + i] = v
    }
  }
  return h
}

const fields = new Map<string, Float32Array>()
/** A pattern's height field (kept: a session uses a handful). */
export function patternField(pattern: TexturePattern, seed: number): Float32Array {
  const key = `${pattern}:${seed}`
  let f = fields.get(key)
  if (!f) {
    f = heightField(pattern, seed)
    if (fields.size > 24) fields.delete(fields.keys().next().value!)
    fields.set(key, f)
  }
  return f
}

export type MapKind = 'albedo' | 'normal' | 'roughness' | 'metallic' | 'ao' | 'displacement'

/** sRGB hex (#rgb, #rrggbb) or a CSS name we know to 0..1 linear-free sRGB channels. */
export function parseColor(c: string): [number, number, number] {
  const named: Record<string, string> = { white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000', blue: '#0000ff', gray: '#808080', grey: '#808080', yellow: '#ffff00', orange: '#ffa500' }
  let s = (named[c.toLowerCase()] ?? c).trim()
  if (/^#[0-9a-f]{3}$/i.test(s)) s = '#' + [...s.slice(1)].map((x) => x + x).join('')
  const m = /^#([0-9a-f]{6})$/i.exec(s)
  if (!m) return [0.7, 0.7, 0.7]
  const v = parseInt(m[1], 16)
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}

/**
 * The RGBA pixels (TEXTURE_SIZE²) of one map of a material from its
 * pattern. albedo carries the full colour (the material colour is then
 * white); roughness and metallic are grey (glTF reads G and B of one
 * metallicRoughness texture: see packMetalRough).
 */
export function patternPixels(kind: MapKind, m: TextureMap, mat: Material): Uint8Array {
  const h = patternField(m.pattern!, m.seed ?? 1)
  const s = m.strength ?? 0.5
  const data = new Uint8Array(SIZE * SIZE * 4)
  const c1 = parseColor(mat.color)
  const c2 = m.color2 ? parseColor(m.color2) : (c1.map((x) => x * 0.55) as [number, number, number])
  const base = (kind === 'roughness' ? mat.roughness ?? 0.6 : mat.metalness ?? 0) as number
  for (let i = 0; i < SIZE * SIZE; i++) {
    const v = h[i]
    const o = i * 4
    data[o + 3] = 255
    switch (kind) {
      case 'albedo': {
        const t = v * s
        data[o] = Math.round((c1[0] + (c2[0] - c1[0]) * t) * 255)
        data[o + 1] = Math.round((c1[1] + (c2[1] - c1[1]) * t) * 255)
        data[o + 2] = Math.round((c1[2] + (c2[2] - c1[2]) * t) * 255)
        break
      }
      case 'roughness':
      case 'metallic': {
        const val = Math.max(0, Math.min(1, base + (v - 0.5) * s))
        data[o] = data[o + 1] = data[o + 2] = Math.round(val * 255)
        break
      }
      case 'ao': {
        const val = 1 - (1 - v) * s
        data[o] = data[o + 1] = data[o + 2] = Math.round(val * 255)
        break
      }
      case 'displacement':
        data[o] = data[o + 1] = data[o + 2] = Math.round(v * 255)
        break
      case 'normal': {
        const x = i % SIZE
        const y = (i / SIZE) | 0
        const at = (xx: number, yy: number) => h[((yy + SIZE) % SIZE) * SIZE + ((xx + SIZE) % SIZE)]
        const k = 6 * s
        const dx = (at(x + 1, y) - at(x - 1, y)) * k
        const dy = (at(x, y + 1) - at(x, y - 1)) * k
        const len = Math.hypot(dx, dy, 1)
        data[o] = Math.round(((-dx / len) * 0.5 + 0.5) * 255)
        data[o + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255)
        data[o + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255)
        break
      }
    }
  }
  return data
}
