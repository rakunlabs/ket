// Reading glTF binary (GLB) files: what Blender, game engines and 3D
// generators export. The geometry becomes one triangle mesh in Ket's frame
// (mm, Z up) for booleans, checks and placement; the file itself is kept, so
// a game export can carry its textures, skeleton and animations unchanged.
// Pure: no I/O.

import { readGLB, sceneRoots } from './gltf'

export interface GlbInfo {
  /** Every triangle of every mesh node, world-placed, in Ket's frame (mm, Z up). */
  positions: Float32Array
  triangles: Uint32Array
  meshes: number
  /** Triangles of the model (all meshes as placed). */
  triangle_count: number
  materials: string[]
  textures: number
  skins: number
  /** Animation names and their length, s. */
  animations: { name: string; seconds: number }[]
  /** Size of the model in metres as the file has it (glTF is metres, Y up). */
  size_m: [number, number, number]
}

type M4 = number[]

const IDENT: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function mul(a: M4, b: M4): M4 {
  // Column-major 4×4.
  const o = new Array(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]
  return o
}

function trs(n: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): M4 {
  if (n.matrix) return n.matrix
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = n.scale ?? [1, 1, 1]
  const [tx, ty, tz] = n.translation ?? [0, 0, 0]
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ]
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }

/** Reads a GLB's geometry and what it carries. Throws with what is wrong (and what to do). */
export function readGlbModel(bytes: Uint8Array, what = 'the GLB file'): GlbInfo {
  let json: any
  let bin: Uint8Array
  try {
    ;({ json, bin } = readGLB(bytes))
  } catch (e) {
    throw new Error(`${what} is not a GLB (glTF binary) file: ${(e as Error).message}; export it from Blender as glTF Binary (.glb)`)
  }
  if (json.extensionsRequired?.length) {
    const known = new Set(['KHR_materials_emissive_strength', 'KHR_texture_transform', 'KHR_materials_unlit'])
    const need = json.extensionsRequired.filter((x: string) => !known.has(x))
    if (need.includes('KHR_draco_mesh_compression') || need.includes('EXT_meshopt_compression'))
      throw new Error(`${what} uses compressed meshes (${need.join(', ')}); export it again without Draco / meshopt compression (Blender: glTF export, Data → Compression off)`)
  }
  if ((json.buffers ?? []).some((b: any, i: number) => i > 0 || b.uri !== undefined) || (json.bufferViews ?? []).some((v: any) => (v.buffer ?? 0) !== 0))
    throw new Error(`${what} keeps its data in other files or buffers (a .bin next to it); export it as glTF Binary (.glb) with everything embedded`)
  const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const getter = (type: number, normalized: boolean): ((o: number) => number) => {
    switch (type) {
      case 5126: return (o) => dv.getFloat32(o, true)
      case 5125: return (o) => dv.getUint32(o, true)
      case 5123: return normalized ? (o) => dv.getUint16(o, true) / 65535 : (o) => dv.getUint16(o, true)
      case 5121: return normalized ? (o) => dv.getUint8(o) / 255 : (o) => dv.getUint8(o)
      case 5122: return normalized ? (o) => Math.max(dv.getInt16(o, true) / 32767, -1) : (o) => dv.getInt16(o, true)
      case 5120: return normalized ? (o) => Math.max(dv.getInt8(o) / 127, -1) : (o) => dv.getInt8(o)
      default: throw new Error(`${what}: unknown component type ${type}`)
    }
  }
  /** An accessor's values as numbers (signed, normalised as the file says; sparse substitutions applied). */
  const read = (i: number): Float64Array => {
    const a = json.accessors[i]
    const per = COMPONENTS[a.type]
    const out = new Float64Array(per * a.count)
    const get = getter(a.componentType, !!a.normalized)
    if (a.bufferView !== undefined) {
      const v = json.bufferViews[a.bufferView]
      const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0)
      const size = SIZE[a.componentType]
      const step = v.byteStride || size * per
      if (off + (a.count - 1) * step + per * size > bin.byteLength) throw new Error(`${what}: accessor ${i} reads past the end of the data; the file is damaged, export it again`)
      for (let k = 0; k < a.count; k++) for (let c = 0; c < per; c++) out[k * per + c] = get(off + k * step + c * size)
    }
    if (a.sparse) {
      const { count, indices, values } = a.sparse
      const iv = json.bufferViews[indices.bufferView]
      const vv = json.bufferViews[values.bufferView]
      const gi = getter(indices.componentType, false)
      const isz = SIZE[indices.componentType]
      const vsz = SIZE[a.componentType]
      const io = (iv.byteOffset ?? 0) + (indices.byteOffset ?? 0)
      const vo = (vv.byteOffset ?? 0) + (values.byteOffset ?? 0)
      for (let k = 0; k < count; k++) {
        const t = gi(io + k * isz)
        for (let c = 0; c < per; c++) out[t * per + c] = get(vo + (k * per + c) * vsz)
      }
    }
    return out
  }
  const pos: number[] = []
  const tri: number[] = []
  let meshes = 0
  const roots = sceneRoots(json)
  const visit = (ni: number, parent: M4, depth: number) => {
    if (depth > 64) return
    const node = json.nodes[ni]
    const m = mul(parent, trs(node))
    // Collision helpers from Ket's own exports (and Unreal UCX_) are not the model.
    const isCollider = node.extras?.collider || /^UCX_|_collider\d*$|-colonly\d*$/.test(node.name ?? '')
    const isLowerLod = /_LOD[1-9]\d*$/.test(node.name ?? '')
    if (node.mesh !== undefined && !isCollider && !isLowerLod) {
      meshes++
      for (const p of json.meshes[node.mesh].primitives) {
        const mode = p.mode ?? 4
        if (mode < 4 || p.attributes.POSITION === undefined) continue
        const P = read(p.attributes.POSITION)
        const base = pos.length / 3
        for (let i = 0; i < P.length; i += 3) {
          const x = P[i], y = P[i + 1], z = P[i + 2]
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12]
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13]
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14]
          // glTF (m, Y up) → Ket (mm, Z up): (x, y, z) → (x, −z, y) × 1000.
          pos.push(wx * 1000, -wz * 1000, wy * 1000)
        }
        const I = p.indices !== undefined ? read(p.indices) : Float64Array.from({ length: P.length / 3 }, (_, i) => i)
        // A mirrored node (negative determinant) flips the winding.
        const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2])
        const push = (a: number, b: number, c: number) => {
          if (a === b || b === c || a === c) return
          if (det < 0) tri.push(base + a, base + c, base + b)
          else tri.push(base + a, base + b, base + c)
        }
        if (mode === 5) for (let i = 0; i + 2 < I.length; i++) i % 2 ? push(I[i + 1], I[i], I[i + 2]) : push(I[i], I[i + 1], I[i + 2])
        else if (mode === 6) for (let i = 1; i + 1 < I.length; i++) push(I[0], I[i], I[i + 1])
        else for (let i = 0; i + 2 < I.length; i += 3) push(I[i], I[i + 1], I[i + 2])
      }
    }
    for (const c of node.children ?? []) visit(c, m, depth + 1)
  }
  for (const r of roots) visit(r, IDENT, 0)
  if (!tri.length) throw new Error(`${what} has no triangle meshes (only points, lines or empty nodes)`)
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], pos[i + d])
      hi[d] = Math.max(hi[d], pos[i + d])
    }
  const animations = (json.animations ?? []).map((a: any, i: number) => {
    let end = 0
    for (const s of a.samplers ?? []) end = Math.max(end, json.accessors[s.input].max?.[0] ?? 0)
    return { name: a.name ?? `animation ${i + 1}`, seconds: Math.round(end * 100) / 100 }
  })
  return {
    positions: new Float32Array(pos),
    triangles: new Uint32Array(tri),
    meshes,
    triangle_count: tri.length / 3,
    materials: (json.materials ?? []).map((m: any, i: number) => m.name ?? `material ${i + 1}`),
    textures: (json.images ?? []).length,
    skins: (json.skins ?? []).length,
    animations,
    size_m: [0, 1, 2].map((d) => Math.round((hi[d] - lo[d])) / 1000) as [number, number, number],
  }
}

/** True when the bytes start like a GLB. */
export function isGlb(data: ArrayBuffer | Uint8Array): boolean {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data)
  return b.length >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46
}
