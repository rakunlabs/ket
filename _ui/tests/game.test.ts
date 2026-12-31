import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { encodePNG, inspectGLB, readGLB, toGltfFrame } from '../src/engine/gltf'
import { Kernel } from '../src/engine/kernel'

import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args }).doc
const q = async (doc: Doc, k: Kernel, cmd: string, args: unknown = {}) => {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never) as Promise<any>
}

/** A small prop: a crate (box) and a ball, with a wood material that has maps. */
function prop(): Doc {
  let doc = emptyDoc()
  doc = run(doc, 'box', { name: 'crate', size: [400, 400, 400] })
  doc = run(doc, 'sphere', { name: 'ball', r: 100, translate: [600, 0, 100] })
  doc = run(doc, 'set_material', { name: 'oak', preset: 'wood' })
  doc = run(doc, 'assign_material', { names: ['crate'], material: 'oak' })
  return doc
}

describe('game export (glTF)', () => {
  it('writes a valid GLB in metres with Y up', async () => {
    const r = await q(prop(), new Kernel(), 'inspect_game', { collision: 'none', textures: false })
    expect(r.problems).toEqual([])
    const crate = r.nodes.find((n: any) => n.name === 'crate')
    // 400 mm cube sitting on z = 0 → 0.4 m, its height along +Y; origin at the bottom centre.
    // At the world origin: glTF leaves a zero translation out.
    expect(crate.origin_m).toBeUndefined()
    expect(crate.box_m[1][1] - crate.box_m[0][1]).toBeCloseTo(0.4, 4)
    expect(crate.box_m[0][1]).toBeCloseTo(0, 4)
    const ball = r.nodes.find((n: any) => n.name === 'ball')
    // Ket x = 600 mm stays x; the node origin is at its bottom centre.
    expect(ball.origin_m[0]).toBeCloseTo(0.6, 3)
    expect(ball.box_m[1][1] - ball.box_m[0][1]).toBeCloseTo(0.2, 2)
    expect(toGltfFrame([0, 1000, 0])[2]).toBeCloseTo(-1, 9)
  }, 60_000)

  it('meets a triangle budget and adds LODs', async () => {
    const r = await q(prop(), new Kernel(), 'export_game', { names: ['ball'], max_triangles: 400, lods: [0.5, 0.2], collision: 'none' })
    const ball = r.bodies[0]
    expect(ball.triangles[0]).toBeLessThanOrEqual(400)
    expect(ball.triangles[1]).toBeLessThanOrEqual(200)
    expect(ball.triangles[2]).toBeLessThanOrEqual(80)
    expect(ball.tolerance_mm).toBeGreaterThan(0)
    // Simplification keeps the shape: volume within a few percent.
    expect(Math.abs(ball.volume_change_pct)).toBeLessThan(8)
    const back = await q(prop(), new Kernel(), 'inspect_game', { names: ['ball'], max_triangles: 400, lods: [0.5, 0.2], collision: 'none' })
    expect(back.nodes.map((n: any) => n.name)).toEqual(['ball_LOD0', 'ball_LOD1', 'ball_LOD2', 'ball'])
    expect(back.nodes.find((n: any) => n.name === 'ball_LOD1').parent).toBe('ball')
  }, 120_000)

  it('adds convex colliders named for the engine, and warns when a hull fills a hollow', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'cup_body', size: [60, 60, 40] })
    doc = run(doc, 'shell', { name: 'cup', target: 'cup_body', thickness: 3 })
    const r = await q(doc, new Kernel(), 'export_game', { names: ['cup'], naming: 'unreal', collision: 'hull' })
    expect(r.bodies[0].collision).toMatchObject({ kind: 'hull', hulls: 1 })
    expect(r.bodies[0].collision.triangles).toBeLessThanOrEqual(250)
    expect(r.warnings.join(' ')).toMatch(/cup: its collision hull is .*× its volume/)
    expect(r.warnings.join(' ')).toMatch(/use collision "boxes"/)
    const back = await q(doc, new Kernel(), 'inspect_game', { names: ['cup'], naming: 'unreal', collision: 'hull' })
    const col = back.nodes.find((n: any) => n.collider)
    expect(col.name).toBe('UCX_cup_00')
    expect(col.parent).toBe('cup')
  }, 120_000)

  it('bakes procedural maps into PNG textures with UVs', async () => {
    const r = await q(prop(), new Kernel(), 'inspect_game', { names: ['crate'], collision: 'none' })
    expect(r.problems).toEqual([])
    expect(r.images).toBeGreaterThan(0)
    const oak = r.materials.find((m: any) => m.name === 'oak')
    expect(oak.textures.length).toBeGreaterThan(0)
    // A 1×1 PNG reads back with the PNG signature.
    const png = await encodePNG(new Uint8Array([255, 0, 0, 255]), 1, 1)
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
  }, 60_000)

  it('puts a moving body’s origin on its joint and bakes the motion', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'swing', expr: 0 }] })
    // A door 800 wide, hinge along Z at x = 0.
    doc = run(doc, 'box', { name: 'door', size: [800, 40, 2000], center: [false, true, false] })
    doc = run(doc, 'set_motion', { drive: { param: 'swing', speed: 45, mode: 'bounce', range: [0, 90] }, joints: [{ body: 'door', kind: 'rotate', axis: [0, 0, 1], origin: [0, 0, 0] }] })
    const r = await q(doc, new Kernel(), 'export_game', { animate: 2, fps: 10, collision: 'none' })
    expect(r.bodies[0].pivot_mm[0]).toBeCloseTo(0, 6)
    expect(r.animation).toMatchObject({ seconds: 2, keyframes: 21, nodes: 1, param: 'swing' })
    const back = await q(doc, new Kernel(), 'inspect_game', { animate: 2, fps: 10, collision: 'none' })
    const door = back.nodes.find((n: any) => n.name === 'door')
    // The mesh spans x 0..0.8 m from its origin on the hinge.
    expect(door.box_m[0][0]).toBeCloseTo(0, 4)
    expect(door.box_m[1][0]).toBeCloseTo(0.8, 4)
    expect(door.joint.type).toBe('revolute')
    expect(back.animations[0]).toMatchObject({ channels: 2, seconds: 2, keyframes: 21 })
    expect(back.problems).toEqual([])
  }, 120_000)

  it('fits boxes to a body of straight parts, a hull to a round one (auto)', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'game_asset', { kind: 'table', prefix: 't' })
    doc = run(doc, 'sphere', { name: 'ball', r: 100, translate: [2000, 0, 100] })
    const r = await q(doc, new Kernel(), 'export_game')
    const table = r.bodies.find((b: any) => b.name === 't_table')
    // A top and four legs: a dozen boxes at most, filling the table (not its space underneath).
    expect(table.collision.kind).toBe('boxes')
    expect(table.collision.hulls).toBeLessThanOrEqual(12)
    expect(table.collision.fill_pct).toBeGreaterThan(97)
    expect(table.collision.fill_pct).toBeLessThan(103)
    expect(r.bodies.find((b: any) => b.name === 'ball').collision.kind).toBe('hull')
    expect(r.warnings ?? []).toEqual([])
  }, 120_000)

  it('keeps colliders light even for a smooth body', async () => {
    const r = await q(prop(), new Kernel(), 'export_game', { names: ['ball'] })
    // The full ball has thousands of triangles; its collider stays under the engines' hull limit.
    expect(r.bodies[0].triangles[0]).toBeGreaterThan(5000)
    expect(r.bodies[0].collision.triangles).toBeLessThanOrEqual(250)
  }, 60_000)

  it('says what is wrong with bad arguments', async () => {
    await expect(q(prop(), new Kernel(), 'export_game', { names: ['nope'] })).rejects.toThrow(/nope is not a visible body; bodies are: crate, ball/)
    await expect(q(prop(), new Kernel(), 'export_game', { lods: [0.2, 0.5] })).rejects.toThrow(/lods must go down/)
  }, 60_000)

  it('reads its own files back', async () => {
    const k = new Kernel()
    const doc = prop()
    await k.build(doc)
    const r = await k.game({ names: ['crate', 'ball'], collision: 'hull' })
    const { json } = readGLB(r.glb)
    expect(json.asset.version).toBe('2.0')
    expect(inspectGLB(r.glb).problems).toEqual([])
  }, 60_000)

  it('builds every game kit without errors, with its moving parts', async () => {
    for (const kind of ['car', 'house', 'table', 'chair', 'crate', 'barrel']) {
      const doc = run(emptyDoc(), 'game_asset', { kind, prefix: 'a' })
      const k = new Kernel()
      const b = await k.build(doc)
      expect(b.features.filter((f: any) => f.error).map((f: any) => `${kind} ${f.name}: ${f.error}`)).toEqual([])
      const r = await q(doc, k, 'inspect_game', { max_triangles: 3000 })
      expect(r.problems, kind).toEqual([])
    }
    // A parameter drives the asset: a longer car is longer.
    const long = run(emptyDoc(), 'game_asset', { kind: 'car', prefix: 'car', params: { length: 5000 } })
    const m = await q(long, new Kernel(), 'measure', { name: 'car_body' })
    expect(Math.abs(m.size[0] - 5000)).toBeLessThan(10)
    const plan = await q(long, new Kernel(), 'get_motion')
    expect(plan.moves.map((x: any) => x.body).sort()).toEqual(['car_wheel_fl', 'car_wheel_fr', 'car_wheel_rl', 'car_wheel_rr'])
  }, 300_000)

  it('says what to do with a wrong kit parameter or a taken prefix', () => {
    expect(() => run(emptyDoc(), 'game_asset', { kind: 'car', prefix: 'c', params: { wheels: 6 } })).toThrow(/car has no parameter wheels; its parameters are: length/)
    const doc = run(emptyDoc(), 'game_asset', { kind: 'crate', prefix: 'c' })
    expect(() => run(doc, 'game_asset', { kind: 'crate', prefix: 'c' })).toThrow(/already exist.*give another prefix/)
  })

  it('bevels sharp edges, and halves the radius where a part is too thin', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'slab', size: [100, 100, 6] })
    const r = await q(doc, new Kernel(), 'export_game', { bevel: 5, collision: 'none' })
    // 5 mm does not fit a 6 mm slab's edges twice over; a smaller radius does.
    expect(r.bodies[0].bevel).toMatch(/^(2.5|1.25) mm \(5 mm was too large/)
    expect(r.bodies[0].triangles[0]).toBeGreaterThan(12)
  }, 60_000)

  it('bakes a normal map and AO from the detailed model onto a low-poly mesh', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'cube_raw', size: [200, 200, 200] })
    doc = run(doc, 'fillet', { name: 'cube', target: 'cube_raw', r: 40 })
    const r = await q(doc, new Kernel(), 'export_game', { max_triangles: 12, bake: 256, collision: 'none' })
    const cube = r.bodies[0]
    expect(cube.triangles[0]).toBe(12)
    // Six faces, six charts; the rounded detail is found for every texel.
    expect(cube.baked).toMatchObject({ resolution: 256, charts: 6 })
    expect(cube.baked.matched_pct).toBeGreaterThan(95)
    const back = await q(doc, new Kernel(), 'inspect_game', { max_triangles: 12, bake: 256, collision: 'none' })
    expect(back.problems).toEqual([])
    expect(back.materials).toHaveLength(1)
    expect(back.materials[0].textures).toEqual(['normal', 'occlusion'])
  }, 120_000)

  it('bakes with LODs: lower levels keep their own material (no maps without UVs)', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'cube_raw', size: [200, 200, 200] })
    doc = run(doc, 'fillet', { name: 'cube', target: 'cube_raw', r: 40 })
    const args = { max_triangles: 200, lods: [0.5], bake: 256, collision: 'none' }
    const back = await q(doc, new Kernel(), 'inspect_game', args)
    expect(back.problems).toEqual([])
    expect(back.materials).toHaveLength(2)
  }, 120_000)

  it('never simplifies a body away to meet a budget', async () => {
    const doc = run(emptyDoc(), 'game_asset', { kind: 'car', prefix: 'car' })
    const r = await q(doc, new Kernel(), 'export_game', { names: ['car_body'], max_triangles: 12, collision: 'hull' })
    const body = r.bodies[0]
    expect(body.triangles[0]).toBeGreaterThan(3)
    expect(Math.abs(body.volume_change_pct)).toBeLessThanOrEqual(50)
    expect(r.warnings.join(' ')).toMatch(/over max_triangles 12/)
    expect(body.collision.hulls).toBe(1)
  }, 120_000)

  it('starts an animation where the body is (exact pivot), and warns when a loop jumps', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'swing', expr: 0 }] })
    doc = run(doc, 'box', { name: 'door', size: [800, 40, 2000], center: [false, true, false], translate: [12345, 6789, 0] })
    doc = run(doc, 'set_motion', { drive: { param: 'swing', speed: 45, mode: 'bounce', range: [0, 90] }, joints: [{ body: 'door', kind: 'rotate', axis: [0, 0, 1], origin: [12345, 6789, 0] }] })
    const out = await q(doc, new Kernel(), 'export_game', { animate: 1, fps: 10, collision: 'none' })
    expect(out.warnings.join(' ')).toMatch(/played as a loop it jumps/)
    // Bounce 0..90 at 45/s comes back to 0 after 4 s; the first key is where the door is built.
    const back = await q(doc, new Kernel(), 'export_game', { animate: 4, fps: 10, collision: 'none' })
    expect(back.warnings ?? []).toEqual([])
    const k = new Kernel()
    k.build(doc)
    const { json, bin } = readGLB((await k.game({ names: ['door'], collision: 'none', animate: 4, fps: 10 })).glb)
    const node = json.nodes.find((n: any) => n.name === 'door')
    const ch = json.animations[0].channels.find((c: any) => c.target.path === 'translation')
    const a = json.accessors[json.animations[0].samplers[ch.sampler].output]
    const v = json.bufferViews[a.bufferView]
    const first = new Float32Array(bin.buffer.slice(bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0), bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0) + 12))
    for (let d = 0; d < 3; d++) expect(first[d]).toBeCloseTo(node.translation[d], 5)
  }, 120_000)

  it('names nodes once: the body node, its mesh and its colliders', async () => {
    for (const naming of ['unity', 'godot', 'unreal']) {
      const back = await q(prop(), new Kernel(), 'inspect_game', { naming })
      const names = back.nodes.map((n: any) => n.name)
      expect(new Set(names).size).toBe(names.length)
      expect(names).toContain('crate')
      if (naming === 'godot') expect(names.some((n: string) => n.endsWith('-convcolonly'))).toBe(true)
    }
  }, 120_000)

  it('splits a cylindrical texture at its seam (no triangle stretched around)', async () => {
    let doc = run(emptyDoc(), 'cylinder', { name: 'barrel', r: 200, h: 600, translate: [3000, 0, 0] })
    doc = run(doc, 'set_material', { name: 'staves', preset: 'wood', uv: { projection: 'cylindrical', axis: 'Z', scale: 50 } })
    doc = run(doc, 'assign_material', { names: ['barrel'], material: 'staves' })
    const k = new Kernel()
    k.build(doc)
    const { json, bin } = readGLB((await k.game({ names: ['barrel'], collision: 'none' })).glb)
    const prim = json.meshes.find((m: any) => m.name === 'barrel').primitives[0]
    const view = (i: number) => {
      const a = json.accessors[i]
      const v = json.bufferViews[a.bufferView]
      return a.componentType === 5126 ? new Float32Array(bin.buffer.slice(bin.byteOffset + (v.byteOffset ?? 0), bin.byteOffset + (v.byteOffset ?? 0) + v.byteLength)) : new Uint32Array(bin.buffer.slice(bin.byteOffset + (v.byteOffset ?? 0), bin.byteOffset + (v.byteOffset ?? 0) + v.byteLength))
    }
    const uv = view(prim.attributes.TEXCOORD_0)
    const pos = view(prim.attributes.POSITION)
    // Side triangles only (glTF: metres, Y up): a cap lies at one height, and the projection does not fit it anyway.
    const flat = (t: number) => [1, 2].every((k2) => Math.abs(pos[idx[t + k2] * 3 + 1] - pos[idx[t] * 3 + 1]) < 1e-6)
    const idx = json.accessors[prim.indices].componentType === 5125 ? view(prim.indices) : Uint16Array.from(new Uint16Array(bin.buffer.slice(bin.byteOffset + json.bufferViews[json.accessors[prim.indices].bufferView].byteOffset, bin.byteOffset + json.bufferViews[json.accessors[prim.indices].bufferView].byteOffset + json.bufferViews[json.accessors[prim.indices].bufferView].byteLength)))
    // The circumference is 2π·200/50 ≈ 25 texture tiles: no triangle spans more than one.
    let widest = 0
    for (let t = 0; t < idx.length; t += 3) {
      if (flat(t)) continue
      const us = [0, 1, 2].map((k2) => uv[idx[t + k2] * 2])
      const w = Math.max(...us) - Math.min(...us)
      widest = Math.max(widest, w)
    }
    expect(widest).toBeLessThan(2)
  }, 120_000)

  it('meshes a building-sized round body as fine as its size needs', async () => {
    const doc = run(emptyDoc(), 'revolve', { name: 'tower', plane: 'XZ', axis: 'Z', profile: { kind: 'polygon', points: [[0, 0], [2300, 0], [1500, 9000], [0, 9000]] } })
    const full = await q(doc, new Kernel(), 'export_game', { collision: 'none' })
    expect(full.bodies[0].triangles[0]).toBeLessThan(20_000)
    const r = await q(doc, new Kernel(), 'export_game', { max_triangles: 600, collision: 'hull' })
    expect(r.bodies[0].triangles[0]).toBeLessThanOrEqual(600)
    expect(Math.abs(r.bodies[0].volume_change_pct)).toBeLessThan(3)
  }, 60_000)

  it('says when a feature has the name of a PCB body, and keeps old projects replayable', () => {
    // Without a PCB the names are free (old projects replay as they were).
    let doc = run(emptyDoc(), 'box', { name: 'board', size: [10, 10, 1] })
    doc = run(doc, 'box', { name: 'part_a', size: [1, 1, 1] })
    let r = new Kernel().build(doc)
    expect(r.ok).toBe(true)
    expect(r.bodies.sort()).toEqual(['board', 'part_a'])
    // With a board, the clash is an error that says how to fix it.
    doc = run(doc, 'set_board', { outline: { rect: { w: 40, h: 25 } } })
    r = new Kernel().build(doc)
    expect(r.ok).toBe(false)
    expect(r.features.find((f) => f.name === 'board' && !f.ok)?.error).toMatch(/rename_feature.*base_board/)
    doc = run(doc, 'rename_feature', { name: 'board', to: 'base_board' })
    r = new Kernel().build(doc)
    expect(r.ok).toBe(true)
    expect(r.bodies).toContain('base_board')
  })
})
