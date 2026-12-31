// The offline viewer page's script (export_viewer): the bodies in the
// studio with a floor shadow and ambient occlusion, orbit and zoom, callouts,
// motion traces, an explode slider, the motion (sampled frames, a Play
// button) and the tour, which plays by itself until the viewer takes over
// and starts again after 25 s without input. Bundled with three.js into one
// file and inlined into the page, so it works without a network.

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

import type { TourStep } from '../engine/doc'
import { type ResolvedCallout, sectionFlipFor, tourAt, tourFrame } from '../engine/presentation'
import type { ResolvedTrace } from '../engine/traces'
import { gunzipBase64, type PackedBody, unpackColors, unpackIndices, unpackPositions } from '../engine/mesh-pack'
import type { ViewerMotion, ViewerRig } from '../engine/viewer-html'
import type { RigPage } from './rig'
import { addSectionCaps, backdrop, placeCap, type QualityTier, setTraceResolution, Studio, traceObject } from '../lib/studio'

interface Data {
  title: string
  bodies: PackedBody[]
  meshes: string
  callouts: ResolvedCallout[]
  tour: (Omit<TourStep, 'section'> & { section?: { axis: 'X' | 'Y' | 'Z'; at: number; flip?: boolean } })[]
  traces: (ResolvedTrace & { at: [number, number, number] })[]
  /** gzipped JSON (ViewerMotion), base64. */
  motion?: string
  rig?: string
}

const raw = (window as unknown as { KET_VIEWER: Data }).KET_VIEWER
const IDLE_MS = 25_000
const GHOST_FADE = 0.45

// Unpack before anything is drawn: the meshes and the motion are gzipped in the page.
const meshBuf = await gunzipBase64(raw.meshes)
const data = {
  ...raw,
  motion: raw.motion ? (JSON.parse(new TextDecoder().decode(await gunzipBase64(raw.motion))) as ViewerMotion) : undefined,
}

THREE.Object3D.DEFAULT_UP.set(0, 0, 1)
const canvas = document.getElementById('gl') as HTMLCanvasElement
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.localClippingEnabled = true
renderer.toneMapping = THREE.NeutralToneMapping
const scene = new THREE.Scene()
scene.background = backdrop()
const pm = new THREE.PMREMGenerator(renderer)
scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture
scene.environmentIntensity = 0.5
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 0.2))
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 20000)
camera.up.set(0, 0, 1)
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true

// The section plane is always on the materials, parked far away when there is no cut (no recompiles).
const PLANE_OFF = 1e9
const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), PLANE_OFF)
const model = new THREE.Group()
scene.add(model)
interface Entry {
  group: THREE.Group
  mesh: THREE.Mesh
  explode?: THREE.Vector3
  base: { color: THREE.Color; opacity: number }
  ghost: number
  ghostTarget: number
}
const bodies = new Map<string, Entry>()
for (const b of data.bodies) {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(unpackPositions(meshBuf, b), 3))
  geo.setIndex(new THREE.BufferAttribute(unpackIndices(meshBuf, b), 1))
  // CAD meshes split vertices at sharp edges, so per-vertex normals keep edges crisp and curves smooth.
  geo.computeVertexNormals()
  const rgb = unpackColors(meshBuf, b)
  if (rgb) geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
  const color = rgb ? '#ffffff' : b.color
  const see = b.opacity < 1
  // Transparent from the start (opacity 1 when solid): a ghost fade then changes only uniforms.
  const mat = new THREE.MeshStandardMaterial({ color, vertexColors: !!rgb, metalness: b.metalness, roughness: b.roughness, transparent: see, opacity: b.opacity, depthWrite: !see, side: THREE.FrontSide, clippingPlanes: [plane] })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.castShadow = mesh.receiveShadow = !see
  mesh.userData.body = true
  mesh.userData.seeThrough = see
  const group = new THREE.Group()
  group.userData.name = b.name
  group.add(mesh)
  model.add(group)
  bodies.set(b.name, { group, mesh, explode: b.explode ? new THREE.Vector3(...b.explode) : undefined, base: { color: new THREE.Color(color), opacity: b.opacity }, ghost: 0, ghostTarget: 0 })
}
const studio = new Studio(renderer, scene, camera)
studio.enable(true)
const box = new THREE.Box3().setFromObject(model)
studio.fit(box, 1.1)
const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1)
const capGroup = new THREE.Group()
scene.add(capGroup)
const caps = addSectionCaps(model, plane, capGroup, (m) => (m.material as THREE.MeshStandardMaterial).color)
let sectionOn = false
const showCaps = () => {
  for (const c of caps) c.visible = sectionOn && bodies.get(c.userData.body)!.ghost < 0.5
  for (const b of bodies.values()) for (const c of b.group.children) if (c.userData.capHelper) c.visible = sectionOn && b.ghost < 0.5
}
showCaps()

// ── Traces ──────────────────────────────────────────────────────────────
const traceGroup = new THREE.Group()
scene.add(traceGroup)
for (const t of data.traces) {
  const g = traceObject(t.points, t.color, 2.5, { w: 4, h: 4 }, t.at)
  g.userData.body = t.body
  g.userData.at = t.at
  g.userData.name = t.name
  traceGroup.add(g)
}

// ── Pose: explode offset + motion frame ─────────────────────────────────
let explodeT = 0
let motionFrame = -1
/** The frames of the tour step on screen when it drives the motion over a range, else the whole motion. */
let clip: Pick<ViewerMotion, 'poses' | 'labels'> | undefined
let tryPoses: ReturnType<RigPage['poses']> | undefined
function placeBodies() {
  const m = clip ?? data.motion
  for (const [name, b] of bodies) {
    const off = b.explode ? b.explode.clone().multiplyScalar(explodeT) : new THREE.Vector3()
    const p = m && motionFrame >= 0 ? m.poses[name] : undefined
    const tp = tryPoses?.get(name)
    if (tp) {
      b.group.quaternion.set(...tp.q)
      b.group.position.set(...tp.t)
    } else if (p) {
      const i = motionFrame * 7
      b.group.quaternion.set(p[i + 3], p[i + 4], p[i + 5], p[i + 6])
      b.group.position.set(p[i] + off.x, p[i + 1] + off.y, p[i + 2] + off.z)
    } else {
      b.group.quaternion.identity()
      b.group.position.copy(off)
    }
  }
  for (const g of traceGroup.children) {
    const b = bodies.get(g.userData.body)
    if (!b) continue
    const off = b.explode ? b.explode.clone().multiplyScalar(explodeT) : new THREE.Vector3()
    for (const c of g.children) if (c.userData.trace) c.position.copy(off)
    const dot = g.children.find((c) => c.userData.traceDot)
    if (dot) {
      b.group.updateMatrixWorld()
      dot.position.copy(new THREE.Vector3(...(g.userData.at as [number, number, number])).applyMatrix4(b.group.matrixWorld))
    }
  }
}
function setExplode(t: number) {
  if (t === explodeT) return
  explodeT = t
  placeBodies()
  const s = document.getElementById('explode') as HTMLInputElement | null
  if (s && document.activeElement !== s) s.value = String(t)
}

// ── Isolate (ghosts fade), section ──────────────────────────────────────
const GHOST = new THREE.Color(0x9a9ca3)
function setIsolate(names: string[] | undefined) {
  const only = names?.length ? new Set(names) : undefined
  for (const [name, b] of bodies) b.ghostTarget = only && !only.has(name) ? 1 : 0
}
function stepGhosts(dt: number) {
  let changed = false
  for (const b of bodies.values()) {
    if (b.ghost === b.ghostTarget) continue
    const step = dt / GHOST_FADE
    b.ghost = b.ghostTarget > b.ghost ? Math.min(b.ghostTarget, b.ghost + step) : Math.max(b.ghostTarget, b.ghost - step)
    const e = b.ghost * b.ghost * (3 - 2 * b.ghost)
    const m = b.mesh.material as THREE.MeshStandardMaterial
    m.color.copy(b.base.color).lerp(GHOST, e)
    m.opacity = b.base.opacity + (Math.min(b.base.opacity, 0.12) - b.base.opacity) * e
    const see = b.ghost > 0 || b.base.opacity < 1
    if (m.transparent !== see) {
      m.transparent = see
      m.needsUpdate = true
    }
    m.depthWrite = !see
    b.mesh.castShadow = !see
    b.mesh.userData.seeThrough = see
    b.mesh.renderOrder = see ? 2 : 0
    changed = true
  }
  if (changed) showCaps()
}
const AXES = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) }
function setSection(s: { axis: 'X' | 'Y' | 'Z'; at: number; flip?: boolean } | undefined) {
  sectionOn = !!s
  if (s) {
    const side = s.flip ? 1 : -1
    plane.normal.copy(AXES[s.axis]).multiplyScalar(side)
    plane.constant = -side * s.at
    for (const c of caps) placeCap(c, plane, box.getCenter(new THREE.Vector3()), radius)
  } else {
    plane.normal.set(0, 0, 1)
    plane.constant = PLANE_OFF
  }
  showCaps()
}
studio.setClip([plane])

// ── Camera shots ────────────────────────────────────────────────────────
function shot(dir: [number, number, number], focus?: string[]) {
  const b = new THREE.Box3()
  if (focus?.length) for (const n of focus) if (bodies.has(n)) b.expandByObject(bodies.get(n)!.group)
  if (b.isEmpty()) b.copy(box)
  const c = b.getCenter(new THREE.Vector3())
  const r = Math.max(b.getSize(new THREE.Vector3()).length() / 2, 1)
  const fovV = (camera.fov * Math.PI) / 180
  const fovH = 2 * Math.atan(Math.tan(fovV / 2) * camera.aspect)
  const d = (r / Math.sin(Math.min(fovV, fovH) / 2)) * 1.05
  return { target: c, position: c.clone().add(new THREE.Vector3(...dir).normalize().multiplyScalar(d)) }
}
let camGoal = shot([1, -1, 0.8])
camera.position.copy(camGoal.position)
controls.target.copy(camGoal.target)

// ── Overlay: callouts and caption ───────────────────────────────────────
const svg = document.getElementById('leaders') as unknown as SVGSVGElement
const labels = document.getElementById('labels')!
const caption = document.getElementById('caption')!
const chip = document.getElementById('chip')!
let shownCallouts: string[] | undefined
let shownTraces: string[] | undefined
const esc = (s: string) => s.replace(/[<&]/g, (ch) => (ch === '<' ? '&lt;' : '&amp;'))
function drawCallouts() {
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  let lines = ''
  let html = ''
  const texts = motionFrame >= 0 ? (clip ?? data.motion)?.labels[motionFrame] : undefined
  data.callouts.forEach((c, i) => {
    if (shownCallouts && !shownCallouts.includes(c.name)) return
    const b = bodies.get(c.body)
    if (!b || b.ghost > 0.5) return
    let p: THREE.Vector3
    if (c.at) {
      b.group.updateMatrixWorld()
      p = new THREE.Vector3(...c.at).applyMatrix4(b.group.matrixWorld)
    } else {
      const bb = new THREE.Box3().setFromObject(b.group)
      const m = bb.getCenter(new THREE.Vector3())
      p = new THREE.Vector3(m.x, m.y, bb.max.z)
    }
    if (sectionOn && plane.distanceToPoint(p) < 0) return
    const v = p.project(camera)
    if (v.z > 1) return
    const x = ((v.x + 1) / 2) * w
    const y = ((1 - v.y) / 2) * h
    lines += `<line x1="${x}" y1="${y}" x2="${x + 18}" y2="${y - 26}"/><circle cx="${x}" cy="${y}" r="2.5"/>`
    html += `<div class="label" style="left:${x + 18}px;top:${y - 26}px">${esc(texts?.[i] ?? c.text)}</div>`
  })
  svg.innerHTML = lines
  labels.innerHTML = html
  for (const g of traceGroup.children) g.visible = !shownTraces || shownTraces.includes(g.userData.name)
}

// ── Motion: Play button, and tour steps with play ───────────────────────
const playBtn = document.getElementById('play') as HTMLButtonElement | null
let playing = false
let motionT = 0
function setPlaying(on: boolean) {
  playing = on
  clip = undefined
  if (!on) {
    motionFrame = -1
    motionT = 0
    placeBodies()
  }
  if (playBtn) playBtn.textContent = on ? '■ stop' : '▶ play'
}
if (playBtn && data.motion) {
  playBtn.hidden = false
  playBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    void setTrying(false)
    setPlaying(!playing)
  })
}
function stepMotion(dt: number) {
  const m = data.motion
  if (!m || !playing) return
  motionT += dt
  const n = m.values.length
  motionFrame = Math.floor(motionT * m.fps) % n
  placeBodies()
}

// ── Try it: the control panel over the real physics (rig.ts, only in pages of designs with one) ──
const tryBtn = document.getElementById('try') as HTMLButtonElement | null
const panel = document.getElementById('panel')!
const startRig = (window as unknown as { KET_RIG?: typeof import('./rig').startRig }).KET_RIG
let rigPage: RigPage | undefined
let rigStarting = false
let rigWanted = false
async function setTrying(on: boolean) {
  rigWanted = on
  if (!on) {
    rigPage?.stop()
    rigPage = undefined
    tryPoses = undefined
    controls.enabled = true
    placeBodies()
  } else if (startRig && raw.rig && !rigStarting) {
    rigStarting = true
    setPlaying(false)
    setExplode(0)
    try {
      const spec = JSON.parse(new TextDecoder().decode(await gunzipBase64(raw.rig))) as ViewerRig
      const meshes = data.bodies.map((b) => ({ name: b.name, vertices: unpackPositions(meshBuf, b), triangles: Uint32Array.from(unpackIndices(meshBuf, b)) }))
      rigPage = await startRig(spec, meshes, { panel, canvas, camera, model, controls, restart: () => { void setTrying(false); void setTrying(true) } })
    } finally {
      rigStarting = false
    }
    // Stopped while the physics was loading.
    if (!rigWanted) return setTrying(false)
  }
  if (tryBtn) tryBtn.textContent = rigPage ? '■ stop trying' : 'try it'
}
if (tryBtn && startRig && raw.rig) {
  tryBtn.hidden = false
  tryBtn.addEventListener('click', () => void setTrying(!rigPage))
}

// ── AR: a page of its own next to a public link (this one is sandboxed, so it gets no camera) ──
const arLink = document.getElementById('ar') as HTMLAnchorElement | null
if (arLink && /\/share\/[^/]+$/.test(location.pathname) && (/Android|iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))) {
  arLink.href = `${location.pathname}/ar`
  arLink.hidden = false
}

// ── Tour: plays by itself, hands over on input, comes back after 25 s ───
let touring = data.tour.length > 0
let tourT = 0
let lastCaption: string | undefined
let idle: ReturnType<typeof setTimeout> | undefined
function takeOver() {
  clearTimeout(idle)
  if (touring) {
    touring = false
    setIsolate(undefined)
    setSection(undefined)
    shownCallouts = undefined
    shownTraces = undefined
    caption.classList.remove('on')
    lastCaption = undefined
    setPlaying(false)
  }
  chip.textContent = data.tour.length ? '▶ PLAY TOUR' : ''
  chip.classList.remove('on')
  if (data.tour.length) idle = setTimeout(() => !rigPage && startTour(), IDLE_MS)
}
function startTour() {
  if (!data.tour.length) return
  void setTrying(false)
  touring = true
  tourT = 0
  chip.innerHTML = '<i></i>TOUR · CLICK TO TAKE OVER'
  chip.classList.add('on')
}
chip.addEventListener('pointerdown', (e) => {
  e.stopPropagation()
  if (touring) takeOver()
  else startTour()
})
for (const ev of ['pointerdown', 'wheel', 'keydown'] as const)
  window.addEventListener(ev, (e) => e.target !== chip && e.target !== playBtn && takeOver(), { passive: true })
const slider = document.getElementById('explode') as HTMLInputElement | null
if (slider) {
  if (!data.bodies.some((b) => b.explode)) document.getElementById('explode-ctl')!.hidden = true
  slider.addEventListener('input', () => setExplode(+slider.value))
}

function applyTour(t: number) {
  const steps = data.tour as TourStep[]
  const f = tourFrame(steps, t)
  const at = tourAt(steps, t)
  if (!f || !at) return
  const s = f.state as Data['tour'][number]
  const cur = data.tour[at.index]
  setIsolate(cur.isolate)
  setSection(s.section ? { ...s.section, flip: sectionFlipFor(f.dir, s.section.axis, s.section.flip) } : undefined)
  setExplode(f.explode)
  shownCallouts = s.callouts
  shownTraces = s.traces
  // The motion runs while a playing step holds.
  const wants = !!cur.play && at.k >= 1
  if (wants !== playing) setPlaying(wants)
  const frames = data.motion?.steps?.[at.index] ?? undefined
  if (frames) {
    const u = Math.max(0, Math.min(1, at.since / (at.slot.end - at.slot.arrive)))
    clip = frames
    motionFrame = Math.round(u * (frames.values.length - 1))
    placeBodies()
  } else if (clip) setPlaying(false)
  camGoal = shot(f.dir, s.focus)
  if (f.caption !== lastCaption) {
    lastCaption = f.caption
    caption.classList.remove('on')
    if (f.caption) {
      caption.textContent = f.caption
      void caption.offsetWidth
      caption.classList.add('on')
    }
  }
}

function resize() {
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  studio.setSize(w, h, Math.min(renderer.getPixelRatio(), 1.5))
  setTraceResolution(traceGroup, w, h)
}
addEventListener('resize', resize)
resize()
placeBodies()
if (touring) startTour()
else takeOver()

// ── Auto quality: a tier down when frames are slow (laptop GPUs) ────────
const frameTimes: number[] = []
let lastSwitch = 0
function adapt(gapMs: number) {
  frameTimes.push(gapMs)
  if (frameTimes.length < 60) return
  const median = [...frameTimes].sort((a, b) => a - b)[30]
  frameTimes.length = 0
  const now = performance.now()
  if (median > 200 || now - lastSwitch < 3000) return
  const tiers: QualityTier[] = ['high', 'medium', 'low']
  const i = tiers.indexOf(studio.quality)
  const next = median > 28 && i < 2 ? i + 1 : median < 12 && i > 0 ? i - 1 : i
  if (next === i) return
  lastSwitch = now
  studio.setQuality(tiers[next])
}

let last = performance.now()
function loop(now: number) {
  const gap = now - last
  const dt = Math.min(0.1, gap / 1000)
  last = now
  adapt(gap)
  if (touring) {
    tourT += dt
    applyTour(tourT)
    // Glide toward the shot: the tour's own moves are already eased, this only smooths a restart.
    const k = 1 - Math.exp(-dt * 6)
    camera.position.lerp(camGoal.position, k)
    controls.target.lerp(camGoal.target, k)
    camera.lookAt(controls.target)
  } else controls.update()
  stepGhosts(dt)
  stepMotion(dt)
  if (rigPage) {
    rigPage.step(dt)
    tryPoses = rigPage.poses()
    placeBodies()
  }
  const d = camera.position.distanceTo(controls.target)
  camera.near = Math.max(d / 500, d - radius * 3)
  camera.far = d + radius * 6
  camera.updateProjectionMatrix()
  studio.render()
  drawCallouts()
  requestAnimationFrame(loop)
}
requestAnimationFrame(loop)
