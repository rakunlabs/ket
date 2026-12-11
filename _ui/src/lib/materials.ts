// Display of materials and decals: UV mapping, procedural texture maps and
// PBR materials for three.js, and decals projected onto bodies. Everything
// here is display only; the document decides, this draws.

import * as THREE from 'three'
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

import type { Material, TextureMap } from '../engine/doc'
import { type MapKind, TEXTURE_SIZE, computeUV, patternPixels } from '../engine/textures'
import type { ResolvedDecal } from '../engine/kernel'
import { Recent } from './recent'

export { computeUV }

const SIZE = TEXTURE_SIZE

function dataTexture(data: Uint8Array, srgb: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = 4
  if (srgb) t.colorSpace = THREE.SRGBColorSpace
  t.needsUpdate = true
  return t
}

const loader = new THREE.TextureLoader()

function imageTexture(url: string, srgb: boolean): THREE.Texture {
  const t = loader.load(url)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = 4
  if (srgb) t.colorSpace = THREE.SRGBColorSpace
  return t
}

type Kind = MapKind

function patternTexture(kind: Kind, m: TextureMap, mat: Material): THREE.Texture {
  return dataTexture(patternPixels(kind, m, mat), kind === 'albedo')
}

// Bounded: every edit of a material's color or roughness is a new texture, and a session edits many. An
// evicted texture that is still on a body is uploaded again by three when it is drawn next.
const mapCache = new Recent<THREE.Texture>(48, (t) => t.dispose())

function mapTexture(kind: Kind, m: TextureMap, mat: Material): THREE.Texture {
  const key = JSON.stringify([kind, m, mat.color, mat.roughness, mat.metalness, mat.uv?.scale])
  const hit = mapCache.get(key)
  if (hit) return hit
  const t = m.image ? imageTexture(m.image, kind === 'albedo') : patternTexture(kind, m, mat)
  // A map may tile at its own size: scale relative to the UV tile.
  const uvScale = mat.uv?.scale ?? 10
  if (m.scale) t.repeat.set(uvScale / m.scale, uvScale / m.scale)
  mapCache.set(key, t)
  return t
}

/**
 * Light budget of the realistic view. The studio environment already lights
 * every surface, so the sun only adds shape: together they stay under white,
 * and the neutral tone mapper keeps saturated colors (ACES bleached them).
 */
export const REAL_LIGHT = {
  toneMapping: THREE.NeutralToneMapping,
  exposure: 1,
  env: 0.5,
  hemi: 0.2,
  sun: 1.1,
  fill: 0.15,
} as const

/** A neutral studio environment so metals and gloss have something to reflect; one per renderer. */
const envs = new WeakMap<THREE.WebGLRenderer, THREE.Texture>()
export function environment(renderer: THREE.WebGLRenderer): THREE.Texture {
  let t = envs.get(renderer)
  if (!t) {
    const pm = new THREE.PMREMGenerator(renderer)
    const room = new RoomEnvironment()
    t = pm.fromScene(room, 0.04).texture
    pm.dispose()
    room.dispose()
    envs.set(renderer, t)
  }
  return t
}

/** Frees a renderer's environment (before the renderer itself is disposed). */
export function disposeEnvironment(renderer: THREE.WebGLRenderer) {
  envs.get(renderer)?.dispose()
  envs.delete(renderer)
}

/** True when the material needs UVs on the geometry. */
export function needsUV(m: Material | undefined): boolean {
  return !!m?.maps && Object.values(m.maps).some(Boolean)
}

/** A three.js material for a document material. */
export function pbrMaterial(m: Material, opts: { clip: THREE.Plane[]; side: THREE.Side; emissiveBoost?: number; env?: THREE.Texture }): THREE.MeshPhysicalMaterial {
  const maps = m.maps ?? {}
  const opacity = m.opacity ?? 1
  const mat = new THREE.MeshPhysicalMaterial({
    color: maps.albedo ? 0xffffff : new THREE.Color(m.color),
    metalness: maps.metallic ? 1 : m.metalness ?? 0,
    roughness: maps.roughness ? 1 : m.roughness ?? 0.6,
    clearcoat: m.clearcoat ?? 0,
    clearcoatRoughness: 0.1,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    emissive: new THREE.Color(m.color),
    emissiveIntensity: (m.emissive ?? 0) + (opts.emissiveBoost ?? 0),
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    side: opts.side,
    clippingPlanes: opts.clip,
    envMap: opts.env ?? null,
    envMapIntensity: REAL_LIGHT.env,
  })
  if (maps.albedo) mat.map = mapTexture('albedo', maps.albedo, m)
  if (maps.roughness) mat.roughnessMap = mapTexture('roughness', maps.roughness, m)
  if (maps.metallic) mat.metalnessMap = mapTexture('metallic', maps.metallic, m)
  if (maps.normal) {
    mat.normalMap = mapTexture('normal', maps.normal, m)
    const k = maps.normal.image ? maps.normal.strength ?? 1 : 1
    mat.normalScale.set(k, k)
  }
  if (maps.ao) {
    mat.aoMap = mapTexture('ao', maps.ao, m)
    mat.aoMapIntensity = 1
  }
  if (maps.displacement) {
    mat.displacementMap = mapTexture('displacement', maps.displacement, m)
    const mm = maps.displacement.strength ?? 0.2
    mat.displacementScale = mm
    mat.displacementBias = -mm / 2
  }
  return mat
}

/** Frees a material; textures are shared through the caches and stay. */
export function disposeMaterial(mat: THREE.Material) {
  mat.dispose()
}

// ── Decals ─────────────────────────────────────────────────────────────

const decalTextures = new Recent<THREE.Texture>(64, (t) => t.dispose())

function decalKey(d: ResolvedDecal) {
  return JSON.stringify([d.text, d.image, d.color, d.background, d.font, d.weight, d.align, d.valign, d.size, d.font_size])
}

/** The texture of a decal: text drawn on a canvas at ~20 px/mm, or the image. */
function decalTexture(d: ResolvedDecal): THREE.Texture {
  const key = decalKey(d)
  const hit = decalTextures.get(key)
  if (hit) return hit
  let t: THREE.Texture
  if (d.image) {
    t = loader.load(d.image)
    t.colorSpace = THREE.SRGBColorSpace
  } else {
    const [w, h] = d.size
    const pxmm = Math.min(24, 2048 / Math.max(w, h))
    const cw = Math.max(16, Math.round(w * pxmm))
    const ch = Math.max(16, Math.round(h * pxmm))
    const canvas = document.createElement('canvas')
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d')!
    if (d.background) {
      ctx.fillStyle = d.background
      ctx.fillRect(0, 0, cw, ch)
    }
    const lines = (d.text ?? '').split('\n')
    const family = d.font ?? 'system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif'
    const weight = d.weight ?? 500
    // font_size is the cap height; canvas sizes by em (cap ≈ 0.7 em).
    let em = d.font_size ? (d.font_size / 0.7) * pxmm : (ch / lines.length) * 0.8
    ctx.font = `${weight} ${em}px ${family}`
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1)
    if (widest > cw * 0.96) {
      em *= (cw * 0.96) / widest
      ctx.font = `${weight} ${em}px ${family}`
    }
    ctx.fillStyle = d.color ?? '#111111'
    ctx.textAlign = d.align ?? 'center'
    ctx.textBaseline = 'middle'
    const lh = em * 1.15
    const total = lh * lines.length
    const valign = d.valign ?? 'middle'
    const y0 = valign === 'top' ? lh / 2 + ch * 0.02 : valign === 'bottom' ? ch - total + lh / 2 - ch * 0.02 : (ch - total) / 2 + lh / 2
    const x = ctx.textAlign === 'left' ? cw * 0.02 : ctx.textAlign === 'right' ? cw * 0.98 : cw / 2
    lines.forEach((l, i) => ctx.fillText(l, x, y0 + i * lh))
    t = new THREE.CanvasTexture(canvas)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
  }
  decalTextures.set(key, t)
  return t
}

/** Orientation of a decal projector: z along the normal, y toward up. */
function decalOrientation(d: ResolvedDecal): THREE.Euler {
  const z = new THREE.Vector3(...d.normal).normalize()
  let up = d.up ? new THREE.Vector3(...d.up) : Math.abs(z.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1)
  up = up.sub(z.clone().multiplyScalar(up.dot(z)))
  if (up.lengthSq() < 1e-9) up = Math.abs(z.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  up.normalize()
  const x = new THREE.Vector3().crossVectors(up, z).normalize()
  const m = new THREE.Matrix4().makeBasis(x, up, z)
  if (d.rotation) m.multiply(new THREE.Matrix4().makeRotationZ((d.rotation * Math.PI) / 180))
  return new THREE.Euler().setFromRotationMatrix(m)
}

/** Decal meshes for one body mesh. */
export function decalObjects(body: THREE.Mesh, decals: ResolvedDecal[], clip: THREE.Plane[], env?: THREE.Texture): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  body.updateMatrixWorld()
  for (const d of decals) {
    const geo = new DecalGeometry(body, new THREE.Vector3(...d.at), decalOrientation(d), new THREE.Vector3(d.size[0], d.size[1], d.depth))
    if (!geo.attributes.position || geo.attributes.position.count === 0) {
      geo.dispose()
      continue
    }
    const mat = new THREE.MeshPhysicalMaterial({
      map: decalTexture(d),
      color: d.image && d.color ? new THREE.Color(d.color) : 0xffffff,
      transparent: true,
      opacity: d.opacity ?? 1,
      roughness: d.roughness ?? 0.5,
      metalness: d.metalness ?? 0,
      emissive: d.emissive ? 0xffffff : 0x000000,
      emissiveMap: d.emissive ? decalTexture(d) : null,
      emissiveIntensity: d.emissive ?? 0,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      clippingPlanes: clip,
      envMap: env ?? null,
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.renderOrder = 3
    mesh.userData.decal = d.name
    out.push(mesh)
  }
  return out
}

/** Decal textures are shared by key; only their materials are disposed per mesh. */
export function disposeDecal(mesh: THREE.Mesh) {
  mesh.geometry.dispose()
  ;(mesh.material as THREE.Material).dispose()
}
