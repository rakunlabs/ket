// Game export: bodies as a glTF scene for game engines. Each body gets a
// mesh within a triangle budget (Manifold's simplify, searched for the
// tolerance that meets it), optional LODs, UVs and baked pattern textures
// from its material, and a collision mesh (convex hull, or a few hulls for a
// concave body). Moving bodies (motion plan) become nodes with their pivot
// at the joint, and the motion can be baked into a looping animation.

import type { Material } from '../doc'
import { type GltfAnimation, type GltfMaterial, type GltfMesh, type GltfNode, type GltfScene, type IncludePlacement, computeTangents, encodePNG, mergeGLB, quatToGltf, toGltfFrame, writeGLB } from '../gltf'
import { num } from '../expr'
import { quatOf } from '../motion'
import { vec } from './placement'
import type { Kernel } from '../kernel'
import { boxColliders, boxMesh } from '../colliders'
import { brepToMesh as brepMesh } from './shapes'
import { MeshBody, hullOf } from '../mesh-body'
import type { BodyMotion, MotionPlan } from '../motion'
import { drivenPose, rotate } from '../physics'
import { type MapKind, TEXTURE_SIZE, computeUV, cylindricalSeams, parseColor, patternPixels } from '../textures'
import { Bvh, bake } from '../bake'
import { unwrap } from '../uv-atlas'
import { finderOf } from './selectors'
import type { V3 } from './types'
import type { EdgeFinder } from 'replicad'

export interface GameExportOptions {
  names: string[]
  /** Triangle budget per body for LOD0 (default: no reduction). */
  max_triangles?: number
  /** Further levels as fractions of LOD0's triangles, e.g. [0.5, 0.2]. */
  lods?: number[]
  /** Collision meshes: auto (boxes or a hull, whichever fits closer), hull (one convex hull per body), parts (a hull per separate solid), boxes (compound boxes), none. */
  collision?: 'auto' | 'hull' | 'parts' | 'boxes' | 'none'
  /** Bake procedural material maps into PNG textures (default true). */
  textures?: boolean
  /** Bake the motion (Play) into a looping animation of this many seconds (0 = none). */
  animate?: number
  /** Animation keyframes per second (default 30). */
  fps?: number
  /** Unity/Unreal-style names: Ket names as they are, LOD nodes named <body>_LOD0.., collision <body>_UCX / _collider. */
  naming?: 'unity' | 'unreal' | 'godot'
  /** Round every sharp edge by this many mm before export (B-rep bodies), so edges catch the light. */
  bevel?: number
  /** Bake a normal map and ambient occlusion from the full-detail model onto LOD0 (atlas UVs), at this resolution. */
  bake?: number
}

export interface GameBodyReport {
  name: string
  triangles: number[]
  /** Largest surface deviation of LOD0 from the model, mm. */
  tolerance_mm: number
  volume_change_pct: number
  collision?: { kind: string; hulls: number; triangles: number; fill_pct?: number }
  material?: string
  textures?: string[]
  pivot_mm?: V3
  moves?: string
  /** An imported GLB written as it is: what it carries. */
  kept?: { materials: number; textures: number; skins: number; animations: string[] }
  bevel?: string
  baked?: { resolution: number; charts: number; coverage_pct: number; matched_pct: number }
}

export interface GameExportResult {
  glb: Uint8Array
  bodies: GameBodyReport[]
  animation?: { seconds: number; keyframes: number; nodes: number; param?: string }
  warnings: string[]
}

/**
 * The simplified body with at most budget triangles (bisection on the tolerance), and the tolerance used.
 * Manifold's simplify is not steady at large tolerances (a body can vanish or turn inside out), so a
 * result with almost no triangles or that loses or gains more than half its volume does not count.
 */
function withinBudget(m: MeshBody, budget: number | undefined, size: number): { body: MeshBody; tol: number } {
  const n = m.triangles
  if (!budget || n <= budget) return { body: m.clone(), tol: 0 }
  const vol0 = Math.abs(m.volume())
  const sane = (s: MeshBody) => s.triangles >= 4 && (!vol0 || Math.abs(s.volume() - vol0) <= vol0 / 2)
  let lo = 0
  let hi = size * 0.02
  let best: MeshBody | undefined
  let bestTol = 0
  // The fewest triangles of a sane result, for when none fits the budget.
  let fallback: MeshBody | undefined
  let fallbackTol = 0
  const keepFallback = (s: MeshBody, tol: number) => {
    if (!fallback || s.triangles < fallback.triangles) {
      fallback?.delete()
      fallback = s
      fallbackTol = tol
    } else s.delete()
  }
  // Widen until it fits (a sphere of 20k triangles to 200 needs ~2% of its size).
  for (let i = 0; i < 6; i++) {
    const s = new MeshBody(m.m.simplify(hi))
    if (!sane(s)) {
      s.delete()
      break
    }
    if (s.triangles <= budget) {
      best = s
      bestTol = hi
      break
    }
    keepFallback(s, hi)
    lo = hi
    hi *= 2.5
  }
  if (!best) {
    // Between the last sane tolerance and the first that broke it, look for one that fits.
    for (let i = 0; i < 10 && hi > lo; i++) {
      const mid = (lo + hi) / 2
      const s = new MeshBody(m.m.simplify(mid))
      if (!sane(s)) {
        s.delete()
        hi = mid
      } else if (s.triangles <= budget) {
        best = s
        bestTol = mid
        hi = mid
        break
      } else {
        keepFallback(s, mid)
        lo = mid
      }
    }
  }
  if (!best) {
    // The simplest it gets keeping the shape: the caller says it is over budget.
    return fallback ? { body: fallback, tol: fallbackTol } : { body: m.clone(), tol: 0 }
  }
  fallback?.delete()
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2
    const s = new MeshBody(m.m.simplify(mid))
    if (sane(s) && s.triangles <= budget) {
      best.delete()
      best = s
      bestTol = mid
      hi = mid
    } else {
      s.delete()
      lo = mid
    }
  }
  return { body: best, tol: bestTol }
}

/** Positions, flat-shaded normals and indices of a mesh body, split at corners sharper than 30° so hard edges stay hard. */
function shaded(b: MeshBody): Shaded {
  const tm = b.triMesh()
  const p = tm.positions
  const t = tm.triangles
  const nt = t.length / 3
  const fn = new Float32Array(nt * 3)
  for (let i = 0; i < nt; i++) {
    const a = t[i * 3] * 3
    const bb = t[i * 3 + 1] * 3
    const c = t[i * 3 + 2] * 3
    const ux = p[bb] - p[a], uy = p[bb + 1] - p[a + 1], uz = p[bb + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1
    fn[i * 3] = nx / l
    fn[i * 3 + 1] = ny / l
    fn[i * 3 + 2] = nz / l
  }
  // Faces around each vertex.
  const around: number[][] = Array.from({ length: p.length / 3 }, () => [])
  for (let i = 0; i < nt; i++) for (let k = 0; k < 3; k++) around[t[i * 3 + k]].push(i)
  const cos = Math.cos((30 * Math.PI) / 180)
  const pos: number[] = []
  const nor: number[] = []
  const idx = new Uint32Array(t.length)
  const made = new Map<string, number>()
  for (let i = 0; i < nt; i++) {
    for (let k = 0; k < 3; k++) {
      const v = t[i * 3 + k]
      // Smooth over the faces around v that turn less than 30° from this one; a group key reuses the vertex.
      const group = around[v].filter((f) => fn[f * 3] * fn[i * 3] + fn[f * 3 + 1] * fn[i * 3 + 1] + fn[f * 3 + 2] * fn[i * 3 + 2] >= cos)
      const key = `${v}:${Math.min(...group)}`
      let id = made.get(key)
      if (id === undefined) {
        let nx = 0, ny = 0, nz = 0
        for (const f of group) {
          nx += fn[f * 3]
          ny += fn[f * 3 + 1]
          nz += fn[f * 3 + 2]
        }
        const l = Math.hypot(nx, ny, nz) || 1
        id = pos.length / 3
        pos.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2])
        nor.push(nx / l, ny / l, nz / l)
        made.set(key, id)
      }
      idx[i * 3 + k] = id
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: idx }
}

type Shaded = { positions: Float32Array; normals: Float32Array; indices: Uint32Array }

/**
 * Splits vertices so every triangle's corners take the box-projection plane
 * of that triangle (no stretched texels where two planes meet). planes are
 * the axis normals the UV projection reads; normals stay the shading ones.
 */
function boxSeams(m: Shaded): Shaded & { planes: Float32Array } {
  const p = m.positions
  const t = m.indices
  const pos: number[] = []
  const nor: number[] = []
  const planes: number[] = []
  const idx = new Uint32Array(t.length)
  const made = new Map<number, number>()
  for (let i = 0; i < t.length / 3; i++) {
    const a = t[i * 3] * 3
    const b = t[i * 3 + 1] * 3
    const c = t[i * 3 + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const n = [Math.abs(uy * vz - uz * vy), Math.abs(uz * vx - ux * vz), Math.abs(ux * vy - uy * vx)]
    const plane = n[2] >= n[0] && n[2] >= n[1] ? 2 : n[0] >= n[1] ? 0 : 1
    for (let k = 0; k < 3; k++) {
      const v = t[i * 3 + k]
      const key = v * 3 + plane
      let id = made.get(key)
      if (id === undefined) {
        id = pos.length / 3
        pos.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2])
        nor.push(m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2])
        planes.push(plane === 0 ? 1 : 0, plane === 1 ? 1 : 0, plane === 2 ? 1 : 0)
        made.set(key, id)
      }
      idx[i * 3 + k] = id
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: idx, planes: new Float32Array(planes) }
}

/** Positions relative to a pivot, in the glTF frame. */
function local(p: Float32Array, pivot: V3): Float32Array {
  const q = new Float32Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    q[i] = p[i] - pivot[0]
    q[i + 1] = p[i + 1] - pivot[1]
    q[i + 2] = p[i + 2] - pivot[2]
  }
  return toGltfFrame(q)
}

const normalsToGltf = (n: Float32Array) => toGltfFrame(n, 1)

const sig = (v: number) => Number(v.toPrecision(3))

/** Triangle budget of one convex collider (engines take 255 vertices per hull at most). */
const COLLIDER_TRIANGLES = 250
/** Box colliders per body at most, and grid lines per axis for fitting them. */
const MAX_BOXES = 32
const MAX_BOX_LINES = 24
/** Triangles of the copy box colliders are fitted to. */
const BOX_TEST_TRIANGLES = 5000

export async function exportGame(k: Kernel, plan: MotionPlan | undefined, opts: GameExportOptions): Promise<GameExportResult> {
  const warnings: string[] = []
  const doc = k.doc
  const nodes: GltfNode[] = []
  const meshes: GltfMesh[] = []
  const materials: GltfMaterial[] = []
  const images: GltfScene['images'] = []
  const matIndex = new Map<string, number>()
  const reports: GameBodyReport[] = []
  const roots: number[] = []
  const naming = opts.naming ?? 'unity'
  const lodName = (n: string, i: number) => `${n}_LOD${i}`
  // Godot: -colonly is a trimesh (static only), -convcolonly a convex shape (works on a RigidBody).
  const colName = (n: string, i: number, convex = false) => (naming === 'unreal' ? `UCX_${n}_${String(i).padStart(2, '0')}` : naming === 'godot' ? `${n}-${convex ? 'conv' : ''}colonly${i ? i : ''}` : `${n}_collider${i ? i : ''}`)
  const moves = new Map((plan?.moves ?? []).map((m) => [m.body, m]))
  const nodeOf = new Map<string, number>()
  const pivots = new Map<string, V3>()
  const textures = opts.textures !== false

  const materialFor = async (name: string): Promise<{ index: number; mat?: Material; maps: string[] }> => {
    const f = doc?.features.find((x) => x.name === name)
    const mat = f?.material ? doc?.materials?.find((m) => m.name === f.material) : undefined
    const key = mat ? `m:${mat.name}` : `c:${f?.color ?? '#b8bcc4'}:${f?.opacity ?? 1}`
    const maps: string[] = []
    let index = matIndex.get(key)
    if (index !== undefined) return { index, mat, maps: [] }
    const gm: GltfMaterial = mat
      ? { name: mat.name, color: parseColor(mat.color), opacity: mat.opacity ?? 1, metalness: mat.metalness ?? 0, roughness: mat.roughness ?? 0.6, emissive: mat.emissive }
      : { name: f?.color ? `color_${f.color.replace('#', '')}` : 'default', color: parseColor(f?.color ?? '#b8bcc4'), opacity: f?.opacity ?? 1, metalness: 0.05, roughness: 0.6 }
    if (mat?.maps && textures) {
      const png = async (kind: MapKind, data: Uint8Array) => {
        images.push({ png: await encodePNG(data, TEXTURE_SIZE, TEXTURE_SIZE), name: `${mat.name}_${kind}` })
        maps.push(kind)
        return images.length - 1
      }
      for (const [kind, tm] of Object.entries(mat.maps) as [MapKind, NonNullable<Material['maps']>[keyof NonNullable<Material['maps']>]][]) {
        if (!tm) continue
        if (tm.image) {
          warnings.push(`material ${mat.name}: the ${kind} map is an image URL; game export bakes procedural patterns only, so it is left out`)
          continue
        }
        if (!tm.pattern || kind === 'displacement' || kind === 'metallic' || kind === 'roughness') continue
        const i = await png(kind, patternPixels(kind, tm, mat))
        if (kind === 'albedo') gm.albedo = i
        if (kind === 'normal') gm.normal = i
        if (kind === 'ao') gm.occlusion = i
      }
      // glTF keeps roughness in G and metalness in B of one texture.
      const r = mat.maps.roughness?.pattern ? patternPixels('roughness', mat.maps.roughness, mat) : undefined
      const mm = mat.maps.metallic?.pattern ? patternPixels('metallic', mat.maps.metallic, mat) : undefined
      if (r || mm) {
        const px = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4)
        const rv = Math.round((mat.roughness ?? 0.6) * 255)
        const mv = Math.round((mat.metalness ?? 0) * 255)
        for (let i = 0; i < TEXTURE_SIZE * TEXTURE_SIZE; i++) {
          px[i * 4] = 255
          px[i * 4 + 1] = r ? r[i * 4] : rv
          px[i * 4 + 2] = mm ? mm[i * 4] : mv
          px[i * 4 + 3] = 255
        }
        gm.metalRough = await png('roughness', px)
        maps[maps.length - 1] = 'metallic_roughness'
      }
      if (mat.maps.displacement) warnings.push(`material ${mat.name}: displacement is not part of glTF; model real relief in the geometry`)
    }
    materials.push(gm)
    index = materials.length - 1
    matIndex.set(key, index)
    return { index, mat, maps }
  }

  // GLB imports that are only placed (scale, rotate, translate) go into the file as they are:
  // their textures, skeleton and animations stay. A cut or combined GLB is ordinary geometry.
  const includes: { glb: Uint8Array; place: IncludePlacement }[] = []
  const passthrough = new Set<string>()
  for (const name of opts.names) {
    const f = doc?.features.find((x) => x.name === name)
    if (f?.type !== 'import') continue
    const g = k.glbOf(f.url)
    if (!g) continue
    const p = k.parameters
    const scale = num(f.scale, p, `${name}.scale`, 1)
    const r = vec(f.rotate, p, `${name}.rotate`) as V3
    const t = vec(f.translate, p, `${name}.translate`) as V3
    // Ket rotates X, then Y, then Z about its own (Z-up) axes; as a quaternion in the glTF frame.
    const qx = quatOf([1, 0, 0], r[0])
    const qy = quatOf([0, 1, 0], r[1])
    const qz = quatOf([0, 0, 1], r[2])
    const q = qmul(qz, qmul(qy, qx))
    const tt = toGltfFrame(t)
    // The file is metres already; a Ket scale other than 1 goes on the node.
    includes.push({ glb: g.bytes, place: { name, translation: [tt[0], tt[1], tt[2]], rotation: quatToGltf(q), scale } })
    passthrough.add(name)
    reports.push({
      name,
      triangles: [g.info.triangle_count],
      tolerance_mm: 0,
      volume_change_pct: 0,
      kept: { materials: g.info.materials.length, textures: g.info.textures, skins: g.info.skins, animations: g.info.animations.map((a) => a.name) },
    })
    if (opts.max_triangles || opts.lods?.length || opts.bake || opts.bevel) warnings.push(`${name} is an imported GLB kept as it is (textures, skeleton, animations): max_triangles, lods, bake and bevel do not apply to it; reduce it in Blender, or cut it with a boolean to treat it as geometry`)
  }

  for (const name of opts.names) {
    if (passthrough.has(name)) continue
    let bevelNote: string | undefined
    const src = (() => {
      if (!opts.bevel || k.isMeshBody(name)) {
        if (opts.bevel) bevelNote = 'skipped: a triangle mesh has no B-rep edges'
        return k.meshOf(name)
      }
      // Fillet the edges that are not already round; halve the radius until OpenCascade takes it.
      const s0 = k.shape(name)
      try {
        const sharp = s0.edges.filter((e) => e.geomType === 'LINE' || e.geomType === 'CIRCLE' || e.geomType === 'BSPLINE_CURVE' || e.geomType === 'ELLIPSE')
        for (let r = opts.bevel; r >= opts.bevel / 8; r /= 2) {
          try {
            const out = s0.clone().fillet(r, finderOf<EdgeFinder>(sharp))
            let m: MeshBody
            try {
              m = brepMesh(out, name)
            } finally {
              out.delete()
            }
            bevelNote = r === opts.bevel ? `${r} mm` : `${r} mm (${opts.bevel} mm was too large for its thinnest parts)`
            return m
          } catch {
            // smaller
          }
        }
      } finally {
        s0.delete()
      }
      bevelNote = 'skipped: OpenCascade could not round its edges at any size down to 1/8'
      return k.meshOf(name)
    })()
    try {
      const [lo, hi] = src.bbox()
      const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
      const vol0 = src.volume()
      const mv = moves.get(name)
      // Moving bodies turn about their joint: the node's origin sits on it.
      const pivot: V3 = mv && mv.kind === 'rotate' ? pivotOn(mv, lo, hi) : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]
      pivots.set(name, pivot)
      const { index: mat, mat: material, maps } = await materialFor(name)
      const levels = [1, ...(opts.lods ?? [])]
      const tris: number[] = []
      let bakeReport: GameBodyReport['baked']
      let tol0 = 0
      let volChange = 0
      const lodNodes: number[] = []
      for (let li = 0; li < levels.length; li++) {
        const budget = li === 0 ? opts.max_triangles : Math.max(12, Math.round(levels[li] * tris[0]))
        const { body, tol } = withinBudget(src, budget, size)
        try {
          if (li === 0) {
            tol0 = tol
            volChange = vol0 ? (100 * (body.volume() - vol0)) / vol0 : 0
            if (budget && body.triangles > budget) warnings.push(`${name}: the simplest shape that keeps it has ${body.triangles} triangles, over max_triangles ${budget}`)
          }
          tris.push(body.triangles)
          let geo = shaded(body)
          let uvs: Float32Array | undefined
          let uvs1: Float32Array | undefined
          let bakedMat: number | undefined
          if (li === 0 && opts.bake) {
            // Atlas UVs on the low mesh, the details from the full model.
            const at = unwrap(geo.positions, geo.normals, geo.indices, { resolution: opts.bake })
            geo = { positions: at.positions, normals: at.normals, indices: at.indices }
            uvs = at.uvs
            if (material?.maps || material?.uv) uvs1 = computeUV(geo.positions, geo.normals, material.uv)
            const full = src.triMesh()
            const tangentsMm = computeTangents(geo.positions, geo.normals, uvs, geo.indices)
            const b = bake({ positions: geo.positions, normals: geo.normals, uvs, tangents: tangentsMm, indices: geo.indices, high: new Bvh(full.positions, full.triangles), size }, { resolution: opts.bake, cageMm: tol * 1.5 + 1 })
            const base = materials[mat]
            const img = async (px: Uint8Array, kind: string) => {
              images.push({ png: await encodePNG(px, opts.bake!, opts.bake!), name: `${name}_${kind}` })
              return images.length - 1
            }
            // Its own material: the baked maps belong to this body; pattern maps move to UV set 1.
            // A base material no other body uses yet is taken over, so the file holds no unused one.
            // Its own slot; a base material nothing else uses (no other body, no lower LOD: those have no
            // atlas UVs for these maps) is taken over, so the file holds no unused one.
            const shared = levels.length > 1 || meshes.some((m) => m.primitives.some((pr) => pr.material === mat))
            const slot = shared ? materials.length : mat
            materials[slot] = {
              ...base,
              name: `${base.name}_${name}`,
              normal: await img(b.normal, 'normal'),
              occlusion: await img(b.ao, 'ao'),
              uvSet: { albedo: uvs1 ? 1 : 0, metalRough: uvs1 ? 1 : 0 },
              baked: { resolution: opts.bake, coverage_pct: sig(100 * b.coverage) },
            }
            if (!shared) for (const [k2, v] of matIndex) if (v === mat) matIndex.delete(k2)
            bakedMat = slot
            bakeReport = { resolution: opts.bake, charts: at.charts, coverage_pct: sig(100 * b.coverage), matched_pct: sig(100 * b.matched) }
            if (at.utilization < 0.3) warnings.push(`${name}: its baked atlas uses ${sig(100 * at.utilization)}% of the texture; a long thin part wastes texels, raise bake for detail`)
          } else if (material?.maps || material?.uv) {
            const proj = material.uv?.projection ?? 'box'
            if (proj === 'box') {
              const split = boxSeams(geo)
              uvs = computeUV(split.positions, split.planes, material.uv)
              geo = split
            } else if (proj === 'cylindrical') {
              // Around the body's own axis (its box centre), not the world's: a barrel away from the origin wraps too.
              const ax = { X: 0, Y: 1, Z: 2 }[material.uv!.axis ?? 'Z']
              const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
              const centred = geo.positions.map((x, i) => (i % 3 === ax ? x : x - c[i % 3]))
              const split = cylindricalSeams(centred, geo.normals, geo.indices, material.uv!)
              const back = split.positions.map((x, i) => (i % 3 === ax ? x : x + c[i % 3]))
              geo = { positions: back, normals: split.normals, indices: split.indices }
              uvs = split.uvs
            } else uvs = computeUV(geo.positions, geo.normals, material.uv)
          }
          const gp = local(geo.positions, pivot)
          const gn = normalsToGltf(geo.normals)
          const useMat = bakedMat ?? mat
          const tangents = uvs && materials[useMat].normal !== undefined ? computeTangents(gp, gn, uvs, geo.indices) : undefined
          // With LODs or colliders the body node (named after the body) holds this one as a child.
          const meshName = levels.length > 1 ? lodName(name, li) : opts.collision === 'none' ? name : `${name}_mesh`
          meshes.push({ name: meshName, primitives: [{ positions: gp, normals: gn, ...(uvs ? { uvs } : {}), ...(uvs1 ? { uvs1 } : {}), ...(tangents ? { tangents } : {}), indices: geo.indices, material: useMat }] })
          nodes.push({ name: meshName, mesh: meshes.length - 1 })
          lodNodes.push(nodes.length - 1)
        } finally {
          body.delete()
        }
      }
      // Collision.
      const colNodes: number[] = []
      let col: GameBodyReport['collision']
      const kind = opts.collision ?? 'auto'
      if (kind === 'boxes' || kind === 'auto') {
        // Boxes fit a table or a house; a ball or a wheel is better as one hull: auto takes whichever fills closer.
        // On a light copy: the column test looks at every triangle, and a bevelled body has a lot of them.
        const light = withinBudget(src, BOX_TEST_TRIANGLES, size)
        const tm = light.body.triMesh()
        light.body.delete()
        const fit = boxColliders(tm, MAX_BOX_LINES)
        const hull = kind === 'auto' ? hullOf(tm.positions) : undefined
        const hullVol = hull?.volume() ?? Infinity
        hull?.delete()
        const useBoxes = kind === 'boxes' || (fit.boxes.length > 0 && fit.boxes.length <= MAX_BOXES && Math.abs(fit.volume - vol0) < Math.abs(hullVol - vol0))
        if (useBoxes) {
          const boxes = fit.boxes.slice(0, MAX_BOXES)
          boxes.forEach((b, i) => {
            const geo = boxMesh(b)
            meshes.push({ name: colName(name, i), primitives: [{ positions: local(geo.positions, pivot), indices: geo.triangles }] })
            nodes.push({ name: colName(name, i), mesh: meshes.length - 1, extras: { collider: 'box' } })
            colNodes.push(nodes.length - 1)
          })
          col = { kind: 'boxes', hulls: boxes.length, triangles: boxes.length * 12, fill_pct: vol0 ? sig((100 * fit.volume) / vol0) : undefined }
          if (fit.boxes.length > MAX_BOXES) warnings.push(`${name}: ${fit.boxes.length} boxes would fit it; the first ${MAX_BOXES} are written (simplify the body or use collision "hull")`)
          if (vol0 && Math.abs(fit.volume - vol0) > 0.25 * vol0) warnings.push(`${name}: its box colliders fill ${sig((100 * fit.volume) / vol0)}% of its volume (curved or sloped parts are stepped): use collision "hull" for a round body`)
        }
      }
      if (kind !== 'none' && !col) {
        const pieces = kind === 'parts' ? src.parts() : [src.clone()]
        let hulls = 0
        let ctris = 0
        let hullVol = 0
        try {
          for (const piece of pieces) {
            // Hull of a light copy: a hull of a smooth sphere has as many faces as its tessellation.
            const light = withinBudget(piece, COLLIDER_TRIANGLES, size)
            const tm = light.body.triMesh()
            light.body.delete()
            const full = hullOf(tm.positions)
            if (!full) continue
            const fit = withinBudget(full, COLLIDER_TRIANGLES, size)
            full.delete()
            // Simplifying can dent a hull; engines want it convex (Unreal UCX_, Godot convcolonly).
            const again = hullOf(fit.body.triMesh().positions)
            if (!again) {
              fit.body.delete()
              warnings.push(`${name}: a collision hull came out empty after simplifying and is left out`)
              continue
            }
            fit.body.delete()
            const h = again
            try {
              hullVol += h.volume()
              const geo = h.triMesh()
              meshes.push({ name: colName(name, hulls, true), primitives: [{ positions: local(geo.positions, pivot), indices: geo.triangles }] })
              nodes.push({ name: colName(name, hulls, true), mesh: meshes.length - 1, extras: { collider: 'convex' } })
              colNodes.push(nodes.length - 1)
              hulls++
              ctris += geo.triangles.length / 3
            } finally {
              h.delete()
            }
          }
        } finally {
          for (const p of pieces) p.delete()
        }
        col = { kind: kind === 'auto' ? 'hull' : kind, hulls, triangles: ctris }
        // A hull fills hollows (a cup, an L bracket, a table): say how much it adds and what to use.
        if (kind === 'hull' && vol0 > 0 && hullVol > 1.5 * vol0) warnings.push(`${name}: its collision hull is ${sig(hullVol / vol0)}× its volume (hollows and recesses are filled); use collision "boxes" (or "auto") for a body made of straight parts, "parts" when it is several solids`)
      }
      // The body node holds the LODs and colliders as children; its origin is the pivot.
      const body: GltfNode = {
        name,
        translation: [...toGltfFrame(pivot)] as V3,
        children: [...lodNodes, ...colNodes],
        extras: { ket_body: name, ...(levels.length > 1 ? { lods: levels.map((_, i) => lodName(name, i)), lod_fractions: levels } : {}), ...(material ? { material: material.name } : {}), ...(mv ? { joint: jointExtras(mv, pivot) } : {}) },
      }
      if (levels.length === 1 && !colNodes.length) {
        // No children to hold: the node is the mesh itself.
        const only = nodes[lodNodes[0]]
        only.name = name
        meshes[only.mesh!].name = name
        only.translation = body.translation
        only.extras = body.extras
        nodeOf.set(name, lodNodes[0])
      } else {
        nodes.push(body)
        nodeOf.set(name, nodes.length - 1)
      }
      reports.push({
        name,
        triangles: tris,
        tolerance_mm: sig(tol0),
        volume_change_pct: sig(volChange),
        ...(col ? { collision: col } : {}),
        ...(material ? { material: material.name } : {}),
        ...(maps.length ? { textures: maps } : {}),
        pivot_mm: pivot.map((v) => sig(v)) as V3,
        ...(mv ? { moves: `${mv.kind} (${mv.from})` } : {}),
        ...(bevelNote ? { bevel: bevelNote } : {}),
        ...(bakeReport ? { baked: bakeReport } : {}),
      })
    } finally {
      src.delete()
    }
  }

  // Roots: every body; a body mated onto a moving one rides on it, but glTF nodes stay flat (the animation carries the motion).
  for (const n of opts.names) if (!passthrough.has(n)) roots.push(nodeOf.get(n)!)

  // Animation: sample the motion plan over the seconds.
  let animation: GameExportResult['animation']
  const animations: GltfAnimation[] = []
  if (opts.animate && plan?.param && plan.moves.length) {
    const fps = opts.fps ?? 30
    const count = Math.max(2, Math.round(opts.animate * fps) + 1)
    const times = new Float32Array(count)
    for (let i = 0; i < count; i++) times[i] = i / fps
    const channels: GltfAnimation['channels'] = []
    for (const name of opts.names) {
      const mv = moves.get(name)
      if (mv && passthrough.has(name)) warnings.push(`${name} is an imported GLB kept as it is: its own animations are written, its Ket motion is not; make it geometry (cut it with a boolean) to bake the motion`)
      const node = nodeOf.get(name)
      if (!mv || node === undefined) continue
      const pivot = pivots.get(name)!
      const rot = new Float32Array(count * 4)
      const tr = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        const v = valueAt(plan, times[i])
        const pose = drivenPose(mv, v - plan.base)
        // The node sits at the pivot: its pose is R about the origin then t, so the pivot goes to R·p + t.
        const at = rotate(pose.q, pivot)
        const g = toGltfFrame([at[0] + pose.t[0], at[1] + pose.t[1], at[2] + pose.t[2]])
        tr.set(g, i * 3)
        rot.set(quatToGltf(pose.q), i * 4)
      }
      channels.push({ node, path: 'translation', times, values: tr }, { node, path: 'rotation', times, values: rot })
    }
    if (channels.length) {
      // A loop that does not end where it started jumps when the engine plays it again.
      const jumps = channels.some((c) => {
        const w = c.path === 'rotation' ? 4 : 3
        const end = c.values.length - w
        // q and −q are the same rotation.
        const d = (sign: number) => Math.max(...[...Array(w).keys()].map((i) => Math.abs(c.values[i] - sign * c.values[end + i])))
        return (c.path === 'rotation' ? Math.min(d(1), d(-1)) : d(1)) > 1e-3
      })
      if (jumps) warnings.push(`the animation ends somewhere else than it starts (${plan.param} goes from ${sig(valueAt(plan, 0))} to ${sig(valueAt(plan, opts.animate))}): played as a loop it jumps; make animate a whole number of motion cycles`)
      animations.push({ name: plan.param, channels })
      animation = { seconds: opts.animate, keyframes: count, nodes: channels.length / 2, param: plan.param }
    }
    if (plan.physics.length) warnings.push('loose physics bodies are not animated (their motion is simulated, not driven); they stay where they are built')
  } else if (opts.animate && !plan?.moves.length) warnings.push('animate: nothing moves (set_motion, gears or joint mates): no animation written')

  const own = writeGLB({ nodes, roots, meshes, materials, images, animations, extras: { units: 'metres, Y up (Ket mm, Z up)', generator: 'Ket game export' } })
  const glb = mergeGLB(own, includes)
  return { glb, bodies: reports, ...(animation ? { animation } : {}), warnings }
}

/** The driven parameter at time t, as Play advances it (loop and bounce within the range). */
function valueAt(plan: MotionPlan, t: number): number {
  let v = plan.base + plan.speed * t
  if (plan.range && plan.mode !== 'forever') {
    const [lo, hi] = plan.range
    const span = hi - lo || 1
    if (plan.mode === 'loop') v = lo + ((((v - lo) % span) + span) % span)
    else {
      const x = (((v - lo) % (2 * span)) + 2 * span) % (2 * span)
      v = lo + (x <= span ? x : 2 * span - x)
    }
  }
  return v
}

/** A point on the rotation axis nearest to the body's box centre: the hinge of a door, the hub of a wheel. */
function pivotOn(mv: BodyMotion, lo: V3, hi: V3): V3 {
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  const o = mv.origin
  const a = mv.axis
  const d = (c[0] - o[0]) * a[0] + (c[1] - o[1]) * a[1] + (c[2] - o[2]) * a[2]
  return [o[0] + a[0] * d, o[1] + a[1] * d, o[2] + a[2] * d]
}

function jointExtras(mv: BodyMotion, pivot: V3): Record<string, unknown> {
  const ax = toGltfFrame(mv.axis, 1)
  return { type: mv.kind === 'rotate' ? 'revolute' : 'prismatic', axis: [ax[0], ax[1], ax[2]], pivot_local: [0, 0, 0], ...(mv.kind === 'slide' ? { origin_m: [...toGltfFrame(pivot)] } : {}), from: mv.from }
}

function qmul(a: [number, number, number, number], b: [number, number, number, number]): [number, number, number, number] {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
}

