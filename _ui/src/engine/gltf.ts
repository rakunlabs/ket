// glTF 2.0 binary (GLB) writer for game engines (Unity, Unreal, Godot,
// three.js, Blender). Pure: it takes meshes, materials and a node tree and
// returns bytes. Units are metres and Y is up, as glTF says; the caller
// gives positions in Ket's frame (mm, Z up) and toGltfFrame converts.

import { parseColor } from './textures'

export interface GltfImage {
  /** PNG bytes. */
  png: Uint8Array
  name?: string
}

export interface GltfMaterial {
  name: string
  /** Linear-free sRGB 0..1 (glTF converts: baseColorFactor is linear, see below). */
  color: [number, number, number]
  opacity: number
  metalness: number
  roughness: number
  emissive?: number
  albedo?: number
  normal?: number
  metalRough?: number
  occlusion?: number
  /** Baked maps' report (resolution, coverage), kept in extras. */
  baked?: Record<string, unknown>
  /** Which UV set (0 or 1) each texture reads (default 0). */
  uvSet?: { albedo?: number; normal?: number; metalRough?: number; occlusion?: number }
  doubleSided?: boolean
}

export interface GltfPrimitive {
  /** Metres, Y up. */
  positions: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  /** A second UV set (TEXCOORD_1): the tiling pattern UVs when TEXCOORD_0 is a baked atlas. */
  uvs1?: Float32Array
  /** xyz + handedness w, for normal maps. */
  tangents?: Float32Array
  indices: Uint32Array
  material?: number
}

export interface GltfMesh {
  name: string
  primitives: GltfPrimitive[]
}

export interface GltfNode {
  name: string
  mesh?: number
  /** Metres, Y up. */
  translation?: [number, number, number]
  rotation?: [number, number, number, number]
  children?: number[]
  extras?: Record<string, unknown>
}

export interface GltfScene {
  nodes: GltfNode[]
  /** Root nodes. */
  roots: number[]
  meshes: GltfMesh[]
  materials: GltfMaterial[]
  images: GltfImage[]
  animations?: GltfAnimation[]
  extras?: Record<string, unknown>
}

export interface GltfAnimation {
  name: string
  channels: { node: number; path: 'rotation' | 'translation'; times: Float32Array; values: Float32Array }[]
}

/** Ket (mm, Z up) to glTF (m, Y up): (x, y, z) → (x, z, −y) / 1000. */
export function toGltfFrame(p: ArrayLike<number>, scale = 0.001): Float32Array {
  const out = new Float32Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    out[i] = p[i] * scale
    out[i + 1] = p[i + 2] * scale
    out[i + 2] = -p[i + 1] * scale
  }
  return out
}

/** A Ket quaternion (x, y, z, w about Z-up axes) in the glTF frame. */
export function quatToGltf(q: [number, number, number, number]): [number, number, number, number] {
  return [q[0], q[2], -q[1], q[3]]
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

export function gltfMaterialColor(c: string): [number, number, number] {
  return parseColor(c)
}

/** The GLB file. */
export function writeGLB(scene: GltfScene, generator = 'Ket'): Uint8Array {
  const chunks: Uint8Array[] = []
  let byteLength = 0
  const bufferViews: Record<string, unknown>[] = []
  const accessors: Record<string, unknown>[] = []
  const align4 = () => {
    const pad = (4 - (byteLength % 4)) % 4
    if (pad) {
      chunks.push(new Uint8Array(pad))
      byteLength += pad
    }
  }
  const view = (bytes: Uint8Array, target?: number): number => {
    align4()
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, ...(target ? { target } : {}) })
    chunks.push(bytes)
    byteLength += bytes.byteLength
    return bufferViews.length - 1
  }
  const asBytes = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  const accessor = (data: Float32Array | Uint32Array, type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', target?: number, minmax = false): number => {
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type]
    const acc: Record<string, unknown> = {
      bufferView: view(asBytes(data), target),
      componentType: data instanceof Float32Array ? 5126 : 5125,
      count: data.length / n,
      type,
    }
    if (minmax) {
      const lo = new Array(n).fill(Infinity)
      const hi = new Array(n).fill(-Infinity)
      for (let i = 0; i < data.length; i++) {
        lo[i % n] = Math.min(lo[i % n], data[i])
        hi[i % n] = Math.max(hi[i % n], data[i])
      }
      acc.min = lo
      acc.max = hi
    }
    accessors.push(acc)
    return accessors.length - 1
  }

  const meshes = scene.meshes.map((m) => ({
    name: m.name,
    primitives: m.primitives.map((p) => {
      const attributes: Record<string, number> = { POSITION: accessor(p.positions, 'VEC3', 34962, true) }
      if (p.normals) attributes.NORMAL = accessor(p.normals, 'VEC3', 34962)
      if (p.uvs) attributes.TEXCOORD_0 = accessor(p.uvs, 'VEC2', 34962)
      if (p.uvs1) attributes.TEXCOORD_1 = accessor(p.uvs1, 'VEC2', 34962)
      if (p.tangents) attributes.TANGENT = accessor(p.tangents, 'VEC4', 34962)
      return { attributes, indices: accessor(p.indices, 'SCALAR', 34963), mode: 4, ...(p.material !== undefined ? { material: p.material } : {}) }
    }),
  }))

  const images = scene.images.map((im) => ({ bufferView: view(im.png), mimeType: 'image/png', ...(im.name ? { name: im.name } : {}) }))
  const textures = scene.images.map((_, i) => ({ source: i, sampler: 0 }))
  const materials = scene.materials.map((m) => {
    const tex = (i: number | undefined, set?: number) => (i === undefined ? undefined : { index: i, ...(set ? { texCoord: set } : {}) })
    const pbr: Record<string, unknown> = {
      baseColorFactor: [...(m.albedo !== undefined ? [1, 1, 1] : m.color.map(srgbToLinear)), m.opacity],
      metallicFactor: m.metalRough !== undefined ? 1 : m.metalness,
      roughnessFactor: m.metalRough !== undefined ? 1 : m.roughness,
    }
    if (m.albedo !== undefined) pbr.baseColorTexture = tex(m.albedo, m.uvSet?.albedo)
    if (m.metalRough !== undefined) pbr.metallicRoughnessTexture = tex(m.metalRough, m.uvSet?.metalRough)
    const e = m.emissive ?? 0
    return {
      name: m.name,
      pbrMetallicRoughness: pbr,
      ...(m.normal !== undefined ? { normalTexture: tex(m.normal, m.uvSet?.normal) } : {}),
      ...(m.occlusion !== undefined ? { occlusionTexture: tex(m.occlusion, m.uvSet?.occlusion) } : {}),
      ...(e > 0 ? { emissiveFactor: m.color.map((c) => srgbToLinear(c) * e) } : {}),
      ...(m.opacity < 1 ? { alphaMode: 'BLEND' } : {}),
      ...(m.doubleSided ? { doubleSided: true } : {}),
      ...(m.baked ? { extras: { baked: m.baked } } : {}),
    }
  })

  const animations = (scene.animations ?? []).map((a) => {
    const samplers: Record<string, unknown>[] = []
    const channels = a.channels.map((c) => {
      samplers.push({ input: accessor(c.times, 'SCALAR', undefined, true), output: accessor(c.values, c.path === 'rotation' ? 'VEC4' : 'VEC3'), interpolation: 'LINEAR' })
      return { sampler: samplers.length - 1, target: { node: c.node, path: c.path } }
    })
    return { name: a.name, samplers, channels }
  })

  align4()
  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator },
    scene: 0,
    scenes: [{ nodes: scene.roots, ...(scene.extras ? { extras: scene.extras } : {}) }],
    nodes: scene.nodes.map((n) => ({
      name: n.name,
      ...(n.mesh !== undefined ? { mesh: n.mesh } : {}),
      ...(n.translation && n.translation.some((v) => v !== 0) ? { translation: n.translation } : {}),
      ...(n.rotation && !(n.rotation[0] === 0 && n.rotation[1] === 0 && n.rotation[2] === 0 && n.rotation[3] === 1) ? { rotation: n.rotation } : {}),
      ...(n.children?.length ? { children: n.children } : {}),
      ...(n.extras ? { extras: n.extras } : {}),
    })),
    meshes,
    ...(materials.length ? { materials } : {}),
    ...(images.length ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }] } : {}),
    ...(animations.length ? { animations } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4
  const jsonLen = jsonBytes.length + jsonPad
  const total = 12 + 8 + jsonLen + 8 + byteLength
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLen, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen)
  let o = 20 + jsonLen
  dv.setUint32(o, byteLength, true)
  dv.setUint32(o + 4, 0x004e4942, true)
  o += 8
  for (const c of chunks) {
    out.set(c, o)
    o += c.byteLength
  }
  return out
}

/**
 * Per-vertex tangents from positions, normals and UVs (accumulated per
 * triangle, orthogonalised against the normal, w = handedness), as glTF
 * needs for normal maps. Seams must already be split (one UV per vertex).
 */
export function computeTangents(pos: Float32Array, nor: Float32Array, uv: Float32Array, idx: Uint32Array): Float32Array {
  const n = pos.length / 3
  const t = new Float32Array(n * 3)
  const b = new Float32Array(n * 3)
  for (let i = 0; i < idx.length; i += 3) {
    const [i0, i1, i2] = [idx[i], idx[i + 1], idx[i + 2]]
    const e1 = [pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1], pos[i1 * 3 + 2] - pos[i0 * 3 + 2]]
    const e2 = [pos[i2 * 3] - pos[i0 * 3], pos[i2 * 3 + 1] - pos[i0 * 3 + 1], pos[i2 * 3 + 2] - pos[i0 * 3 + 2]]
    const du1 = uv[i1 * 2] - uv[i0 * 2]
    const dv1 = uv[i1 * 2 + 1] - uv[i0 * 2 + 1]
    const du2 = uv[i2 * 2] - uv[i0 * 2]
    const dv2 = uv[i2 * 2 + 1] - uv[i0 * 2 + 1]
    const det = du1 * dv2 - du2 * dv1
    if (Math.abs(det) < 1e-20) continue
    const r = 1 / det
    for (const v of [i0, i1, i2])
      for (let d = 0; d < 3; d++) {
        t[v * 3 + d] += (e1[d] * dv2 - e2[d] * dv1) * r
        b[v * 3 + d] += (e2[d] * du1 - e1[d] * du2) * r
      }
  }
  const out = new Float32Array(n * 4)
  for (let v = 0; v < n; v++) {
    const N = [nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]]
    let T = [t[v * 3], t[v * 3 + 1], t[v * 3 + 2]]
    const nd = N[0] * T[0] + N[1] * T[1] + N[2] * T[2]
    T = [T[0] - N[0] * nd, T[1] - N[1] * nd, T[2] - N[2] * nd]
    let l = Math.hypot(T[0], T[1], T[2])
    if (l < 1e-12) {
      // No UV gradient here: any unit vector across the normal.
      T = Math.abs(N[0]) < 0.9 ? [0, -N[2], N[1]] : [N[2], 0, -N[0]]
      l = Math.hypot(T[0], T[1], T[2]) || 1
    }
    const B = [b[v * 3], b[v * 3 + 1], b[v * 3 + 2]]
    const c = [N[1] * T[2] - N[2] * T[1], N[2] * T[0] - N[0] * T[2], N[0] * T[1] - N[1] * T[0]]
    out[v * 4] = T[0] / l
    out[v * 4 + 1] = T[1] / l
    out[v * 4 + 2] = T[2] / l
    out[v * 4 + 3] = c[0] * B[0] + c[1] * B[1] + c[2] * B[2] < 0 ? -1 : 1
  }
  return out
}

/** Reads a GLB back: its JSON and binary chunk (for tests and checks). */
export function readGLB(bytes: Uint8Array): { json: any; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file')
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)))
  if (bytes.byteLength < 28 + jsonLen) return { json, bin: new Uint8Array(0) }
  const binLen = dv.getUint32(20 + jsonLen, true)
  return { json, bin: bytes.subarray(28 + jsonLen, 28 + jsonLen + binLen) }
}

/** The root nodes of a glTF's scene; without scenes, the nodes no other node holds. */
export function sceneRoots(json: any): number[] {
  const scene = json.scenes?.[json.scene ?? 0]
  if (scene) return scene.nodes ?? []
  const held = new Set<number>((json.nodes ?? []).flatMap((n: any) => n.children ?? []))
  return (json.nodes ?? []).map((_: unknown, i: number) => i).filter((i: number) => !held.has(i))
}

/** A node placement for an included file: Ket pose (mm, Z up) as glTF TRS. */
export interface IncludePlacement {
  name: string
  translation: [number, number, number]
  rotation: [number, number, number, number]
  scale?: number
}

/**
 * Appends whole GLB files (models from Blender or a generator, with their
 * textures, skeletons and animations) to a GLB, each under a new root node
 * at its placement. Indices of everything they carry are shifted; their
 * binary data is appended. Extensions they use are kept.
 */
export function mergeGLB(base: Uint8Array, includes: { glb: Uint8Array; place: IncludePlacement }[]): Uint8Array {
  if (!includes.length) return base
  const { json, bin } = readGLB(base)
  const chunks: Uint8Array[] = [bin]
  let length = bin.byteLength
  const lists = ['accessors', 'bufferViews', 'meshes', 'materials', 'textures', 'images', 'samplers', 'skins', 'cameras', 'animations', 'nodes'] as const
  for (const l of lists) json[l] ??= []
  const used = new Set<string>(json.extensionsUsed ?? [])
  const required = new Set<string>(json.extensionsRequired ?? [])
  const rootExt: Record<string, any> = json.extensions ?? {}
  for (const inc of includes) {
    const { json: j, bin: b } = readGLB(inc.glb)
    if ((j.buffers ?? []).some((x: any, i: number) => i > 0 || x.uri !== undefined)) throw new Error(`${inc.place.name}: the GLB keeps data outside the file; export it as glTF Binary with everything embedded`)
    // Align the appended data to 4 bytes.
    const pad = (4 - (length % 4)) % 4
    if (pad) {
      chunks.push(new Uint8Array(pad))
      length += pad
    }
    const binOff = length
    chunks.push(b)
    length += b.byteLength
    const off = Object.fromEntries(lists.map((l) => [l, json[l].length])) as Record<(typeof lists)[number], number>
    const lightOff = rootExt.KHR_lights_punctual?.lights?.length ?? 0
    const variantOff = rootExt.KHR_materials_variants?.variants?.length ?? 0
    // Every textureInfo ({ index, texCoord }) anywhere in a material, extensions included.
    const shiftTextures = (o: any, key = ''): any => {
      if (Array.isArray(o)) return o.map((x) => shiftTextures(x))
      if (!o || typeof o !== 'object') return o
      const r: any = {}
      for (const [k2, v] of Object.entries(o)) r[k2] = shiftTextures(v, k2)
      if (/Texture$/.test(key) && typeof o.index === 'number') r.index = o.index + off.textures
      return r
    }
    for (const v of j.bufferViews ?? []) json.bufferViews.push({ ...v, buffer: 0, byteOffset: (v.byteOffset ?? 0) + binOff })
    for (const a of j.accessors ?? [])
      json.accessors.push({ ...a, ...(a.bufferView !== undefined ? { bufferView: a.bufferView + off.bufferViews } : {}), ...(a.sparse ? { sparse: { ...a.sparse, indices: { ...a.sparse.indices, bufferView: a.sparse.indices.bufferView + off.bufferViews }, values: { ...a.sparse.values, bufferView: a.sparse.values.bufferView + off.bufferViews } } } : {}) })
    for (const im of j.images ?? []) json.images.push({ ...im, ...(im.bufferView !== undefined ? { bufferView: im.bufferView + off.bufferViews } : {}) })
    for (const s of j.samplers ?? []) json.samplers.push(s)
    for (const t of j.textures ?? []) {
      // Image sources of texture extensions (KHR_texture_basisu, EXT_texture_webp, EXT_texture_avif).
      const ext = t.extensions && Object.fromEntries(Object.entries(t.extensions).map(([k2, v]: [string, any]) => [k2, v && typeof v.source === 'number' ? { ...v, source: v.source + off.images } : v]))
      json.textures.push({ ...t, ...(t.source !== undefined ? { source: t.source + off.images } : {}), ...(t.sampler !== undefined ? { sampler: t.sampler + off.samplers } : {}), ...(ext ? { extensions: ext } : {}) })
    }
    for (const m of j.materials ?? []) json.materials.push(shiftTextures(m))
    const attrs = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v + off.accessors]))
    for (const m of j.meshes ?? [])
      json.meshes.push({
        ...m,
        primitives: m.primitives.map((p: any) => ({
          ...p,
          attributes: attrs(p.attributes),
          ...(p.indices !== undefined ? { indices: p.indices + off.accessors } : {}),
          ...(p.material !== undefined ? { material: p.material + off.materials } : {}),
          ...(p.targets ? { targets: p.targets.map(attrs) } : {}),
          ...(p.extensions?.KHR_materials_variants
            ? { extensions: { ...p.extensions, KHR_materials_variants: { mappings: p.extensions.KHR_materials_variants.mappings.map((mp: any) => ({ ...mp, material: mp.material + off.materials, variants: mp.variants.map((v: number) => v + variantOff) })) } } }
            : {}),
        })),
      })
    for (const c of j.cameras ?? []) json.cameras.push(c)
    for (const s of j.skins ?? [])
      json.skins.push({ ...s, joints: s.joints.map((n: number) => n + off.nodes), ...(s.skeleton !== undefined ? { skeleton: s.skeleton + off.nodes } : {}), ...(s.inverseBindMatrices !== undefined ? { inverseBindMatrices: s.inverseBindMatrices + off.accessors } : {}) })
    for (const n of j.nodes ?? [])
      json.nodes.push({
        ...n,
        ...(n.children ? { children: n.children.map((c: number) => c + off.nodes) } : {}),
        ...(n.mesh !== undefined ? { mesh: n.mesh + off.meshes } : {}),
        ...(n.skin !== undefined ? { skin: n.skin + off.skins } : {}),
        ...(n.camera !== undefined ? { camera: n.camera + off.cameras } : {}),
        ...(n.extensions
          ? {
              extensions: {
                ...n.extensions,
                ...(n.extensions.KHR_lights_punctual ? { KHR_lights_punctual: { light: n.extensions.KHR_lights_punctual.light + lightOff } } : {}),
                ...(n.extensions.EXT_mesh_gpu_instancing ? { EXT_mesh_gpu_instancing: { ...n.extensions.EXT_mesh_gpu_instancing, attributes: attrs(n.extensions.EXT_mesh_gpu_instancing.attributes) } } : {}),
              },
            }
          : {}),
      })
    for (const a of j.animations ?? [])
      json.animations.push({
        ...a,
        name: a.name ? `${inc.place.name}:${a.name}` : inc.place.name,
        samplers: a.samplers.map((s: any) => ({ ...s, input: s.input + off.accessors, output: s.output + off.accessors })),
        channels: a.channels.map((c: any) => ({ ...c, target: { ...c.target, ...(c.target.node !== undefined ? { node: c.target.node + off.nodes } : {}) } })),
      })
    // Root-level extension lists the nodes and primitives point into.
    for (const [k2, list] of [['KHR_lights_punctual', 'lights'], ['KHR_materials_variants', 'variants']] as const) {
      const items = j.extensions?.[k2]?.[list]
      if (items?.length) (rootExt[k2] ??= { [list]: [] })[list].push(...items)
    }
    // A root for the file at its place in the scene (Ket's scale, then rotation, then translation: glTF's TRS).
    const roots = sceneRoots(j).map((n: number) => n + off.nodes)
    const k = inc.place.scale
    json.nodes.push({ name: inc.place.name, translation: inc.place.translation, rotation: inc.place.rotation, ...(k !== undefined && k !== 1 ? { scale: [k, k, k] } : {}), children: roots, extras: { ket_body: inc.place.name, source: 'imported glb' } })
    json.scenes[0].nodes.push(json.nodes.length - 1)
    for (const e of j.extensionsUsed ?? []) used.add(e)
    for (const e of j.extensionsRequired ?? []) required.add(e)
  }
  if (Object.keys(rootExt).length) json.extensions = rootExt
  for (const l of lists) if (!json[l].length) delete json[l]
  if (json.samplers === undefined && json.textures?.some((t: any) => t.sampler !== undefined)) json.samplers = []
  if (used.size) json.extensionsUsed = [...used]
  if (required.size) json.extensionsRequired = [...required]
  json.buffers = [{ byteLength: length }]
  const data = new Uint8Array(length)
  let o = 0
  for (const c of chunks) {
    data.set(c, o)
    o += c.byteLength
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4
  const jsonLen = jsonBytes.length + jsonPad
  const binPad = (4 - (length % 4)) % 4
  const total = 12 + 8 + jsonLen + 8 + length + binPad
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLen, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen)
  dv.setUint32(20 + jsonLen, length + binPad, true)
  dv.setUint32(24 + jsonLen, 0x004e4942, true)
  out.set(data, 28 + jsonLen)
  return out
}

/** What a GLB holds, read back from its bytes: nodes, boxes, materials, animations, and what is wrong with it. */
export function inspectGLB(glb: Uint8Array) {
  const { json, bin } = readGLB(glb)
  const problems: string[] = []
  const acc = (i: number): Float32Array | Uint32Array => {
    const a = json.accessors[i]
    const v = json.bufferViews[a.bufferView]
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as 'SCALAR'] * a.count
    if (v.byteOffset + n * 4 > bin.byteLength) {
      problems.push(`accessor ${i} reads past the end of the buffer`)
      return new Float32Array(0)
    }
    const off = bin.byteOffset + v.byteOffset
    const copy = bin.buffer.slice(off, off + n * 4) as ArrayBuffer
    return a.componentType === 5125 ? new Uint32Array(copy) : new Float32Array(copy)
  }
  const meshInfo = (mi: number) => {
    const m = json.meshes[mi]
    let tris = 0
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const p of m.primitives) {
      const pos = acc(p.attributes.POSITION) as Float32Array
      const idx = acc(p.indices) as Uint32Array
      const nv = pos.length / 3
      tris += idx.length / 3
      if (!idx.length) problems.push(`mesh ${m.name} is empty`)
      for (let i = 0; i < idx.length; i++)
        if (idx[i] >= nv) {
          problems.push(`mesh ${m.name}: index ${idx[i]} past its ${nv} vertices`)
          break
        }
      for (let i = 0; i < pos.length; i++) {
        if (!Number.isFinite(pos[i])) {
          problems.push(`mesh ${m.name}: a vertex is not a number`)
          break
        }
        lo[i % 3] = Math.min(lo[i % 3], pos[i])
        hi[i % 3] = Math.max(hi[i % 3], pos[i])
      }
      for (const set of ['TEXCOORD_0', 'TEXCOORD_1'])
        if (p.attributes[set] !== undefined) {
          const uv = acc(p.attributes[set])
          if (uv.length / 2 !== nv) problems.push(`mesh ${m.name}: ${set} count differs from vertex count`)
        }
      if (p.attributes.TANGENT !== undefined && acc(p.attributes.TANGENT).length / 4 !== nv) problems.push(`mesh ${m.name}: tangent count differs from vertex count`)
      if (p.attributes.NORMAL !== undefined && acc(p.attributes.NORMAL).length / 3 !== nv) problems.push(`mesh ${m.name}: normal count differs from vertex count`)
      // Every texture the material samples needs the UV set it names.
      const mat = p.material !== undefined ? json.materials?.[p.material] : undefined
      if (mat) {
        const pbr = mat.pbrMetallicRoughness ?? {}
        for (const [kind, t] of Object.entries({ base_color: pbr.baseColorTexture, metallic_roughness: pbr.metallicRoughnessTexture, normal: mat.normalTexture, occlusion: mat.occlusionTexture, emissive: mat.emissiveTexture }) as [string, any][])
          if (t && p.attributes[`TEXCOORD_${t.texCoord ?? 0}`] === undefined) problems.push(`mesh ${m.name}: material ${mat.name ?? p.material} samples its ${kind} texture with TEXCOORD_${t.texCoord ?? 0}, which the mesh does not have`)
      }
    }
    return { triangles: tris, box_m: [lo.map(r4), hi.map(r4)] }
  }
  const parent = new Map<number, number>()
  json.nodes.forEach((n: any, i: number) => (n.children ?? []).forEach((c: number) => parent.set(c, i)))
  const nodes = json.nodes.map((n: any, i: number) => ({
    name: n.name,
    ...(parent.has(i) ? { parent: json.nodes[parent.get(i)!].name } : {}),
    ...(n.translation ? { origin_m: n.translation.map(r4) } : {}),
    ...(n.mesh !== undefined ? meshInfo(n.mesh) : {}),
    ...(n.extras?.collider ? { collider: n.extras.collider } : {}),
    ...(n.extras?.joint ? { joint: n.extras.joint } : {}),
  }))
  const materials = (json.materials ?? []).map((m: any) => ({
    name: m.name,
    base_color: m.pbrMetallicRoughness?.baseColorFactor?.map(r4),
    metallic: m.pbrMetallicRoughness?.metallicFactor,
    roughness: m.pbrMetallicRoughness?.roughnessFactor,
    textures: [m.pbrMetallicRoughness?.baseColorTexture && 'base_color', m.pbrMetallicRoughness?.metallicRoughnessTexture && 'metallic_roughness', m.normalTexture && 'normal', m.occlusionTexture && 'occlusion'].filter(Boolean),
    ...(m.normalTexture && m.occlusionTexture ? { baked: m.normalTexture.texCoord === undefined && !!m.extras?.baked } : {}),
  }))
  for (const im of json.images ?? []) {
    const v = json.bufferViews[im.bufferView]
    const b = bin.subarray(v.byteOffset, v.byteOffset + 8)
    if (b[0] !== 0x89 || b[1] !== 0x50) problems.push(`image ${im.name} is not a PNG`)
  }
  const animations = (json.animations ?? []).map((a: any) => {
    const t = acc(a.samplers[0].input) as Float32Array
    return { name: a.name, channels: a.channels.length, seconds: r4(t[t.length - 1] ?? 0), keyframes: t.length }
  })
  return { nodes, roots: json.scenes[0].nodes.map((i: number) => json.nodes[i].name), materials, images: (json.images ?? []).length, animations, problems }
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4 || 0

// ── PNG ────────────────────────────────────────────────────────────────

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function adler(b: Uint8Array): number {
  let a = 1
  let s = 0
  for (let i = 0; i < b.length; i++) {
    a = (a + b[i]) % 65521
    s = (s + a) % 65521
  }
  return ((s << 16) | a) >>> 0
}

async function zlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    const s = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))
    return new Uint8Array(await new Response(s).arrayBuffer())
  }
  // Stored blocks: valid zlib, no compression.
  const blocks = Math.ceil(raw.length / 65535) || 1
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4)
  out[0] = 0x78
  out[1] = 0x01
  let o = 2
  for (let b = 0; b < blocks; b++) {
    const part = raw.subarray(b * 65535, Math.min(raw.length, (b + 1) * 65535))
    out[o++] = b === blocks - 1 ? 1 : 0
    out[o++] = part.length & 255
    out[o++] = part.length >> 8
    out[o++] = ~part.length & 255
    out[o++] = (~part.length >> 8) & 255
    out.set(part, o)
    o += part.length
  }
  const a = adler(raw)
  out[o++] = a >>> 24
  out[o++] = (a >>> 16) & 255
  out[o++] = (a >>> 8) & 255
  out[o++] = a & 255
  return out
}

/** RGBA pixels (w·h·4) as a PNG file. */
export async function encodePNG(rgba: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  const raw = new Uint8Array(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1)
  }
  return pngFile(raw, w, h, 8, 6)
}

/** Black-and-white pixels (1 bit each, set = white, rows padded to bytes) as a PNG that knows its print size. */
export async function encodePNG1(bits: Uint8Array, w: number, h: number, dpi: number): Promise<Uint8Array> {
  const stride = Math.ceil(w / 8)
  const raw = new Uint8Array(h * (stride + 1))
  for (let y = 0; y < h; y++) raw.set(bits.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  return pngFile(raw, w, h, 1, 0, dpi)
}

/** raw: the rows, each with its filter byte in front. */
async function pngFile(raw: Uint8Array, w: number, h: number, depth: number, colorType: number, dpi?: number): Promise<Uint8Array> {
  const idat = await zlib(raw)
  const chunk = (type: string, data: Uint8Array) => {
    const c = new Uint8Array(12 + data.length)
    const dv = new DataView(c.buffer)
    dv.setUint32(0, data.length)
    for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i)
    c.set(data, 8)
    dv.setUint32(8 + data.length, crc(c, 4, 8 + data.length))
    return c
  }
  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, w)
  dv.setUint32(4, h)
  ihdr[8] = depth
  ihdr[9] = colorType
  const phys: Uint8Array[] = []
  if (dpi) {
    const perMeter = Math.round(dpi / 0.0254)
    const p = new Uint8Array(9)
    new DataView(p.buffer).setUint32(0, perMeter)
    new DataView(p.buffer).setUint32(4, perMeter)
    p[8] = 1
    phys.push(chunk('pHYs', p))
  }
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...phys, chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
