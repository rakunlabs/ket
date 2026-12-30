// Try it in the offline page: the control panel, the mouse and the physics
// world, the same code as in Ket (try-world.ts, rig-run.ts).

import * as THREE from 'three'
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js'

import type { MeshData } from '../engine/kernel'
import type { V3 } from '../engine/motion'
import { initPhysics, type Pose } from '../engine/physics'
import { controlRange, createRigRun } from '../engine/rig-run'
import { createTryWorld } from '../engine/try-world'
import { onLine } from '../engine/vec3'
import type { ViewerRig } from '../engine/viewer-html'

export interface RigPage {
  step(dt: number): void
  poses(): Map<string, Pose>
  stop(): void
}

interface Host {
  panel: HTMLElement
  canvas: HTMLCanvasElement
  camera: THREE.PerspectiveCamera
  model: THREE.Group
  controls: OrbitControls
  restart(): void
}

const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(2)).replace(/^-(0\.?0*)$/, '$1')

export async function startRig(spec: ViewerRig, meshes: Pick<MeshData, 'name' | 'vertices' | 'triangles'>[], host: Host): Promise<RigPage> {
  await initPhysics()
  const rig = spec.plan.rig!
  const full = meshes.map((m) => ({ ...m, faceGroups: Uint32Array.from(spec.faces[m.name] ?? []) }) as MeshData)
  const world = createTryWorld(full, spec.plan, spec.weights, { held: rig.held })
  const run = createRigRun(rig, world)
  const { panel, canvas, camera, model } = host
  const off = new AbortController()
  const on = (t: EventTarget, ev: string, f: (e: PointerEvent) => void) => t.addEventListener(ev, f as EventListener, { signal: off.signal })

  // ── Panel ──
  panel.replaceChildren()
  panel.hidden = false
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag)
    Object.assign(e, props)
    e.append(...kids)
    return e
  }
  panel.append(el('b', { textContent: rig.title ?? 'Control panel' }))
  for (const c of rig.controls) {
    const name = c.label ?? c.name
    const start = run.controls()[c.name]
    const [lo, hi] = controlRange(c)
    if (c.kind === 'switch') {
      const b = el('button', { type: 'button', textContent: start ? 'on' : 'off', className: start ? 'on' : '' })
      b.setAttribute('aria-label', name)
      on(b, 'click', () => {
        const v = run.controls()[c.name] ? 0 : 1
        run.set(c.name, v)
        b.textContent = v ? 'on' : 'off'
        b.className = v ? 'on' : ''
      })
      panel.append(el('div', { className: 'row' }, el('span', { textContent: name }), b))
    } else if (c.kind === 'button') {
      const b = el('button', { type: 'button', textContent: name })
      const set = (v: number) => { run.set(c.name, v); b.className = v ? 'on' : '' }
      on(b, 'pointerdown', () => set(1))
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) on(b, ev, () => set(0))
      panel.append(el('div', { className: 'row' }, b))
    } else if (c.kind === 'choice') {
      const row = el('div', { className: 'row' }, el('span', { textContent: name }))
      const all = (c.options ?? []).map((o) => {
        const b = el('button', { type: 'button', textContent: o.label, className: o.value === start ? 'on' : '' })
        on(b, 'click', () => {
          run.set(c.name, o.value)
          for (const x of all) x.className = x === b ? 'on' : ''
        })
        return b
      })
      row.append(...all)
      panel.append(row)
    } else {
      const out = el('output', { textContent: `${fmt(start)} ${c.unit ?? ''}` })
      const s = el('input', { type: 'range', min: String(lo), max: String(hi), step: String(c.step ?? (hi - lo) / 200), value: String(start), ariaLabel: name })
      const set = (v: number) => { run.set(c.name, v); out.textContent = `${fmt(v)} ${c.unit ?? ''}` }
      on(s, 'input', () => set(+s.value))
      if (c.spring || c.kind === 'joystick') for (const ev of ['pointerup', 'pointercancel']) on(s, ev, () => { s.value = String(start); set(start) })
      panel.append(el('div', { className: 'row wide' }, el('div', {}, el('span', { textContent: name }), out), s))
    }
  }
  const reads = el('div', { className: 'read' })
  const outs = new Map<string, HTMLOutputElement>()
  const reading = (key: string, label: string) => {
    const o = el('output')
    outs.set(key, o)
    reads.append(el('div', { className: 'row' }, el('span', { textContent: label }), o))
  }
  for (const s of rig.sensors) if (!s.hidden) reading(`s:${s.name}`, s.label ?? s.name)
  for (const s of rig.screws) reading(`x:${s.body}`, s.body)
  if (outs.size) panel.append(reads)
  if (rig.actuators.length) {
    const stop = el('button', { type: 'button', className: 'stop', textContent: 'EMERGENCY STOP' })
    on(stop, 'click', () => {
      run.power(!run.powered)
      stop.textContent = run.powered ? 'EMERGENCY STOP' : 'power cut: click to release'
    })
    panel.append(stop)
  }
  const again = el('button', { type: 'button', textContent: 'start again' })
  on(again, 'click', () => host.restart())
  panel.append(el('div', { className: 'row' }, again), el('div', { textContent: rig.screws.length ? 'drag a part to pull it, a screw to turn it' : 'drag a part to pull it' }))
  const show = () => {
    const now = run.sensors()
    for (const s of rig.sensors) {
      const o = outs.get(`s:${s.name}`)
      if (o) o.textContent = s.kind === 'touch' ? (now[s.name] ? 'yes' : 'no') : `${fmt(now[s.name])} ${s.unit ?? ''}`
    }
    for (const x of world.screws()) outs.get(`x:${x.body}`)!.textContent = x.state === 'loose' ? `${fmt(x.gap)} mm to go` : x.state === 'out' ? 'out' : `${x.state === 'yielded' ? 'yielded, ' : ''}${fmt(x.clamp)} N`
  }

  // ── Mouse ──
  const ndc = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect()
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
  }
  const ray = new THREE.Raycaster()
  let pull: THREE.Plane | undefined
  let twist: { body: string; axis: V3; origin: V3; sum: number; from: number; sign: number; last: number } | undefined
  const angleAt = (e: PointerEvent, origin: V3) => {
    const c = new THREE.Vector3(...origin).project(camera)
    const p = ndc(e)
    return Math.atan2(p.y - c.y, (p.x - c.x) * camera.aspect)
  }
  const letGo = () => {
    pull = undefined
    twist = undefined
    world.release()
    world.turn(undefined)
    host.controls.enabled = true
  }
  // Before OrbitControls, which listens on the canvas too.
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    ray.setFromCamera(ndc(e), camera)
    const hit = ray.intersectObjects(model.children, true).find((h) => h.object.userData.body)
    const name = hit?.object.parent?.userData.name as string | undefined
    if (!hit || !name) return
    const at = hit.point.toArray() as V3
    const j = world.threaded(name) ? world.joint(name) : undefined
    if (j && world.turn(name, 0, 2)) {
      const view = camera.getWorldDirection(new THREE.Vector3())
      const left = world.threaded(name)?.left ? -1 : 1
      // Around the axis at the height it was taken: a screw's head, not the seat below it.
      const origin = onLine(at, j.origin, j.axis)
      twist = { body: name, axis: j.axis, origin, sum: 0, from: j.amount, sign: left * (new THREE.Vector3(...j.axis).dot(view) > 0 ? -1 : 1), last: angleAt(e, origin) }
    } else if (world.grab(name, at)) pull = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point)
    else return
    host.controls.enabled = false
    canvas.setPointerCapture(e.pointerId)
  }, { capture: true, signal: off.signal })
  on(canvas, 'pointermove', (e) => {
    if (twist) {
      const a = angleAt(e, twist.origin)
      twist.sum += twist.sign * Math.atan2(Math.sin(a - twist.last), Math.cos(a - twist.last)) * (180 / Math.PI)
      twist.last = a
      // Past a stop the hand slips, so turning back answers at once.
      const now = (world.joint(twist.body)?.amount ?? 0) - twist.from
      if (world.threaded(twist.body)?.stuck) twist.sum = Math.max(now - 180, Math.min(now + 180, twist.sum))
      world.turn(twist.body, twist.sum, 2)
    } else if (pull) {
      ray.setFromCamera(ndc(e), camera)
      const p = ray.ray.intersectPlane(pull, new THREE.Vector3())
      if (p) world.drag(p.toArray() as V3)
    }
  })
  on(canvas, 'pointerup', letGo)
  on(canvas, 'pointercancel', letGo)

  return {
    step(dt) {
      run.step(Math.min(dt, 0.05))
      show()
    },
    poses: () => world.poses(),
    stop() {
      off.abort()
      letGo()
      panel.hidden = true
      world.dispose()
    },
  }
}

;(window as unknown as { KET_RIG: typeof startRig }).KET_RIG = startRig
