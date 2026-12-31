// The realistic studio: a pale gradient backdrop, a soft shadow on an
// invisible floor under the model, ambient occlusion (GTAO) for depth, and
// solid caps where a section plane cuts a body. Shared by the viewport and
// the agent's offscreen renders so both show the same picture.

import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { Pass } from 'three/addons/postprocessing/Pass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'

/** Backdrop of the realistic view: light at the top, a touch darker toward the floor. */
export const BACKDROP = { top: '#f4f4f5', mid: '#eaebed', low: '#dfe0e3' }

let backdropTex: THREE.Texture | undefined
/** A screen-space vertical gradient (shared, never disposed). */
export function backdrop(): THREE.Texture {
  if (backdropTex) return backdropTex
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 256
  const g = c.getContext('2d')!
  const gr = g.createLinearGradient(0, 0, 0, 256)
  gr.addColorStop(0, BACKDROP.top)
  gr.addColorStop(0.55, BACKDROP.mid)
  gr.addColorStop(1, BACKDROP.low)
  g.fillStyle = gr
  g.fillRect(0, 0, 4, 256)
  backdropTex = new THREE.CanvasTexture(c)
  backdropTex.colorSpace = THREE.SRGBColorSpace
  return backdropTex
}

/**
 * Light softboxes around a pale room, Z up: a big box overhead, two side
 * strips and a low front strip, so gloss and metal have shapes to reflect.
 */
export function studioScene(): THREE.Scene {
  const env = new THREE.Scene()
  env.background = new THREE.Color('#d6d7da')
  const box = (w: number, h: number, pos: THREE.Vector3, k: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(k), side: THREE.DoubleSide }))
    m.position.copy(pos)
    m.up.set(0, 0, 1)
    m.lookAt(0, 0, 0)
    env.add(m)
  }
  box(12, 12, new THREE.Vector3(0, -2, 14), 2.6)
  box(3, 14, new THREE.Vector3(-12, -6, 4), 3.2)
  box(3, 14, new THREE.Vector3(12, 4, 4), 2.0)
  box(18, 2, new THREE.Vector3(0, -14, 2), 1.5)
  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 32), new THREE.MeshBasicMaterial({ color: '#c6c7ca', side: THREE.DoubleSide }))
  floor.position.z = -2
  env.add(floor)
  return env
}

/** Hides objects marked noAO (helpers, caps, the floor, see-through bodies) while GTAO draws its normals. */
class Toggle extends Pass {
  constructor(private fn: () => void) {
    super()
    this.needsSwap = false
  }
  render() {
    this.fn()
  }
}

/**
 * Quality tiers of the realistic view, best first. A laptop's integrated
 * GPU can drop from 60 to 15 fps on the same scene a desktop card draws
 * easily; lower tiers drop ambient occlusion, MSAA samples, shadow map size
 * and pixel ratio, in the order they cost.
 */
export const QUALITY = {
  high: { ao: true, samples: 4, shadow: 2048, pr: 1.5, softShadow: true },
  medium: { ao: true, samples: 2, shadow: 1024, pr: 1.25, softShadow: true },
  low: { ao: false, samples: 0, shadow: 1024, pr: 1, softShadow: false },
} as const
export type QualityTier = keyof typeof QUALITY

/**
 * Picks the tier from the time between frames: over 28 ms (under ~35 fps) a
 * tier down, under 12 ms a tier up, very slow frames straight to the lowest.
 * It looks at 60 frames, or at what came in 2 s when frames are slower than
 * that, and waits 3 s after a switch so the new tier is measured, not the change.
 */
export class AutoQuality {
  private gaps: number[] = []
  private sum = 0
  private lastSwitch = -Infinity

  /** Start measuring anew: the view was hidden or paused, so the next gap is no frame time. */
  reset() {
    this.gaps = []
    this.sum = 0
  }

  /** The tier to switch to after this frame, if any. */
  next(tier: QualityTier, gapMs: number, now: number): QualityTier | undefined {
    this.gaps.push(gapMs)
    this.sum += gapMs
    if (this.gaps.length < 60 && (this.sum < 2000 || this.gaps.length < 5)) return undefined
    const median = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1]
    this.reset()
    if (now - this.lastSwitch < 3000) return undefined
    const tiers: QualityTier[] = ['high', 'medium', 'low']
    const i = tiers.indexOf(tier)
    const to = median > 100 ? 2 : median > 28 ? Math.min(2, i + 1) : median < 12 ? Math.max(0, i - 1) : i
    if (to === i) return undefined
    this.lastSwitch = now
    return tiers[to]
  }
}

/**
 * Post-processing and shadows for one renderer and scene. render() draws a
 * frame with ambient occlusion; fit() puts the shadow floor under a box and
 * fits the sun's shadow camera around it.
 */
export class Studio {
  readonly composer: EffectComposer
  readonly gtao: GTAOPass
  readonly sun: THREE.DirectionalLight
  readonly floor: THREE.Mesh
  private hidden: THREE.Object3D[] = []
  private tier: QualityTier = 'high'
  private size = { w: 4, h: 4, pr: 1 }

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera,
    opts: { samples?: number } = {},
  ) {
    renderer.shadowMap.type = THREE.VSMShadowMap
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: opts.samples ?? 4, stencilBuffer: true })
    this.composer = new EffectComposer(renderer, target)
    this.composer.addPass(new RenderPass(scene, camera))
    this.gtao = new GTAOPass(scene, camera, 4, 4)
    this.gtao.output = GTAOPass.OUTPUT.Default
    this.gtao.blendIntensity = 0.8
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 })
    this.composer.addPass(new Toggle(() => this.hideForAO(true)))
    this.composer.addPass(this.gtao)
    this.composer.addPass(new Toggle(() => this.hideForAO(false)))
    this.composer.addPass(new OutputPass())

    this.sun = new THREE.DirectionalLight(0xffffff, 0)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    this.sun.shadow.radius = 10
    this.sun.shadow.blurSamples = 16
    this.sun.shadow.bias = -0.0005
    this.sun.userData.studio = true
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ color: '#4f555e', opacity: 0.3, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, depthWrite: false }),
    )
    this.floor.receiveShadow = true
    this.floor.userData.noAO = true
    this.floor.userData.studio = true
  }

  /** Adds the sun and floor to the scene (realistic) or takes them out. */
  enable(on: boolean) {
    this.renderer.shadowMap.enabled = on
    if (on) this.scene.add(this.sun, this.sun.target, this.floor)
    else this.scene.remove(this.sun, this.sun.target, this.floor)
  }

  private fitted = { r: 0, cx: NaN, cy: NaN, cz: NaN, intensity: NaN }

  /** The floor at the bottom of box, the sun above it (from dir), its shadow camera around the box. Cheap when nothing changed. */
  fit(box: THREE.Box3, intensity: number, dir = new THREE.Vector3(-0.3, -0.4, 1.4)) {
    if (box.isEmpty()) return
    const c = box.getCenter(new THREE.Vector3())
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1)
    const f = this.fitted
    // Explode and Play move bodies every frame: refit only when the model's extent really changed.
    const tol = r * 0.01
    if (Math.abs(f.r - r) < tol && Math.abs(f.cx - c.x) < tol && Math.abs(f.cy - c.y) < tol && Math.abs(f.cz - box.min.z) < tol && f.intensity === intensity) return
    const first = f.r === 0
    Object.assign(f, { r, cx: c.x, cy: c.y, cz: box.min.z, intensity })
    this.floor.position.set(c.x, c.y, box.min.z - r * 0.002)
    this.floor.scale.set(r * 8, r * 8, 1)
    this.sun.intensity = intensity
    this.sun.position.copy(c).add(dir.clone().normalize().multiplyScalar(r * 3))
    this.sun.target.position.copy(c)
    this.sun.target.updateMatrixWorld()
    const cam = this.sun.shadow.camera
    cam.left = -r * 1.6
    cam.right = r * 1.6
    cam.top = r * 1.6
    cam.bottom = -r * 1.6
    cam.near = r * 0.5
    cam.far = r * 6
    cam.updateProjectionMatrix()
    this.sun.shadow.radius = QUALITY[this.tier].softShadow ? 10 : 2
    this.sun.shadow.normalBias = r * 0.002
    // Only uniforms after the first time: distanceFallOff, samples and screenSpaceRadius recompile the shader.
    if (first) this.gtao.updateGtaoMaterial({ radius: r * 0.12, distanceExponent: 1.4, thickness: r * 0.15, scale: 1, samples: 16, distanceFallOff: 1, screenSpaceRadius: false })
    else this.gtao.updateGtaoMaterial({ radius: r * 0.12, thickness: r * 0.15 })
  }

  /** Clip planes of a section, so the AO normals are cut like the bodies. Recompiles only when the count changes. */
  setClip(planes: THREE.Plane[]) {
    const had = this.gtao.normalMaterial.clippingPlanes?.length ?? 0
    this.gtao.normalMaterial.clippingPlanes = planes.length ? planes : null
    if (had !== planes.length) this.gtao.normalMaterial.needsUpdate = true
  }

  setSize(w: number, h: number, pr: number) {
    this.size = { w, h, pr }
    const p = Math.min(pr, QUALITY[this.tier].pr)
    this.composer.setPixelRatio(p)
    this.composer.setSize(w, h)
  }

  get quality(): QualityTier {
    return this.tier
  }

  /**
   * Switches the quality tier. AO on and off and the pixel ratio are free;
   * MSAA samples and the shadow map are reallocated (one frame), and the
   * shadow filter (soft VSM or hard PCF) recompiles the lit materials once.
   */
  setQuality(tier: QualityTier) {
    if (tier === this.tier) return
    const q = QUALITY[tier]
    const old = QUALITY[this.tier]
    this.tier = tier
    this.gtao.enabled = q.ao
    if (q.samples !== old.samples) {
      for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) {
        t.samples = q.samples
        t.dispose()
      }
    }
    if (q.shadow !== old.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow)
      this.sun.shadow.map?.dispose()
      this.sun.shadow.map = null
    }
    if (q.softShadow !== old.softShadow) {
      this.renderer.shadowMap.type = q.softShadow ? THREE.VSMShadowMap : THREE.PCFShadowMap
      this.sun.shadow.radius = q.softShadow ? 10 : 2
      this.sun.shadow.map?.dispose()
      this.sun.shadow.map = null
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
        if (m) for (const x of Array.isArray(m) ? m : [m]) x.needsUpdate = true
      })
    }
    this.setSize(this.size.w, this.size.h, this.size.pr)
  }

  render() {
    this.composer.render()
  }

  private hideForAO(on: boolean) {
    if (on) {
      this.scene.traverse((o) => {
        if (o.visible && (o.userData.noAO || o.userData.seeThrough)) {
          o.visible = false
          this.hidden.push(o)
        }
      })
    } else {
      for (const o of this.hidden) o.visible = true
      this.hidden = []
    }
  }

  dispose() {
    this.scene.remove(this.sun, this.sun.target, this.floor)
    this.sun.shadow.map?.dispose()
    this.sun.dispose()
    this.floor.geometry.dispose()
    ;(this.floor.material as THREE.Material).dispose()
    this.gtao.dispose()
    this.composer.dispose()
  }
}

/**
 * Solid caps where a section plane cuts a closed body (stencil method): the
 * body's back faces count +1 and its front faces −1 where they are not
 * clipped, so the stencil is non-zero exactly inside the cut, and a plane
 * drawn there fills it. Each body gets its own render order so its count
 * starts at zero; the cap resets the stencil as it draws. The renderer and
 * its render targets need a stencil buffer.
 */
export function sectionCaps(mesh: THREE.Mesh, plane: THREE.Plane, color: THREE.ColorRepresentation, order: number): { stencil: THREE.Mesh[]; cap: THREE.Mesh } {
  const base = {
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    clippingPlanes: [plane],
  }
  const back = new THREE.MeshBasicMaterial({ ...base, side: THREE.BackSide, stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp })
  const front = new THREE.MeshBasicMaterial({ ...base, side: THREE.FrontSide, stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp })
  const stencil = [back, front].map((m) => {
    const s = new THREE.Mesh(mesh.geometry, m)
    s.renderOrder = order
    s.userData.noAO = true
    s.userData.capHelper = true
    s.raycast = () => {}
    return s
  })
  const c = new THREE.Color(color)
  const cap = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshStandardMaterial({
      color: c.clone().multiplyScalar(0.82),
      metalness: 0.05,
      roughness: 0.75,
      side: THREE.DoubleSide,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp,
      stencilZFail: THREE.ReplaceStencilOp,
      stencilZPass: THREE.ReplaceStencilOp,
    }),
  )
  cap.renderOrder = order + 0.5
  cap.userData.noAO = true
  cap.userData.cap = true
  cap.raycast = () => {}
  return { stencil, cap }
}

/**
 * Adds stencil passes and a cap for every solid body mesh in the group
 * (see-through bodies and part models are left open). Caps go into capGroup,
 * in world space; returns them so they can be placed when the plane moves.
 */
export function addSectionCaps(group: THREE.Object3D, plane: THREE.Plane, capGroup: THREE.Group, colorOf: (mesh: THREE.Mesh) => THREE.ColorRepresentation): THREE.Mesh[] {
  const caps: THREE.Mesh[] = []
  let order = 20
  for (const body of group.children) {
    const mesh = body.children.find((c) => (c as THREE.Mesh).isMesh && c.userData.body) as THREE.Mesh | undefined
    if (!mesh || (mesh.userData.ownSeeThrough ?? mesh.userData.seeThrough)) continue
    const { stencil, cap } = sectionCaps(mesh, plane, colorOf(mesh), order)
    order += 1
    cap.userData.body = body.userData.name
    for (const s of stencil) body.add(s)
    capGroup.add(cap)
    caps.push(cap)
  }
  return caps
}

/** Lays a cap plane on the section plane, big enough to cover the model (radius r around c). */
export function placeCap(cap: THREE.Mesh, plane: THREE.Plane, c: THREE.Vector3, r: number) {
  const p = plane.projectPoint(c, new THREE.Vector3())
  cap.position.copy(p)
  cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal)
  cap.scale.set(r * 4, r * 4, 1)
  cap.updateMatrixWorld()
}

/**
 * A motion trace: the path as a line of constant screen width (px), on top
 * of the bodies it passes behind but faint there, and a dot where the point
 * is now. Lines are left out of ambient occlusion like every line.
 */
export function traceObject(points: [number, number, number][], color: THREE.ColorRepresentation, width: number, size: { w: number; h: number }, at?: [number, number, number]): THREE.Group {
  const g = new THREE.Group()
  g.userData.noAO = true
  if (points.length >= 2) {
    const geo = new LineGeometry()
    geo.setPositions(points.flat())
    // Hidden parts first, faint and without depth test; then the visible line over them.
    for (const hidden of [true, false]) {
      const mat = new LineMaterial({ color: new THREE.Color(color), linewidth: hidden ? width * 0.6 : width, transparent: true, opacity: hidden ? 0.28 : 1, depthTest: !hidden, depthWrite: false })
      mat.resolution.set(size.w, size.h)
      const line = new Line2(geo, mat)
      line.computeLineDistances()
      line.renderOrder = hidden ? 30 : 31
      line.userData.noAO = true
      line.userData.trace = true
      line.raycast = () => {}
      g.add(line)
    }
  }
  if (at) {
    // A dot of constant screen size (px), whatever the zoom: where the point is now.
    const dot = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
      new THREE.PointsMaterial({ color: new THREE.Color(color), size: width * 4, sizeAttenuation: false, depthTest: false, map: dotTexture(), transparent: true, alphaTest: 0.5 }),
    )
    dot.position.set(...at)
    dot.renderOrder = 32
    dot.userData.noAO = true
    dot.userData.traceDot = true
    dot.raycast = () => {}
    g.add(dot)
  }
  return g
}

let dotTex: THREE.Texture | undefined
/** A round point sprite (shared, never disposed); the material colour tints it. */
function dotTexture(): THREE.Texture {
  if (dotTex) return dotTex
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.beginPath()
  g.arc(32, 32, 30, 0, Math.PI * 2)
  g.fill()
  dotTex = new THREE.CanvasTexture(c)
  return dotTex
}

/** Keeps trace lines the right width after a resize. */
export function setTraceResolution(root: THREE.Object3D, w: number, h: number) {
  root.traverse((o) => {
    if (o.userData.trace) ((o as Line2).material as LineMaterial).resolution.set(w, h)
  })
}
