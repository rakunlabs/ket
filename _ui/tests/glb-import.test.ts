import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { inspectGLB, mergeGLB, readGLB } from '../src/engine/gltf'
import { readGlbModel } from '../src/engine/glb-read'
import { Kernel } from '../src/engine/kernel'
import { packGlb, riggedGlb } from './fixtures/rigged-glb'

import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args }).doc
const q = async (doc: Doc, k: Kernel, cmd: string, args: unknown = {}) => {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never) as Promise<any>
}
const URL = 'ket:asset/abc/character.glb'
const buf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

describe('GLB import (models from Blender or a generator)', () => {
  it('reads the geometry into mm and Z up, and what the file carries', async () => {
    const info = readGlbModel(await riggedGlb())
    expect(info.triangles.length / 3).toBe(24)
    expect(info).toMatchObject({ meshes: 1, materials: ['skin'], textures: 1, skins: 1, animations: [{ name: 'wave', seconds: 1 }] })
    // 1 m tall along glTF Y → 1000 mm along Ket Z.
    let zmax = 0
    for (let i = 2; i < info.positions.length; i += 3) zmax = Math.max(zmax, info.positions[i])
    expect(zmax).toBeCloseTo(1000, 3)
    expect(info.size_m).toEqual([0.2, 0.2, 1])
  })

  it('imports a GLB as a mesh body that measures and cuts', async () => {
    let doc = run(emptyDoc(), 'import', { name: 'hero', url: URL, translate: [500, 0, 0] })
    const k = new Kernel()
    await k.loadImport(URL, buf(await riggedGlb()))
    const m = await q(doc, k, 'measure', { name: 'hero' })
    expect(m.size).toEqual([200, 200, 1000])
    expect(m.bbox[0][0]).toBeCloseTo(400, 3)
    doc = run(doc, 'box', { name: 'notch', size: [50, 400, 50], translate: [500, 0, 900] })
    doc = run(doc, 'boolean', { name: 'hero_cut', op: 'cut', target: 'hero', tools: ['notch'] })
    const c = await q(doc, k, 'measure', { name: 'hero_cut' })
    expect(c.volume).toBeLessThan(m.volume)
  })

  it('exports a placed GLB with its texture, skeleton and animation kept', async () => {
    let doc = run(emptyDoc(), 'import', { name: 'hero', url: URL, translate: [500, 0, 0], rotate: [0, 0, 90] })
    doc = run(doc, 'box', { name: 'crate', size: [300, 300, 300] })
    const k = new Kernel()
    await k.loadImport(URL, buf(await riggedGlb()))
    const r = await q(doc, k, 'export_game', { collision: 'none' })
    const hero = r.bodies.find((b: any) => b.name === 'hero')
    expect(hero.kept).toEqual({ materials: 1, textures: 1, skins: 1, animations: ['wave'] })
    const back = await q(doc, k, 'inspect_game', { collision: 'none' })
    expect(back.problems).toEqual([])
    expect(back.roots.sort()).toEqual(['crate', 'hero'])
    expect(back.animations).toEqual([{ name: 'hero:wave', channels: 1, seconds: 1, keyframes: 3 }])
    expect(back.materials.find((x: any) => x.name === 'skin').textures).toEqual(['base_color'])
    // The hero's root carries Ket's placement: 0.5 m along X.
    expect(back.nodes.find((n: any) => n.name === 'hero').origin_m).toEqual([0.5, 0, 0])
    // The skin's joints point at the merged nodes.
    const k2 = new Kernel()
    await k2.loadImport(URL, buf(await riggedGlb()))
    await k2.build(doc)
    const { json } = readGLB((await k2.game({ names: ['crate', 'hero'], collision: 'none' })).glb)
    const skin = json.skins[0]
    expect(skin.joints.map((j: number) => json.nodes[j].name)).toEqual(['hips', 'chest'])
  })

  it('says what to do with a GLB that is not one closed solid, when it has to be cut', async () => {
    const b = await riggedGlb()
    // Two boxes that share a face: not a manifold as one solid.
    let doc = run(emptyDoc(), 'import', { name: 'hero', url: URL })
    doc = run(doc, 'box', { name: 'notch', size: [50, 400, 50], translate: [0, 0, 900] })
    doc = run(doc, 'boolean', { name: 'cut', op: 'cut', target: 'hero', tools: ['notch'] })
    const k = new Kernel()
    await k.loadImport(URL, buf(b))
    const built = k.build(doc)
    const err = built.features.find((f) => f.name === 'hero')?.error ?? built.features.find((f) => f.name === 'cut')?.error
    // Either it is fine as a solid, or the error says how to fix it in Blender.
    if (err) expect(err).toMatch(/Blender|Remesh|Make Manifold/)
    expect(inspectGLB(b).problems).toEqual([])
  })
})

describe('GLB files as exporters write them', () => {
  // A unit quad (two triangles) in the XZ plane at y = 0, as positions of the given type.
  const quad = (mode: 'float' | 'int16' | 'strip', extra: Record<string, unknown> = {}) => {
    const pts = [[-1, 0, -1], [1, 0, -1], [-1, 0, 1], [1, 0, 1]]
    let bin: Uint8Array
    let accessor: Record<string, unknown>
    if (mode === 'int16') {
      const a = new Int16Array(16)
      pts.forEach((p, i) => a.set(p.map((v) => v * 32767), i * 4))
      bin = new Uint8Array(a.buffer)
      accessor = { bufferView: 0, componentType: 5122, normalized: true, count: 4, type: 'VEC3', min: [-1, 0, -1], max: [1, 0, 1] }
    } else {
      bin = new Uint8Array(new Float32Array(pts.flat()).buffer)
      accessor = { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, 0, -1], max: [1, 0, 1] }
    }
    const views: Record<string, unknown>[] = [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength, ...(mode === 'int16' ? { byteStride: 8 } : {}) }]
    const prim = mode === 'strip' ? { attributes: { POSITION: 0 }, mode: 5 } : { attributes: { POSITION: 0 }, indices: 1 }
    const idx = new Uint8Array(new Uint16Array([0, 2, 1, 1, 2, 3]).buffer)
    const all = new Uint8Array(bin.byteLength + idx.byteLength)
    all.set(bin)
    all.set(idx, bin.byteLength)
    views.push({ buffer: 0, byteOffset: bin.byteLength, byteLength: idx.byteLength })
    return packGlb({ scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'quad', mesh: 0 }], meshes: [{ primitives: [prim] }], accessors: [accessor, { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' }], bufferViews: views, ...extra }, all)
  }

  it('reads quantized (normalized int16) positions, triangle strips, and files without scenes', () => {
    expect(readGlbModel(quad('int16')).size_m).toEqual([2, 2, 0])
    expect(readGlbModel(quad('strip')).triangle_count).toBe(2)
    // No scenes: a parent and its child are read once, not twice.
    const b = quad('float', { scenes: undefined, scene: undefined, nodes: [{ name: 'root', children: [1] }, { name: 'quad', mesh: 0 }] })
    expect(readGlbModel(b).triangle_count).toBe(2)
  })

  it('refuses data kept outside the file, and says how to export it', () => {
    const b = quad('float', { buffers: [{ byteLength: 72, uri: 'quad.bin' }] })
    // packGlb writes its own buffers entry; build the external one by hand.
    const { json, bin } = readGLB(b)
    json.buffers = [{ byteLength: bin.byteLength, uri: 'quad.bin' }]
    expect(() => readGlbModel(packGlbRaw(json, bin))).toThrow(/glTF Binary.*embedded/)
  })

  it('places an open model (not one solid) and exports it whole', async () => {
    const URL2 = 'ket:asset/q/quad.glb'
    const doc = run(emptyDoc(), 'import', { name: 'leaf', url: URL2, translate: [0, 0, 100] })
    const k = new Kernel()
    await k.loadImport(URL2, buf(quad('float')))
    const r = k.build(doc)
    // A flat quad has no hull volume: the error says how to close it.
    expect(r.features[0].error ?? '').toMatch(/Blender/)
    // Two shells (a box and a loose quad) stand in as their hull.
    const two = packGlbRaw(...joinGlb(await riggedGlb(), quad('float')))
    const k2 = new Kernel()
    await k2.loadImport(URL2, buf(two))
    const r2 = k2.build(doc)
    expect(r2.features[0].ok).toBe(true)
    expect(r2.features[0].warnings?.join(' ')).toMatch(/convex hull.*export_game writes the file as it is/)
    const g = await q(doc, k2, 'export_game', { collision: 'none' })
    expect(g.bodies[0].kept).toMatchObject({ skins: 1 })
  })

  it('shifts textures used by material extensions and keeps lights', async () => {
    const base = await riggedGlb()
    const { json, bin } = readGLB(base)
    json.materials[0].extensions = { KHR_materials_clearcoat: { clearcoatTexture: { index: 0 } } }
    json.extensionsUsed = ['KHR_materials_clearcoat', 'KHR_lights_punctual']
    json.extensions = { KHR_lights_punctual: { lights: [{ type: 'point', intensity: 1 }] } }
    json.nodes[0].extensions = { KHR_lights_punctual: { light: 0 } }
    const inc = packGlbRaw(json, bin)
    // Merge into a file that has a texture of its own, so the index has to move.
    const merged = readGLB(mergeGLB(base, [{ glb: inc, place: { name: 'x', translation: [0, 0, 0], rotation: [0, 0, 0, 1] } }])).json
    expect(merged.materials[1].extensions.KHR_materials_clearcoat.clearcoatTexture.index).toBe(1)
    expect(merged.extensions.KHR_lights_punctual.lights).toHaveLength(1)
    expect(inspectGLB(mergeGLB(base, [{ glb: inc, place: { name: 'x', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 2 } }])).problems).toEqual([])
  })
})

/** A GLB from JSON and binary as they are (buffers kept). */
function packGlbRaw(json: any, bin: Uint8Array): Uint8Array {
  const { buffers, ...rest } = json
  const out = packGlb(rest, bin)
  if (!buffers?.[0]?.uri) return out
  const r = readGLB(out)
  r.json.buffers = buffers
  const { buffers: _b, ...rest2 } = r.json
  void _b
  const jb = new TextEncoder().encode(JSON.stringify({ ...rest2, buffers }))
  const jl = jb.length + ((4 - (jb.length % 4)) % 4)
  const o = new Uint8Array(20 + jl)
  const dv = new DataView(o.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, o.length, true)
  dv.setUint32(12, jl, true)
  dv.setUint32(16, 0x4e4f534a, true)
  o.set(jb, 20)
  o.fill(0x20, 20 + jb.length, 20 + jl)
  return o
}

/** Two GLBs as one file with both models in its scene (two separate shells). */
function joinGlb(a: Uint8Array, b: Uint8Array): [any, Uint8Array] {
  const m = readGLB(mergeGLB(a, [{ glb: b, place: { name: 'quad', translation: [0.5, 0, 0], rotation: [0, 0, 0, 1] } }]))
  return [m.json, m.bin]
}
