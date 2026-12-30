// The AR page of a public link (/share/<token>/ar): the design at its real
// size in the phone's camera, over WebXR (Chrome on Android) or in AR Quick
// Look (iPhone, iPad). A page of its own because published pages are sandboxed without an origin, and a browser
// grants the camera to an origin.

import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

import { gunzipBase64 } from '../engine/mesh-pack'
import type { ViewerMotion } from '../engine/viewer-html'
import { buildModel } from './model'
import { boxOf, readPage } from './page-data'

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const start = el<HTMLButtonElement>('start')
const play = el<HTMLButtonElement>('play')
const turn = el<HTMLInputElement>('turn')
const height = el<HTMLInputElement>('height')
const overlay = el('overlay')
const say = (text: string) => (el('status').textContent = text)
const hint = (text: string) => {
  if (el('hint').textContent !== text) el('hint').textContent = text
}

async function load() {
  const page = location.pathname.replace(/\/ar\/?$/, '')
  const res = await fetch(page)
  if (!res.ok) throw new Error(res.status === 404 ? 'This link does not exist or was ended.' : `The design did not load (${res.status}).`)
  const back = el<HTMLAnchorElement>('back')
  back.href = page
  back.hidden = false
  const data = readPage(await res.text())
  const meshes = await gunzipBase64(data.meshes)
  const motion = data.motion ? (JSON.parse(new TextDecoder().decode(await gunzipBase64(data.motion))) as ViewerMotion) : undefined
  return { data, meshes, motion }
}

/** iPhone and iPad: Safari says it opens rel=ar links; other browsers there do it without saying so. */
const quickLook = document.createElement('a').relList.supports('ar') || /\b(CriOS|EdgiOS|FxiOS)\//.test(navigator.userAgent)

function openQuickLook(file: Uint8Array, title: string) {
  const a = document.createElement('a')
  a.rel = 'ar'
  a.href = `${URL.createObjectURL(new Blob([file as BlobPart], { type: 'model/vnd.usdz+zip' }))}#allowsContentScaling=0`
  a.download = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'design'}.usdz`
  // Safari opens the link in place only with one image inside.
  a.append(document.createElement('img'))
  a.hidden = true
  document.body.append(a)
  start.addEventListener('click', () => a.click())
  start.disabled = false
}

async function unsupported(): Promise<string | undefined> {
  if (!isSecureContext) return 'The camera only works over HTTPS. Open this page with an https:// address.'
  if (!navigator.xr) return 'This browser cannot show AR. Open the link in Chrome on an Android phone, or in Safari on an iPhone.'
  if (!(await navigator.xr.isSessionSupported('immersive-ar').catch(() => false))) return 'AR is not available on this device. It needs an Android phone with Google Play Services for AR, and Chrome.'
}

async function main() {
  const { data, meshes, motion } = await load()
  document.title = data.title
  el('title').textContent = data.title
  const box = boxOf(data.bodies)
  el('size').textContent = `${box.max.map((v, i) => Math.round(v - box.min[i])).join(' × ')} mm`

  const { model, groups } = buildModel(data.bodies, meshes)
  if (quickLook) {
    say('Preparing the model…')
    const { toUSDZ } = await import('./usdz')
    openQuickLook(await toUSDZ(model, groups, motion), data.title)
    return say('Shown at real size at 100 %; pinching changes it. Placement can be off by a few centimetres, so do not measure with it.')
  }

  const why = await unsupported()
  if (why) return say(why)

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.xr.enabled = true
  renderer.xr.setReferenceSpaceType('local')
  const scene = new THREE.Scene()
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 0.6))
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 50)

  const placed = new THREE.Group()
  placed.add(model)
  placed.visible = false
  const reticle = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.036, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff }))
  reticle.matrixAutoUpdate = false
  reticle.visible = false
  scene.add(placed, reticle)

  const spot = new THREE.Vector3()
  let facing = 0
  const place = () => {
    placed.position.set(spot.x, spot.y + +height.value / 1000, spot.z)
    placed.rotation.y = facing + (+turn.value * Math.PI) / 180
  }
  turn.addEventListener('input', place)
  height.addEventListener('input', place)

  let playedFrom: number | undefined
  const pose = (frame: number) => {
    for (const [name, g] of groups) {
      const p = frame < 0 ? undefined : motion?.poses[name]
      if (p) {
        const i = frame * 7
        g.position.set(p[i], p[i + 1], p[i + 2])
        g.quaternion.set(p[i + 3], p[i + 4], p[i + 5], p[i + 6])
      } else {
        g.position.set(0, 0, 0)
        g.quaternion.identity()
      }
    }
  }
  const setPlaying = (on: boolean) => {
    playedFrom = on ? performance.now() : undefined
    play.textContent = on ? 'Stop' : 'Play'
    if (!on) pose(-1)
  }
  play.hidden = !motion
  play.addEventListener('click', () => setPlaying(playedFrom === undefined))

  let session: XRSession | undefined
  let hits: XRHitTestSource | undefined
  el('end').addEventListener('click', () => void session?.end())
  // A tap on the controls is not a tap on the room.
  el('controls').addEventListener('beforexrselect', (e) => e.preventDefault())

  renderer.setAnimationLoop((_, frame?: XRFrame) => {
    if (!frame) return
    const space = renderer.xr.getReferenceSpace()
    const hit = hits && space ? frame.getHitTestResults(hits)[0]?.getPose(space) : undefined
    reticle.visible = !!hit
    if (hit) reticle.matrix.fromArray(hit.transform.matrix)
    hint(placed.visible ? 'Tap another spot to move it' : hit ? 'Tap to place the design' : 'Move the phone slowly over a surface')
    if (motion && playedFrom !== undefined) pose(Math.floor(((performance.now() - playedFrom) / 1000) * motion.fps) % motion.values.length)
    renderer.render(scene, camera)
  })

  async function open() {
    start.disabled = true
    let s: XRSession | undefined
    try {
      s = await navigator.xr!.requestSession('immersive-ar', { requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay'], domOverlay: { root: overlay } })
      s.addEventListener('end', () => {
        hits = undefined
        session = undefined
        placed.visible = reticle.visible = false
        setPlaying(false)
        overlay.hidden = true
        start.disabled = false
      })
      s.addEventListener('select', () => {
        if (!reticle.visible) return
        spot.setFromMatrixPosition(reticle.matrix)
        // The design's front looks at the person who places it.
        const eye = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld)
        facing = Math.atan2(eye.x - spot.x, eye.z - spot.z)
        placed.visible = true
        place()
      })
      session = s
      overlay.hidden = false
      await renderer.xr.setSession(s)
      const viewer = await s.requestReferenceSpace('viewer')
      hits = await s.requestHitTestSource!({ space: viewer, entityTypes: ['plane', 'point'] })
      say('')
    } catch (e) {
      if (s) await s.end().catch(() => {})
      start.disabled = false
      const err = e as Error
      say(err.name === 'NotAllowedError' || err.name === 'SecurityError' ? 'Chrome did not get permission for AR. Allow it in the site settings (the icon left of the address) and try again.' : `AR did not start: ${err.message}`)
    }
  }
  start.addEventListener('click', () => void open())
  start.disabled = false
  say('Shown at real size. Placement can be off by a few centimetres, so do not measure with it.')
}

main().catch((e) => say((e as Error).message))
