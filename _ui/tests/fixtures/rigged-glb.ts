// A small GLB like Blender or a 3D generator exports: one textured,
// skinned box (two joints) with a looping animation, in metres and Y up.

import { encodePNG } from '../../src/engine/gltf'

export async function riggedGlb(): Promise<Uint8Array> {
  // A 0.2 × 1.0 × 0.2 m column standing on y = 0; vertices above y = 0.5 follow the upper joint.
  const pos: number[] = []
  const idx: number[] = []
  const joints: number[] = []
  const weights: number[] = []
  const uv: number[] = []
  const box = (y0: number, y1: number, j: number) => {
    const b = pos.length / 3
    for (let a = 0; a < 8; a++) {
      pos.push(a & 1 ? 0.1 : -0.1, a & 2 ? y1 : y0, a & 4 ? 0.1 : -0.1)
      joints.push(j, 0, 0, 0)
      weights.push(1, 0, 0, 0)
      uv.push(a & 1 ? 1 : 0, a & 2 ? 1 : 0)
    }
    // Outward winding (CCW seen from outside).
    for (const [a, bb, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) idx.push(b + a, b + c, b + bb, b + a, b + d, b + c)
  }
  box(0, 0.5, 0)
  box(0.5, 1, 1)
  // Inverse bind matrices: joint 0 at the origin, joint 1 at y = 0.5.
  const ibm = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.5, 0, 1]
  const times = [0, 0.5, 1]
  const s = Math.sin(Math.PI / 8)
  const rot = [0, 0, 0, 1, 0, 0, s, Math.cos(Math.PI / 8), 0, 0, 0, 1]
  const png = await encodePNG(new Uint8Array([200, 40, 40, 255, 40, 200, 40, 255, 40, 40, 200, 255, 220, 220, 40, 255]), 2, 2)

  const parts: Uint8Array[] = []
  const views: Record<string, unknown>[] = []
  let length = 0
  const add = (bytes: Uint8Array, target?: number) => {
    const pad = (4 - (length % 4)) % 4
    if (pad) {
      parts.push(new Uint8Array(pad))
      length += pad
    }
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...(target ? { target } : {}) })
    parts.push(bytes)
    length += bytes.byteLength
    return views.length - 1
  }
  const f32 = (a: number[]) => new Uint8Array(new Float32Array(a).buffer)
  const accessors: Record<string, unknown>[] = []
  const acc = (data: Uint8Array, componentType: number, count: number, type: string, extra: Record<string, unknown> = {}, target?: number) => {
    accessors.push({ bufferView: add(data, target), componentType, count, type, ...extra })
    return accessors.length - 1
  }
  const P = acc(f32(pos), 5126, pos.length / 3, 'VEC3', { min: [-0.1, 0, -0.1], max: [0.1, 1, 0.1] }, 34962)
  const UV = acc(f32(uv), 5126, uv.length / 2, 'VEC2', {}, 34962)
  const J = acc(new Uint8Array(joints), 5121, joints.length / 4, 'VEC4', {}, 34962)
  const W = acc(f32(weights), 5126, weights.length / 4, 'VEC4', {}, 34962)
  const I = acc(new Uint8Array(new Uint16Array(idx).buffer), 5123, idx.length, 'SCALAR', {}, 34963)
  const IBM = acc(f32(ibm), 5126, 2, 'MAT4')
  const T = acc(f32(times), 5126, 3, 'SCALAR', { min: [0], max: [1] })
  const R = acc(f32(rot), 5126, 3, 'VEC4')
  const img = add(png)
  const json = {
    asset: { version: '2.0', generator: 'test rig' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'character', children: [1, 3] },
      { name: 'hips', children: [2] },
      { name: 'chest', translation: [0, 0.5, 0] },
      { name: 'body', mesh: 0, skin: 0 },
    ],
    meshes: [{ name: 'body', primitives: [{ attributes: { POSITION: P, TEXCOORD_0: UV, JOINTS_0: J, WEIGHTS_0: W }, indices: I, material: 0 }] }],
    materials: [{ name: 'skin', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9728, minFilter: 9728 }],
    images: [{ bufferView: img, mimeType: 'image/png', name: 'skin' }],
    skins: [{ joints: [1, 2], inverseBindMatrices: IBM, skeleton: 1 }],
    animations: [{ name: 'wave', samplers: [{ input: T, output: R, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  }
  const bin = new Uint8Array(length + ((4 - (length % 4)) % 4))
  let o = 0
  for (const p of parts) {
    bin.set(p, o)
    o += p.byteLength
  }
  const jb = new TextEncoder().encode(JSON.stringify(json))
  const jl = jb.length + ((4 - (jb.length % 4)) % 4)
  const total = 28 + jl + bin.byteLength
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jl, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jb, 20)
  out.fill(0x20, 20 + jb.length, 20 + jl)
  dv.setUint32(20 + jl, bin.byteLength, true)
  dv.setUint32(24 + jl, 0x004e4942, true)
  out.set(bin, 28 + jl)
  return out
}

/** Packs glTF JSON and binary data into a GLB (for hand-made test files). */
export function packGlb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const bl = bin.byteLength + ((4 - (bin.byteLength % 4)) % 4)
  const jb = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, ...json, buffers: [{ byteLength: bl }] }))
  const jl = jb.length + ((4 - (jb.length % 4)) % 4)
  const total = 28 + jl + bl
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jl, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jb, 20)
  out.fill(0x20, 20 + jb.length, 20 + jl)
  dv.setUint32(20 + jl, bl, true)
  dv.setUint32(24 + jl, 0x004e4942, true)
  out.set(bin, 28 + jl)
  return out
}
