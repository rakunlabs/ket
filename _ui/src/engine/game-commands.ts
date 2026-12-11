// export_game: bodies as a glTF 2.0 binary (GLB) for game engines (Unity,
// Unreal, Godot, three.js, Blender): triangle budgets, LODs, collision
// hulls, baked textures, pivots on joints and the motion as an animation.

import { z } from 'zod'

import { requireHealthyHistory } from './operations'
import { define } from './registry'
import { featureRef } from './schema'
import { inspectGLB } from './gltf'

const isHelper = (n: string) => n === 'board' || n.startsWith('part_') || /_(tool|cut)$/.test(n)

define({
  name: 'export_game',
  group: 'query',
  kind: 'query',
  description:
    'Export bodies as a game asset: one GLB (glTF 2.0 binary) for Unity, Unreal, Godot, three.js or Blender, downloaded in the browser. Metres and Y up, as engines expect. Each body is a node named as in Ket, with its origin on its joint when it moves (a door on its hinge, a wheel on its hub), so the engine can turn it. max_triangles sets a budget per body (the mesh is simplified to the largest surface error that fits, reported as tolerance_mm); lods adds lower levels as fractions (e.g. [0.5, 0.2]) as <body>_LOD0, _LOD1...; collision adds collider meshes, by default boxes for a body of straight parts (a table, walls) or one convex hull for a round one (<body>_collider, UCX_<body>_00 for unreal, <body>-colonly for godot boxes, <body>-convcolonly for godot hulls); materials go as PBR (colour, metalness, roughness, emissive, opacity) and their procedural maps are baked to PNG textures with UVs; animate bakes Play (gears, joints, mates) into an animation of that many seconds (it loops cleanly when that is a whole number of motion cycles; a warning says when it is not). Read the answer: triangles per level, tolerance_mm, volume_change_pct, the collision hulls and warnings (a hull much bigger than the body means hollows are filled). Check the file with inspect_game.',
  args: z.object({
    names: z.array(featureRef).optional().describe('Bodies (default every visible body except board parts and *_tool / *_cut helpers)'),
    max_triangles: z.number().int().min(12).optional().describe('Triangle budget per body for LOD0 (default: full detail). Props 300-2000, vehicles 5k-20k, hero assets more'),
    lods: z.array(z.number().gt(0).lt(1)).max(4).optional().describe('Extra levels as fractions of LOD0, descending, e.g. [0.5, 0.2]'),
    collision: z.enum(['auto', 'hull', 'parts', 'boxes', 'none']).optional().describe('auto (default): compound boxes for a body of straight parts (a table, a house), else one convex hull; hull: one convex hull; parts: a hull per separate solid; boxes: compound boxes; none'),
    textures: z.boolean().optional().describe('Bake procedural material maps into PNG textures (default true)'),
    animate: z.number().min(0).max(60).optional().describe('Bake the motion into an animation this many seconds long (0 or unset: none); a whole number of motion cycles loops without a jump'),
    fps: z.number().int().min(5).max(120).optional().describe('Animation keyframes per second (default 30)'),
    naming: z.enum(['unity', 'unreal', 'godot']).optional().describe('Collision node names the engine picks up (default unity: <body>_collider)'),
    bevel: z.number().positive().max(50).optional().describe('Round every sharp edge by this many mm before export (game-style bevel: edges catch the light). Try 1-3% of the part size; halved automatically where a part is too thin'),
    bake: z.union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048)]).optional().describe('Bake a normal map and ambient occlusion from the full-detail model onto LOD0 at this texture size: a low max_triangles mesh then looks like the detailed one. Unwraps atlas UVs (TEXCOORD_0); pattern textures move to TEXCOORD_1. Slow: seconds per body at 512'),
    filename: z.string().optional(),
  }),
  examples: [
    { max_triangles: 2000, lods: [0.5, 0.2], collision: 'hull' },
    { names: ['car_body', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'], max_triangles: 8000, animate: 2, naming: 'unreal' },
  ],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const build = await ctx.kernel.build()
    const names = a.names ?? build.bodies.filter((n) => !isHelper(n))
    const unknown = names.filter((n) => !build.bodies.includes(n))
    if (unknown.length) throw new Error(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not a visible body; bodies are: ${build.bodies.join(', ')}`)
    if (!names.length) throw new Error('nothing to export: the model has no bodies')
    if (a.lods && a.lods.some((f, i) => i > 0 && f >= a.lods![i - 1])) throw new Error('lods must go down, e.g. [0.5, 0.2]: each level smaller than the one before')
    const r = await ctx.kernel.game({ names, max_triangles: a.max_triangles, lods: a.lods, collision: a.collision, textures: a.textures, animate: a.animate, fps: a.fps, naming: a.naming, bevel: a.bevel, bake: a.bake })
    const file = a.filename ?? 'model.glb'
    if (ctx.download) await ctx.download(file, new Blob([r.glb as BlobPart], { type: 'model/gltf-binary' }))
    return {
      ok: true,
      file: ctx.download ? file : undefined,
      bytes: r.glb.byteLength,
      units: 'metres, Y up',
      bodies: r.bodies,
      total_triangles: r.bodies.reduce((s, b) => s + b.triangles[0], 0),
      ...(r.animation ? { animation: r.animation } : {}),
      ...(r.warnings.length ? { warnings: r.warnings } : {}),
      ...(ctx.download ? {} : { note: 'no browser here: the file was built and checked but not downloaded' }),
    }
  },
})

define({
  name: 'inspect_game',
  group: 'query',
  kind: 'query',
  description:
    'Build the game export (same options as export_game, nothing is downloaded) and read the GLB back as an engine would: every node with its parent, mesh, triangle count, box in metres (Y up) and pivot, the materials with their textures, the animations and the problems a glTF validator would flag (bad indices, empty meshes, NaN). Use it to check an export before handing it on: names, sizes, that a door turns about its hinge (its node origin), that colliders sit on their bodies.',
  args: z.object({
    names: z.array(featureRef).optional(),
    max_triangles: z.number().int().min(12).optional(),
    lods: z.array(z.number().gt(0).lt(1)).max(4).optional(),
    collision: z.enum(['auto', 'hull', 'parts', 'boxes', 'none']).optional(),
    textures: z.boolean().optional(),
    animate: z.number().min(0).max(60).optional(),
    fps: z.number().int().min(5).max(120).optional(),
    naming: z.enum(['unity', 'unreal', 'godot']).optional(),
    bevel: z.number().positive().max(50).optional(),
    bake: z.union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048)]).optional(),
  }),
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const build = await ctx.kernel.build()
    const names = a.names ?? build.bodies.filter((n) => !isHelper(n))
    if (!names.length) throw new Error('nothing to export: the model has no bodies')
    const r = await ctx.kernel.game({ ...a, names })
    return { bytes: r.glb.byteLength, ...inspectGLB(r.glb), ...(r.warnings.length ? { warnings: r.warnings } : {}) }
  },
})
