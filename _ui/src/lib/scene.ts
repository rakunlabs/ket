// Three.js scene for the model: the interactive viewport and offscreen
// renders for agents (fixed camera views, highlights, section cuts).

import { samplesIn } from './lasso'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'

import type { Pcb } from '../engine/doc'
import type { MeshData, SketchLines } from '../engine/kernel'
import type { BoardState } from '../engine/pcb/state'
import { boardCopper, disposeCopper } from './board3d'
import { isBoardBody } from '../engine/kernel/types'
import type { RenderOptions } from '../engine/registry'
import { GroundGrid } from './ground-grid'
import { moduleObject, sketchFill, sketchLines } from './sketch-look'
import type { DrawnModule } from '../engine/plan'
import { drawDims, dropOverlaps, faceCamera, layoutDims } from './dim-draw'
import type { PlacedModel } from './models'
import { computeUV, decalObjects, disposeEnvironment, environment, needsUV, pbrMaterial, REAL_LIGHT } from './materials'
import { addSectionCaps, backdrop, placeCap, type QualityTier, sectionCaps, setTraceResolution, Studio, traceObject } from './studio'
import { muxWebm, type WebmFrame } from './webm'
import { drawChartStack } from '../engine/chart-draw'
import { hex } from './theme.svelte'

/** A section plane: everything on the + side of axis = at is cut away (flip: the − side). */
export interface Section {
  axis: 'X' | 'Y' | 'Z'
  at: number
  flip?: boolean
}

const AXES = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) }

/** Where the always-present section plane sits when there is no section: it clips nothing. */
const PLANE_OFF = 1e9
/** The viewport's section planes (always on its materials; cuts are filled by caps). */
const VIEWPORT_PLANES = new WeakSet<THREE.Plane>()
/** Seconds a body takes to fade to a ghost (isolate) or back. */
const GHOST_FADE = 0.45
const GHOST_OPACITY = 0.12
const GHOST_COLOR = new THREE.Color(0x9a9ca3)

/** A see-through grey for isolate; every ghost uses the same program (color and opacity are uniforms). */
function ghostMaterial(color: THREE.Color, clip: THREE.Plane[]): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: color.clone(),
    transparent: true,
    opacity: 1,
    depthWrite: false,
    metalness: 0.05,
    roughness: 0.7,
    side: THREE.DoubleSide,
    clippingPlanes: clip,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  })
}

/** Sets plane so that what lies on the cut side of the section is clipped (three keeps n·p + c ≥ 0). */
function sectionPlane(plane: THREE.Plane, s: Section) {
  const side = s.flip ? 1 : -1
  plane.normal.copy(AXES[s.axis]).multiplyScalar(side)
  plane.constant = -side * s.at
}

// Live view colours come from the theme (app.css --view-*); the agent's
// offscreen renders keep a fixed light palette so a model always sees the
// same kind of picture.
let BODY = 0xa9aaa2
let HIGHLIGHT = 0xfbff81
let SELECTED = 0xfbff81
let EDGE = 0x3a3a36
let PAPER = 0xf3f3ef
let SKETCH = 0xc8603f
/** Size of the drawing being made, px (sketch outlines have a constant width on it). */
const VIEW_SIZE = new THREE.Vector2(1, 1)
const RENDER = { bg: 0xffffff, body: 0xa9aaa2, highlight: 0xfbff81, edge: 0x3a3a36, grid: 0xd2d2ca, gridMinor: 0xe8e8e2 }

export interface Pick {
  name: string
  face: number
  point: [number, number, number]
  /** What the point snapped to; absent for a plain surface point. */
  snap?: SnapKind
}

export type SnapKind = 'vertex' | 'midpoint' | 'center' | 'edge'

/**
 * normal: CAD view, plain colors and edges (materials show their base color).
 * realistic: PBR materials, decals, environment reflections, no edges.
 * wireframe: edges only. xray: see-through bodies with edges. sketch: light
 * bodies with coloured outlines, the edges behind them faint.
 */
export type Shading = 'normal' | 'realistic' | 'wireframe' | 'xray' | 'sketch'

type V3 = [number, number, number]

/** Snap targets of a body, from its B-rep edges. */
export interface Snaps {
  vertex: V3[]
  midpoint: V3[]
  center: V3[]
  /** Edge polylines, for the nearest point on an edge. */
  lines: V3[][]
}

export class Scene3D {
  readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  readonly renderer: THREE.WebGLRenderer
  readonly controls: OrbitControls
  private model = new THREE.Group()
  private helpers = new THREE.Group()
  private grid = new GroundGrid()
  private disposed = false
  private framed = false
  private selected: string | undefined
  private meshes: MeshData[] = []
  private sketches: SketchLines[] = []
  private sketchGroup = new THREE.Group()
  private partGroup = new THREE.Group()
  private copperGroup = new THREE.Group()
  private copper: { pcb: Pcb; st: BoardState } | undefined
  private measureGroup = new THREE.Group()
  private parts: PlacedModel[] = []
  /** Modules of the plan drawn as a sketch (display only). */
  private planGroup = new THREE.Group()
  private plan: DrawnModule[] = []
  private snaps = new Map<string, Snaps>()
  private snapMarker: THREE.Object3D | undefined
  /** Show real part models instead of the part_* blocks. */
  realParts = true
  /** PCB-only view: the board, its parts and copper; every other body and sketch is hidden (display only). */
  private boardOnly = false
  /** Skip drawing while the view is not on screen. */
  paused = false
  private shading: Shading = 'normal'

  private poses: Map<string, { t: [number, number, number]; q: [number, number, number, number] }> | undefined

  /** Moves body groups to poses (playback); undefined puts every body back where it was built. */
  setPoses(poses: Map<string, { t: [number, number, number]; q: [number, number, number, number] }> | undefined) {
    this.poses = poses
    this.placeBodies()
  }

  /** Soft bodies in Play: the attributes their geometry was built with (keyed by geometry, so a body rebuilt mid-play starts fresh). */
  private builtAttributes = new WeakMap<THREE.BufferGeometry, { position: THREE.BufferAttribute; normal: THREE.BufferAttribute; shown: Map<THREE.Object3D, boolean> }>()
  private deformedNames = new Set<string>()

  /** Soft bodies in Play: new vertex positions per body (world mm); undefined puts them back. */
  setDeformed(d: Map<string, Float32Array> | undefined) {
    for (const o of this.model.children) {
      const name = o.userData.name as string
      const v = d?.get(name)
      if (!v && !this.deformedNames.has(name)) continue
      const body = o.children.find((c): c is THREE.Mesh => c instanceof THREE.Mesh && !!c.userData.body)
      if (!body) continue
      const geo = body.geometry as THREE.BufferGeometry
      const built = this.builtAttributes.get(geo)
      if (v) {
        if (!built && v.length !== geo.getAttribute('position').array.length) continue
        let pos = geo.getAttribute('position') as THREE.BufferAttribute
        if (!built) {
          // The built attributes share their arrays with the session's meshes: never write into them.
          // What was shown (a ghosted body hides its edges) comes back as it was.
          const shown = new Map(o.children.filter((c) => c !== body).map((c) => [c, c.visible] as const))
          this.builtAttributes.set(geo, { position: pos, normal: geo.getAttribute('normal') as THREE.BufferAttribute, shown })
          pos = new THREE.BufferAttribute(new Float32Array(v.length), 3)
          geo.setAttribute('position', pos)
          geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(v.length), 3))
        }
        ;(pos.array as Float32Array).set(v)
        pos.needsUpdate = true
        // Edges and decals do not bend with the body.
        for (const c of o.children) if (c !== body) c.visible = false
        geo.computeVertexNormals()
      } else {
        if (!built) continue
        for (const [c, shown] of built.shown) c.visible = shown
        geo.setAttribute('position', built.position)
        geo.setAttribute('normal', built.normal)
        this.builtAttributes.delete(geo)
      }
      geo.computeBoundingSphere()
      geo.computeBoundingBox()
    }
    this.deformedNames = new Set(d?.keys() ?? [])
  }

  // ── Inspect: exploded view and hand-moved bodies (display only) ──────
  /** 0 = assembled, 1 = fully exploded (doc.explode offsets). */
  private explodeT = 0
  /** Bodies the user dragged in inspect mode: extra display offset. */
  private moved = new Map<string, THREE.Vector3>()
  /** Each finished drag, so Ctrl+Z in inspect undoes moves and not the design. */
  private moveHistory: { name: string; before: THREE.Vector3 | undefined }[] = []
  private dragStart: { name: string; before: THREE.Vector3 | undefined } | undefined
  private gizmo: TransformControls | undefined
  private gizmoTarget: string | undefined
  /** Called when the user drags a body (inspect mode). */
  onMoved: (() => void) | undefined

  setExplode(t: number) {
    const next = Math.max(0, Math.min(1, t))
    if (next === this.explodeT) return
    this.explodeT = next
    this.placeBodies()
    this.fitStudio()
  }

  get exploded() {
    return this.explodeT
  }

  /** Display offset of a body now: exploded view × t, plus where the user dragged it. */
  private offsetOf(name: string): THREE.Vector3 {
    const v = new THREE.Vector3()
    const e = this.meshes.find((m) => m.name === name)?.explode
    if (e && this.explodeT) v.set(e[0], e[1], e[2]).multiplyScalar(this.explodeT)
    const d = this.moved.get(name)
    if (d) v.add(d)
    return v
  }

  private bedGroup = new THREE.Group()
  private onBed: Map<string, { t: V3; q: [number, number, number, number] }> | undefined

  /**
   * The parts as they lie on the printer's plates (plan_print), side by side,
   * with everything that is not printed hidden; undefined goes back to the
   * assembly. Display only.
   */
  setPrintBed(plan: import('../engine/print-plan').PrintPlan | undefined) {
    if (!plan && !this.onBed) return
    for (const o of [...this.bedGroup.children]) {
      this.bedGroup.remove(o)
      disposeTree(o)
    }
    if (!plan) {
      this.onBed = undefined
      this.showPlan()
    } else {
      const [w, d] = plan.bed
      this.planGroup.visible = false
      this.onBed = new Map(plan.placements.flatMap((p) => p.bodies.map((n) => [n, { q: p.q, t: [p.t[0] + p.plate * (w + 30), p.t[1], p.t[2]] as V3 }] as const)))
      for (let i = 0; i < Math.max(1, plan.plates); i++) {
        const pts: THREE.Vector3[] = []
        for (let x = 0; x <= w + 1e-6; x += w / Math.round(w / 20)) pts.push(new THREE.Vector3(x, 0, 0), new THREE.Vector3(x, d, 0))
        for (let y = 0; y <= d + 1e-6; y += d / Math.round(d / 20)) pts.push(new THREE.Vector3(0, y, 0), new THREE.Vector3(w, y, 0))
        const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.4 }))
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ color: EDGE, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }))
        plate.position.set(w / 2, d / 2, -0.05)
        lines.add(plate)
        lines.position.x = i * (w + 30)
        this.bedGroup.add(lines)
      }
    }
    for (const g of [this.sketchGroup, this.partGroup, this.copperGroup]) g.visible = !plan
    this.placeBodies()
    this.frame()
  }

  private step: { present: Set<string>; adds: Set<string> } | undefined

  /** A build step: only what is there so far, the new parts tinted; undefined shows everything. Display only. */
  setStep(s: { present: string[]; adds: string[]; view?: string } | undefined) {
    if (!s && !this.step) return
    const first = !this.step
    this.step = s && { present: new Set(s.present), adds: new Set(s.adds) }
    this.setMeshes(this.meshes)
    this.showPlan()
    if (s) {
      const shot = this.shotOf(s.view, first ? undefined : s.present)
      this.camera.position.copy(shot.position)
      this.controls.target.copy(shot.target)
      this.controls.update()
      this.updateClipping()
    }
  }

  /** Puts every body (and part model) at its pose plus its display offset. */
  private placeBodies() {
    if (this.onBed) {
      for (const o of this.model.children) {
        const p = this.onBed.get(o.userData.name as string)
        o.visible = !!p
        if (!p) continue
        o.quaternion.set(...p.q)
        o.position.set(...p.t)
      }
      return
    }
    const step = this.step
    for (const o of this.model.children) o.visible = !step || step.present.has(o.userData.name as string)
    if (step) for (const o of this.partGroup.children) o.visible = step.present.has(o.userData.name as string)
    this.copperGroup.visible = !step || step.present.has('board')
    for (const o of this.model.children) {
      const name = o.userData.name as string
      const p = this.poses?.get(name)
      const off = this.offsetOf(name)
      if (p) {
        o.quaternion.set(p.q[0], p.q[1], p.q[2], p.q[3])
        o.position.set(p.t[0] + off.x, p.t[1] + off.y, p.t[2] + off.z)
      } else {
        o.quaternion.identity()
        o.position.copy(off)
      }
    }
    for (const o of this.partGroup.children) {
      const base = o.userData.base as THREE.Vector3 | undefined
      if (!base) continue
      const turn = (o.userData.turn ??= o.quaternion.clone()) as THREE.Quaternion
      const p = this.poses?.get(o.userData.name as string)
      o.position.copy(base)
      o.quaternion.copy(turn)
      if (p) {
        const q = new THREE.Quaternion(...p.q)
        o.position.applyQuaternion(q).add(new THREE.Vector3(...p.t))
        o.quaternion.premultiply(q)
      }
      o.position.add(this.offsetOf(o.userData.name as string))
    }
    const board = this.poses?.get('board')
    for (const o of this.copperGroup.children) {
      o.position.copy(this.offsetOf('board'))
      o.quaternion.identity()
      if (!board) continue
      o.quaternion.set(...board.q)
      o.position.add(new THREE.Vector3(...board.t))
    }
    this.placeTraces()
  }

  /** Inspect mode: a move gizmo on the picked body; dragging it never changes the document. */
  inspect(name: string | undefined) {
    if (!this.gizmo) {
      this.gizmo = new TransformControls(this.camera, this.canvas)
      this.gizmo.setMode('translate')
      this.gizmo.setSize(0.8)
      this.gizmo.addEventListener('dragging-changed', (e) => {
        const dragging = (e as unknown as { value: boolean }).value
        this.controls.enabled = !dragging
        if (dragging && this.gizmoTarget) {
          this.dragStart = { name: this.gizmoTarget, before: this.moved.get(this.gizmoTarget)?.clone() }
        } else if (!dragging && this.dragStart) {
          const after = this.moved.get(this.dragStart.name)
          const same = after && this.dragStart.before ? after.equals(this.dragStart.before) : !after && !this.dragStart.before
          if (!same) this.moveHistory.push(this.dragStart)
          this.dragStart = undefined
        }
      })
      this.gizmo.addEventListener('objectChange', () => {
        const o = this.gizmo!.object
        if (!o || !this.gizmoTarget) return
        // The dragged object sits at offset; keep the hand-moved part of it.
        const explode = this.meshes.find((m) => m.name === this.gizmoTarget)?.explode
        const base = (o.userData.base as THREE.Vector3 | undefined) ?? new THREE.Vector3()
        const ex = explode ? new THREE.Vector3(...explode).multiplyScalar(this.explodeT) : new THREE.Vector3()
        this.moved.set(this.gizmoTarget, o.position.clone().sub(base).sub(ex))
        // Part models follow their block, and copper follows the board.
        this.placeBodies()
        this.onMoved?.()
      })
      this.scene.add(this.gizmo.getHelper())
    }
    this.gizmoTarget = name
    const o = name ? [...this.model.children, ...this.partGroup.children].find((c) => c.userData.name === name) : undefined
    if (o) this.gizmo.attach(o)
    else this.gizmo.detach()
  }

  /** Puts hand-moved bodies back (and leaves inspect). */
  resetMoved() {
    this.moved.clear()
    this.moveHistory = []
    this.gizmo?.detach()
    this.gizmoTarget = undefined
    this.placeBodies()
  }

  /** Takes back the last drag in inspect mode; false when there is none. */
  undoMove(): boolean {
    const last = this.moveHistory.pop()
    if (!last) return false
    if (last.before) this.moved.set(last.name, last.before)
    else this.moved.delete(last.name)
    this.placeBodies()
    this.onMoved?.()
    return true
  }

  get movedCount() {
    return this.moved.size
  }

  /** Display offsets now (for render of what the user sees). */
  displayOffsets(): Record<string, [number, number, number]> {
    const out: Record<string, [number, number, number]> = {}
    for (const m of this.meshes) {
      const v = this.offsetOf(m.name)
      if (v.lengthSq() > 1e-9) out[m.name] = [v.x, v.y, v.z]
    }
    return out
  }

  setShading(s: Shading) {
    if (s === this.shading) return
    this.shading = s
    this.applyLighting()
    this.setMeshes(this.meshes)
  }

  // ── Section, isolate (display only) ─────────────────────────────────
  private section: Section | undefined
  /**
   * The section plane is always on the materials; with no section it sits
   * where it clips nothing. Turning a section on or off then only moves the
   * plane: no material changes, so no shader is compiled mid-animation.
   */
  private plane = (() => {
    const p = new THREE.Plane(new THREE.Vector3(0, 0, 1), PLANE_OFF)
    VIEWPORT_PLANES.add(p)
    return p
  })()
  private clip: THREE.Plane[] = [this.plane]
  private capGroup = new THREE.Group()
  private caps: THREE.Mesh[] = []
  /** Bodies drawn solid; the rest become faint ghosts. Empty = everything solid. */
  private isolated = new Set<string>()

  /** Cuts the view at a plane (undefined removes the cut); the cut faces are filled. */
  setSection(s: Section | undefined) {
    const cur = this.section
    if (!s && !cur) return
    if (s && cur && s.axis === cur.axis && s.at === cur.at && !!s.flip === !!cur.flip) return
    const toggled = !!s !== !!cur
    this.section = s
    if (s) sectionPlane(this.plane, s)
    else {
      this.plane.normal.set(0, 0, 1)
      this.plane.constant = PLANE_OFF
    }
    if (toggled) this.rebuildCaps()
    else this.placeCaps()
  }

  /** Draws only these bodies solid and the rest as ghosts (they fade); an empty list shows everything. */
  setIsolate(names: string[]) {
    const next = new Set(names)
    if (next.size === this.isolated.size && [...next].every((n) => this.isolated.has(n))) return
    this.isolated = next
    this.retargetGhosts()
  }

  /** Each body fades toward its ghost state (isolate); new bodies start where they should be. */
  private retargetGhosts() {
    for (const o of this.model.children) {
      const mesh = o.children.find((c) => c.userData.body) as THREE.Mesh | undefined
      if (!mesh) continue
      const target = this.isolated.size > 0 && !this.isolated.has(o.userData.name) ? 1 : 0
      const st = (mesh.userData.ghostState ??= { g: target, target }) as { g: number; target: number }
      st.target = target
      this.applyGhost(o, mesh)
    }
    for (const o of this.partGroup.children) o.visible = !(this.isolated.size > 0 && !this.isolated.has(o.userData.name))
  }

  /** Advances the ghost fades by dt seconds. */
  private stepGhosts(dt: number) {
    for (const o of this.model.children) {
      const mesh = o.children.find((c) => c.userData.body) as THREE.Mesh | undefined
      const st = mesh?.userData.ghostState as { g: number; target: number } | undefined
      if (!mesh || !st || st.g === st.target) continue
      const step = dt / GHOST_FADE
      st.g = st.target > st.g ? Math.min(st.target, st.g + step) : Math.max(st.target, st.g - step)
      this.applyGhost(o, mesh)
    }
  }

  /**
   * Shows a body at its ghost level: its own material when solid, else a
   * see-through grey that fades in. The ghost material is made once per body
   * and shares one compiled program with every other ghost.
   */
  private applyGhost(group: THREE.Object3D, mesh: THREE.Mesh) {
    const st = mesh.userData.ghostState as { g: number; target: number }
    const ud = mesh.userData
    ud.solidMat ??= mesh.material
    ud.ownSeeThrough ??= !!ud.seeThrough
    ud.ownOrder ??= mesh.renderOrder
    const solid = ud.solidMat as THREE.MeshStandardMaterial
    const ghosted = st.g > 0
    if (!ghosted) {
      mesh.material = solid
      ud.seeThrough = ud.ownSeeThrough
      mesh.castShadow = !ud.ownSeeThrough
      mesh.renderOrder = ud.ownOrder
    } else {
      const ghost = (ud.ghostMat ??= ghostMaterial(solid.color ?? new THREE.Color(BODY), this.clip)) as THREE.MeshStandardMaterial
      const e = st.g * st.g * (3 - 2 * st.g)
      const own = solid.transparent ? solid.opacity : 1
      ghost.opacity = own + (Math.min(own, GHOST_OPACITY) - own) * e
      ghost.color.copy(solid.color ?? new THREE.Color(BODY)).lerp(GHOST_COLOR, e)
      mesh.material = ghost
      ud.seeThrough = true
      mesh.castShadow = false
      mesh.renderOrder = 2
    }
    // Edges, decals and section caps belong to the solid body.
    const show = st.g < 0.5
    for (const c of group.children) if (c !== mesh) c.visible = show
    for (const cap of this.caps) if (cap.userData.body === group.userData.name) cap.visible = show
  }

  /** The camera now, as a shot (where a tour glides from). */
  cameraShot(): { target: THREE.Vector3; position: THREE.Vector3 } {
    return { target: this.controls.target.clone(), position: this.camera.position.clone() }
  }

  // ── Motion traces (display only) ───────────────────────────────────
  private traceGroup = (() => {
    const g = new THREE.Group()
    g.userData.noAO = true
    return g
  })()
  private traceKey = ''

  /**
   * Shows motion traces: each path as a line, and a dot that rides with its
   * body (it follows the body's pose in Play and its explode offset).
   */
  setTraces(traces: { name: string; body: string; color: string; points: [number, number, number][]; at: [number, number, number] }[]) {
    const key = JSON.stringify(traces.map((t) => [t.name, t.color, t.points.length, t.points[0], t.points[t.points.length - 1], t.at]))
    if (key === this.traceKey) return
    this.traceKey = key
    for (const o of [...this.traceGroup.children]) {
      this.traceGroup.remove(o)
      disposeTree(o)
    }
    const size = this.renderer.getSize(new THREE.Vector2())
    for (const t of traces) {
      const g = traceObject(t.points, t.color, 2.5, { w: size.x, h: size.y }, t.at)
      g.userData.body = t.body
      g.userData.at = t.at
      this.traceGroup.add(g)
    }
    this.placeTraces()
  }

  /** The dots ride with their bodies; the whole trace moves with the body's explode offset. */
  private placeTraces() {
    for (const g of this.traceGroup.children) {
      const body = g.userData.body as string
      const off = this.offsetOf(body)
      // The path is in world space at the built pose; the body's explode or drag moves all of it.
      for (const c of g.children) if (c.userData.trace) c.position.copy(off)
      const dot = g.children.find((c) => c.userData.traceDot)
      if (!dot) continue
      const o = this.model.children.find((c) => c.userData.name === body)
      if (!o) continue
      o.updateMatrixWorld()
      dot.position.copy(new THREE.Vector3(...(g.userData.at as V3)).applyMatrix4(o.matrixWorld))
    }
  }

  /**
   * Compiles what a tour switches to (ghost, cap and stencil materials, the
   * studio passes) before it starts, in parallel where the browser can, so
   * the tour does not stall on its first section or isolate.
   */
  async warm() {
    const tmp = new THREE.Group()
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ clippingPlanes: this.clip, side: THREE.DoubleSide }))
    const ghost = new THREE.Mesh(geo, ghostMaterial(new THREE.Color(BODY), this.clip))
    // Shadows are part of a program's key: match the bodies that will use it.
    ghost.receiveShadow = true
    const { stencil, cap } = sectionCaps(body, this.plane, BODY, 0)
    tmp.add(ghost, cap, ...stencil)
    // Off screen but inside the frustum test: compile does not draw anything.
    tmp.position.copy(this.controls.target)
    this.scene.add(tmp)
    try {
      await this.renderer.compileAsync(this.scene, this.camera)
    } catch {
      // Older drivers: compiled on first use instead.
    }
    this.scene.remove(tmp)
    geo.dispose()
    for (const m of [body, ghost, cap, ...stencil]) (m.material as THREE.Material).dispose()
  }

  private placeCaps() {
    if (!this.caps.length) return
    const box = new THREE.Box3().setFromObject(this.model)
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
    const r = box.isEmpty() ? 100 : box.getSize(new THREE.Vector3()).length() / 2
    for (const cap of this.caps) placeCap(cap, this.plane, c, r)
  }

  /** The model's box as built (for the section slider). */
  bounds(): { min: V3; max: V3 } | undefined {
    const box = new THREE.Box3()
    for (const o of this.model.children) {
      const mesh = o.children.find((c) => c.userData.body) as THREE.Mesh | undefined
      if (!mesh) continue
      mesh.geometry.computeBoundingBox()
      box.union(mesh.geometry.boundingBox!)
    }
    return box.isEmpty() ? undefined : { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] }
  }

  private rebuildCaps() {
    for (const o of [...this.capGroup.children]) {
      this.capGroup.remove(o)
      disposeTree(o)
    }
    for (const o of this.model.children) {
      for (const c of [...o.children])
        if (c.userData.capHelper) {
          o.remove(c)
          ;((c as THREE.Mesh).material as THREE.Material).dispose()
        }
    }
    this.caps = []
    if (!this.section) return
    // Caps sit in world space; the body may be moved (explode, play), so they follow its built place only.
    this.caps = addSectionCaps(this.model, this.plane, this.capGroup, (m) => ((m.userData.solidMat ?? m.material) as THREE.MeshStandardMaterial).color)
    this.placeCaps()
    // Ghosted bodies get no caps.
    for (const o of this.model.children) {
      const mesh = o.children.find((c) => c.userData.body) as THREE.Mesh | undefined
      if (mesh?.userData.ghostState) this.applyGhost(o, mesh)
    }
  }

  /** Shows only the PCB (board, parts, copper) or everything again; frames what is shown. */
  setBoardOnly(on: boolean) {
    if (on === this.boardOnly) return
    this.boardOnly = on
    this.sketchGroup.visible = !on
    this.showPlan()
    this.setMeshes(this.meshes)
    this.frame(undefined, on ? this.meshes.map((m) => m.name).filter(isBoardBody) : undefined)
  }

  private lights = new THREE.Group()
  /** Shadows and ambient occlusion of the realistic view; made the first time it is used. */
  private studio: Studio | undefined

  /** CAD shading is flat and even; realistic uses the studio: environment, tone mapping, a floor shadow and AO. */
  private applyLighting() {
    const real = this.shading === 'realistic'
    this.renderer.toneMapping = real ? REAL_LIGHT.toneMapping : THREE.NoToneMapping
    this.renderer.toneMappingExposure = real ? REAL_LIGHT.exposure : 1
    this.scene.environment = real ? environment(this.renderer) : null
    this.scene.environmentIntensity = REAL_LIGHT.env
    const [hemi, sun, fill] = this.lights.children as [THREE.HemisphereLight, THREE.DirectionalLight, THREE.DirectionalLight]
    hemi.intensity = real ? REAL_LIGHT.hemi : 1.6
    // In the studio its sun casts the shadow and replaces this one.
    sun.intensity = real ? 0 : 1.6
    fill.intensity = real ? REAL_LIGHT.fill : 0.5
    if (real && !this.studio) {
      this.studio = new Studio(this.renderer, this.scene, this.camera)
      this.studio.setClip(this.clip)
      if (this.qualityPref !== 'auto') this.studio.setQuality(this.qualityPref)
      this.fitCanvasStudio()
    }
    this.studio?.enable(real)
    this.grid.visible = !real
    this.showPlan()
    this.applyBackground()
    this.fitStudio()
  }

  private applyBackground() {
    this.scene.background = this.shading === 'realistic' ? backdrop() : new THREE.Color(hex('--view-bg'))
  }

  private outlineSize = new THREE.Vector2(1, 1)

  /** Draws these modules of the plan as a sketch. */
  setPlan(modules: DrawnModule[]) {
    this.plan = modules
    for (const o of [...this.planGroup.children]) {
      this.planGroup.remove(o)
      disposeTree(o)
    }
    for (const m of modules) this.planGroup.add(moduleObject(m, PAPER, this.outlineSize, this.clip))
    this.showPlan()
    if (!this.framed && modules.length) {
      if (this.canvas.clientWidth && this.canvas.clientHeight) this.frame()
      else this.frameWhenSized = true
      this.framed = true
    }
  }

  /** The sketch is part of the design view only, not of the studio, the print bed, a build step or the PCB. */
  private showPlan() {
    this.planGroup.visible = this.shading !== 'realistic' && !this.onBed && !this.step && !this.boardOnly
  }

  /** Where a ray through the pointer meets a plane; undefined when it runs along or away from it. */
  onPlane(clientX: number, clientY: number, origin: V3, normal: V3): V3 | undefined {
    const r = this.canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), this.camera)
    const p = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...normal), new THREE.Vector3(...origin)), new THREE.Vector3())
    return p ? [p.x, p.y, p.z] : undefined
  }

  /** Puts the studio floor under the model and its sun around it. */
  private fitStudio() {
    if (!this.studio || this.shading !== 'realistic') return
    const box = new THREE.Box3()
    for (const g of [this.model, this.partGroup]) for (const o of g.children) if (o.visible) box.expandByObject(o)
    this.studio.fit(box, REAL_LIGHT.sun)
  }

  private fitCanvasStudio() {
    const size = this.renderer.getSize(new THREE.Vector2())
    // AO at full retina resolution costs four times as much for little gain.
    this.studio?.setSize(size.x, size.y, Math.min(this.renderer.getPixelRatio(), 1.5))
  }

  // ── Quality (realistic view) ───────────────────────────────────────
  /** 'auto' steps down a tier when frames are slow and back up when there is headroom. */
  private qualityPref: QualityTier | 'auto' = 'auto'
  private frameTimes: number[] = []
  private lastSwitch = 0
  /** Called when auto changes the tier (the viewport shows it). */
  onQuality: ((tier: QualityTier) => void) | undefined

  setQuality(q: QualityTier | 'auto') {
    this.qualityPref = q
    this.frameTimes = []
    if (q !== 'auto') this.studio?.setQuality(q)
    this.onQuality?.(this.quality)
  }

  get quality(): QualityTier {
    return this.studio?.quality ?? 'high'
  }

  /**
   * Auto quality: the median frame time over the last second. Over 28 ms
   * (under ~35 fps) a tier down; under 12 ms at a lower tier, a tier up. It
   * waits 3 s after each switch so the new tier is measured, not the change.
   */
  private adaptQuality(dtMs: number) {
    if (this.qualityPref !== 'auto' || !this.studio || this.shading !== 'realistic') return
    const ft = this.frameTimes
    ft.push(dtMs)
    if (ft.length < 60) return
    const sorted = [...ft].sort((a, b) => a - b)
    const median = sorted[ft.length >> 1]
    ft.length = 0
    const now = performance.now()
    if (now - this.lastSwitch < 3000) return
    const tiers: QualityTier[] = ['high', 'medium', 'low']
    const i = tiers.indexOf(this.studio.quality)
    // A hidden or backgrounded tab reports huge gaps: those are not slow frames.
    if (median > 200) return
    let next = i
    if (median > 28 && i < tiers.length - 1) next = i + 1
    else if (median < 12 && i > 0) next = i - 1
    if (next === i) return
    this.lastSwitch = now
    this.studio.setQuality(tiers[next])
    this.onQuality?.(tiers[next])
  }

  constructor(private canvas: HTMLCanvasElement) {
    // A reversed depth buffer keeps depth precision even at any zoom, so
    // nearby faces do not fight; three falls back where it is unsupported.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, preserveDrawingBuffer: true, reversedDepthBuffer: true, logarithmicDepthBuffer: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.localClippingEnabled = true
    this.scene.background = new THREE.Color(0xf3f3ef)

    // Z up, like the document.
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1)
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10000)
    this.camera.up.set(0, 0, 1)
    this.camera.position.set(120, -160, 110)

    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.15

    this.lights.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.6)
    sun.position.set(80, -120, 200)
    this.lights.add(sun)
    const fill = new THREE.DirectionalLight(0xffffff, 0.5)
    fill.position.set(-100, 120, 60)
    this.lights.add(fill)
    this.scene.add(this.lights)

    this.helpers.add(this.grid)
    this.applyTheme()
    this.helpers.add(axes(30))
    this.scene.add(this.helpers)
    this.scene.add(this.model)
    this.scene.add(this.sketchGroup)
    this.scene.add(this.partGroup)
    this.scene.add(this.planGroup)
    this.scene.add(this.bedGroup)
    this.scene.add(this.copperGroup)
    this.scene.add(this.measureGroup)
    this.scene.add(this.capGroup)
    this.scene.add(this.traceGroup)

    const loop = () => {
      if (this.disposed) return
      const now = performance.now()
      const gap = now - this.lastFrame
      const dt = Math.min(0.1, gap / 1000)
      this.lastFrame = now
      if (!this.paused) {
        this.adaptQuality(gap)
        this.fitCanvas()
        this.controls.update()
        this.updateClipping()
        this.stepGhosts(dt)
        this.onFrame?.()
        if (this.studio && this.shading === 'realistic') this.studio.render()
        else this.renderer.render(this.scene, this.camera)
      } else this.frameTimes.length = 0
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  }

  private lastFrame = performance.now()

  /** Called before each drawn frame (overlays that follow the camera, the tour). */
  onFrame: (() => void) | undefined

  /**
   * Keeps the drawing buffer the size of the canvas on screen. A resize
   * observer alone misses the first layout of a tab that was hidden, and
   * a 0 × 0 canvas leaves the camera with no aspect until the next event.
   */
  private fitCanvas() {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    if (!w || !h) return
    const size = this.renderer.getSize(new THREE.Vector2())
    if (size.x !== w || size.y !== h) this.resize(w, h)
    if (this.frameWhenSized) {
      this.frameWhenSized = false
      this.frame()
    }
  }

  private frameWhenSized = false
  private radius = 100

  /**
   * Near and far follow the camera: depth precision depends on far/near,
   * so a fixed pair set at framing time either clips close-ups or makes
   * nearby faces fight (z-fighting) after zooming out.
   */
  private updateClipping() {
    const d = this.camera.position.distanceTo(this.controls.target)
    const r = Math.max(this.radius, 1)
    this.grid.follow(this.controls.target, d)
    const far = d + Math.max(r * 4 + 400, GroundGrid.reach(d))
    const near = Math.max(far / 20000, Math.min(d * 0.5, Math.max(d - r * 2, d / 50)))
    if (Math.abs(this.camera.near - near) / near > 0.05 || Math.abs(this.camera.far - far) / far > 0.05) {
      this.camera.near = near
      this.camera.far = far
      this.camera.updateProjectionMatrix()
    }
  }

  resize(w: number, h: number) {
    if (!w || !h) return
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.outlineSize.set(w, h)
    this.fitCanvasStudio()
    setTraceResolution(this.traceGroup, w, h)
  }

  dispose() {
    this.disposed = true
    this.controls.dispose()
    this.studio?.dispose()
    disposeTree(this.capGroup)
    disposeTree(this.traceGroup)
    if (this.gizmo) {
      this.gizmo.detach()
      this.scene.remove(this.gizmo.getHelper())
      this.gizmo.dispose()
    }
    for (const o of this.model.children) disposeTree(o)
    for (const g of [this.partGroup, this.sketchGroup, this.measureGroup, this.helpers, this.planGroup]) disposeTree(g)
    for (const o of this.copperGroup.children) disposeCopper(o)
    this.scene.clear()
    this.shown.clear()
    this.snaps.clear()
    this.meshes = []
    this.parts = []
    this.sketches = []
    this.copper = undefined
    // dispose() frees the resources but keeps the WebGL context until the canvas is collected, and a browser
    // only gives a page a few: a tab put to sleep must hand its context back at once.
    releaseRenderer(this.renderer)
    this.releaseShot()
  }

  /** The body objects on screen and what each was made from: a body is made again only when that changed. */
  private shown = new Map<string, { sig: string; vertices: Float32Array; colors: Float32Array | undefined; object: THREE.Group }>()

  setMeshes(meshes: MeshData[]) {
    if (meshes !== this.meshes) this.snaps.clear()
    this.meshes = meshes
    // Selecting a body, a theme change or one rebuilt feature must not upload every body's geometry to the GPU again.
    const hidden = this.hiddenBlocks()
    const look = `${this.shading}|${BODY}|${EDGE}|${SELECTED}`
    const next = new Map<string, { sig: string; vertices: Float32Array; colors: Float32Array | undefined; object: THREE.Group }>()
    for (const m of meshes) {
      if (hidden.has(m.name) || next.has(m.name)) continue
      const selected = m.name === this.selected
      const sig = `${look}|${selected}|${m.key}|${m.color}|${m.opacity}|${this.step?.adds.has(m.name) ?? false}|${m.material ? JSON.stringify(m.material) : ''}|${m.decals ? JSON.stringify(m.decals) : ''}`
      const old = this.shown.get(m.name)
      if (old && old.sig === sig && old.vertices === m.vertices && old.colors === m.colors) next.set(m.name, old)
      else next.set(m.name, { sig, vertices: m.vertices, colors: m.colors, object: bodyObject(m, this.step?.adds.has(m.name) ? HIGHLIGHT : undefined, this.clip, true, { body: BODY, edge: EDGE }, selected, environment(this.renderer), this.shading, false, this.outlineSize) })
    }
    for (const [name, old] of this.shown) {
      if (next.get(name) === old) continue
      this.model.remove(old.object)
      disposeTree(old.object)
    }
    for (const entry of next.values()) if (entry.object.parent !== this.model) this.model.add(entry.object)
    this.shown = next
    // New bodies start at the ghost level they should have (no fade on a rebuild).
    this.retargetGhosts()
    this.rebuildCaps()
    this.placeBodies()
    this.fitStudio()
    if (this.gizmoTarget) this.inspect(this.gizmoTarget)
    // A rebuilt body object dropped the marker with it.
    if (this.elements.length && this.elementMarkers.some((m) => m.parent?.parent !== this.model)) this.highlightElements(this.elements)
    if (!this.framed && meshes.length) {
      // A hidden tab has no size yet: frame once it is laid out.
      if (this.canvas.clientWidth && this.canvas.clientHeight) this.frame()
      else this.frameWhenSized = true
      this.framed = true
    } else if (meshes.length) {
      const box = new THREE.Box3().setFromObject(this.model)
      if (!box.isEmpty()) this.radius = Math.max(this.radius, box.getSize(new THREE.Vector3()).length() / 2)
    }
  }

  /** The board's tracks, pads, vias, pours and silk on its faces. */
  setCopper(pcb: Pcb | undefined, st: BoardState | undefined) {
    this.copper = pcb && st ? { pcb, st } : undefined
    for (const o of [...this.copperGroup.children]) {
      this.copperGroup.remove(o)
      disposeCopper(o)
    }
    if (this.copper) {
      try {
        this.copperGroup.add(boardCopper(this.copper.pcb, this.copper.st))
      } catch (e) {
        console.warn('board copper', e)
      }
    }
    this.placeBodies()
  }

  setParts(parts: PlacedModel[]) {
    this.parts = parts
    for (const o of [...this.partGroup.children]) {
      this.partGroup.remove(o)
      disposeTree(o)
    }
    for (const p of parts) {
      const o = partObject(p, this.clip)
      o.userData.base = o.position.clone()
      this.partGroup.add(o)
    }
    this.setMeshes(this.meshes)
  }

  /** Shows measurement points and the line between them (on top of the model). */
  setMeasure(points: [number, number, number][]) {
    for (const o of [...this.measureGroup.children]) {
      if (o === this.snapMarker) continue
      this.measureGroup.remove(o)
      disposeTree(o)
    }
    const size = this.camera.position.distanceTo(this.controls.target) / 150
    for (const p of points) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(size, 12, 8), new THREE.MeshBasicMaterial({ color: HIGHLIGHT, depthTest: false }))
      dot.position.set(...p)
      dot.renderOrder = 10
      this.measureGroup.add(dot)
    }
    if (points.length === 2) {
      const geo = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)))
      const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: HIGHLIGHT, dashSize: size * 2, gapSize: size, depthTest: false }))
      line.computeLineDistances()
      line.renderOrder = 10
      this.measureGroup.add(line)
    }
  }

  /** Screen position (CSS px in the canvas) of a world point. */
  toScreen(p: [number, number, number]): { x: number; y: number } {
    const v = new THREE.Vector3(...p).project(this.camera)
    const r = this.canvas.getBoundingClientRect()
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height }
  }

  /** Like toScreen, but undefined behind the camera or on the cut-away side of the section. */
  projectVisible(p: [number, number, number]): { x: number; y: number } | undefined {
    const w = new THREE.Vector3(...p)
    if (this.section && this.plane.distanceToPoint(w) < -1e-6) return undefined
    const v = w.project(this.camera)
    if (v.z < -1 || v.z > 1) return undefined
    const r = this.canvas.getBoundingClientRect()
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height }
  }

  /** Changes when what a world point projects to changes (camera, lens, canvas size, section). */
  viewKey(): string {
    this.camera.updateMatrixWorld()
    const m = this.camera.matrixWorld.elements
    const p = this.camera.projectionMatrix.elements
    let k = `${this.canvas.clientWidth}x${this.canvas.clientHeight}|${this.section ? `${this.plane.normal.toArray()}:${this.plane.constant}` : ''}`
    for (let i = 0; i < 16; i++) k += `,${m[i].toFixed(5)},${p[i].toFixed(5)}`
    return k
  }

  /** World length that spans px screen pixels at a point (dimension offsets that read the same at any zoom). */
  worldPerPixel(p: [number, number, number], px: number): number {
    const d = this.camera.position.distanceTo(new THREE.Vector3(...p))
    const h = this.canvas.clientHeight || 1
    return ((2 * d * Math.tan((this.camera.fov * Math.PI) / 360)) / h) * px
  }

  /**
   * Where a callout's anchor is on screen now: at (as built) or the top centre
   * of the body, moved with the body (Play, explode, inspect). Undefined when
   * the body is not shown, behind the camera, or cut away by the section.
   */
  anchorOnScreen(body: string, at?: [number, number, number]): { x: number; y: number } | undefined {
    const o = this.model.children.find((c) => c.userData.name === body) ?? this.partGroup.children.find((c) => c.userData.name === body)
    if (!o || !o.visible) return undefined
    let p: THREE.Vector3
    if (at) {
      // Bodies are built in place: their group's matrix is the motion since then. Part models carry their
      // placement in the matrix too, so only their display offset moves the anchor.
      o.updateMatrixWorld()
      p = o.parent === this.partGroup ? new THREE.Vector3(...at).add(this.offsetOf(body)) : new THREE.Vector3(...at).applyMatrix4(o.matrixWorld)
    } else {
      const b = new THREE.Box3().setFromObject(o)
      if (b.isEmpty()) return undefined
      const c = b.getCenter(new THREE.Vector3())
      p = new THREE.Vector3(c.x, c.y, b.max.z)
    }
    if (this.section && this.plane.distanceToPoint(p) < 0) return undefined
    const v = p.clone().project(this.camera)
    if (v.z < -1 || v.z > 1) return undefined
    const r = this.canvas.getBoundingClientRect()
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height }
  }

  /** Part blocks stay hidden where a real model replaces them; in the PCB-only view every other body too. */
  private hiddenBlocks(): Set<string> {
    const out = new Set(this.realParts ? this.parts.map((p) => `part_${p.ref}`) : [])
    if (this.boardOnly) for (const m of this.meshes) if (!isBoardBody(m.name)) out.add(m.name)
    return out
  }

  setSketches(sketches: SketchLines[]) {
    this.sketches = sketches
    for (const o of [...this.sketchGroup.children]) {
      this.sketchGroup.remove(o)
      const l = o as THREE.LineSegments
      l.geometry.dispose()
      ;(l.material as THREE.Material).dispose()
    }
    for (const s of sketches) for (const o of sketchObjects(s, s.name === this.selected)) this.sketchGroup.add(o)
  }

  /** Re-reads the theme colours (app.css --view-*) and redraws. */
  applyTheme() {
    BODY = hex('--view-body')
    HIGHLIGHT = hex('--view-hl')
    SELECTED = hex('--view-sel')
    EDGE = hex('--view-edge')
    PAPER = hex('--view-bg')
    SKETCH = hex('--view-axis')
    this.scene.background = new THREE.Color(hex('--view-bg'))
    this.grid.setColors(hex('--view-grid-minor'), hex('--view-grid'), hex('--view-axis'))
    this.grid.visible = this.shading !== 'realistic'
    this.applyBackground()
    this.setMeshes(this.meshes)
    this.setSketches(this.sketches)
    this.setPlan(this.plan)
  }

  select(name: string | undefined) {
    this.selected = name
    this.setMeshes(this.meshes)
    this.setSketches(this.sketches)
  }

  /**
   * A camera shot: looking from view (a named direction, turned orbit degrees
   * about Z) at the named bodies, or the whole model. Tours blend two shots.
   */
  shotOf(view: string | undefined, names: string[] | undefined, orbit = 0): { target: THREE.Vector3; position: THREE.Vector3 } {
    const box = new THREE.Box3()
    if (names?.length) for (const object of this.model.children) if (names.includes(object.userData.name)) box.expandByObject(object)
    if (box.isEmpty()) for (const object of this.model.children) box.expandByObject(object)
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 30))
    const center = box.getCenter(new THREE.Vector3())
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 1)
    const dir = (VIEW_DIRS[view ?? 'iso'] ?? VIEW_DIRS.iso).clone().normalize().applyAxisAngle(new THREE.Vector3(0, 0, 1), (orbit * Math.PI) / 180)
    const fovV = (this.camera.fov * Math.PI) / 180
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * this.camera.aspect)
    const dist = (size / 2 / Math.sin(Math.min(fovV, fovH) / 2)) * 1.05
    return { target: center, position: center.clone().add(dir.multiplyScalar(dist)) }
  }

  /** Puts the camera between two shots (k 0..1), along an arc around the target so it never cuts through the model. */
  setShot(a: { target: THREE.Vector3; position: THREE.Vector3 }, b: { target: THREE.Vector3; position: THREE.Vector3 }, k: number) {
    const target = a.target.clone().lerp(b.target, k)
    const da = a.position.clone().sub(a.target)
    const db = b.position.clone().sub(b.target)
    const len = da.length() + (db.length() - da.length()) * k
    const dir = da.normalize().lerp(db.normalize(), k)
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1)
    const p = target.clone().add(dir.normalize().multiplyScalar(len))
    // Straight down (top view): keep a little tilt so lookAt with Z up stays defined.
    if (Math.abs(dir.x) < 1e-4 && Math.abs(dir.y) < 1e-4) p.y -= len * 1e-3
    this.camera.position.copy(p)
    this.controls.target.copy(target)
    this.radius = Math.max(this.radius, len / 3)
    this.controls.update()
    this.updateClipping()
  }

  /** Points the camera at the whole model. */
  frame(dir: THREE.Vector3 = new THREE.Vector3(0.8, -1, 0.75), names?: string[]) {
    const box = new THREE.Box3()
    if (names?.length) for (const object of this.model.children) if (names.includes(object.userData.name)) box.expandByObject(object)
    if (box.isEmpty()) {
      box.setFromObject(this.onBed ? this.bedGroup : this.model)
      if (this.planGroup.visible) box.expandByObject(this.planGroup)
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 30))
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3()).length()
    this.radius = size / 2
    const dist = size / (2 * Math.tan((this.camera.fov * Math.PI) / 360)) * 1.15
    this.camera.position.copy(center).add(dir.clone().normalize().multiplyScalar(dist))
    this.controls.target.copy(center)
    // Zoom limits keep the camera out of the model and the model on screen.
    this.controls.minDistance = Math.max(size / 2000, 0.05)
    this.controls.maxDistance = Math.max(dist * 20, 500)
    this.controls.update()
    this.updateClipping()
  }

  pick(clientX: number, clientY: number): Pick | undefined {
    const r = this.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(ndc, this.camera)
    const hit = ray
      .intersectObjects([...this.model.children, ...this.partGroup.children], true)
      .find((h) => (h.object as THREE.Mesh).isMesh && !h.object.userData.seeThrough && !h.object.userData.overlayLine)
    if (!hit) return undefined
    const name = hit.object.userData.name as string
    const data = this.meshes.find((m) => m.name === name)
    let face = -1
    if (data && hit.faceIndex !== undefined && hit.faceIndex !== null) {
      const tri = hit.faceIndex * 3
      for (let i = 0; i < data.faceGroups.length / 2; i++) {
        const start = data.faceGroups[i * 2]
        const count = data.faceGroups[i * 2 + 1]
        if (tri >= start && tri < start + count) {
          face = i
          break
        }
      }
    }
    const p = hit.point
    return { name, face, point: [round(p.x), round(p.y), round(p.z)] }
  }

  /**
   * What lies under a mark on the canvas (CSS px): the face or edge at a
   * point, or the faces inside a drawn outline with their share of it. Points
   * are as built, also when bodies are exploded, moved or playing.
   */
  markHits(outline: { x: number; y: number }[]): { name: string; face?: number; edge?: number; point: V3; normal?: V3; share?: number }[] {
    const r = this.canvas.getBoundingClientRect()
    const built = (name: string, p: V3): V3 => {
      const o = this.model.children.find((c) => c.userData.name === name)
      if (!o) return p
      o.updateMatrixWorld()
      const v = o.worldToLocal(new THREE.Vector3(...p))
      return [round(v.x), round(v.y), round(v.z)]
    }
    if (outline.length < 3) {
      const [x, y] = [r.left + outline[0].x, r.top + outline[0].y]
      const hit = this.pick(x, y)
      if (!hit) return []
      const edge = this.pickEdge(x, y)
      return [{ name: hit.name, point: built(hit.name, hit.point), ...(edge ? { edge: edge.edge } : hit.face >= 0 ? { face: hit.face } : {}) }]
    }
    const groups = new Map<string, { name: string; face: number; points: V3[] }>()
    let total = 0
    for (const p of samplesIn(outline)) {
      total++
      const hit = this.pick(r.left + p.x, r.top + p.y)
      if (!hit) continue
      const key = `${hit.name}|${hit.face}`
      if (!groups.has(key)) groups.set(key, { name: hit.name, face: hit.face, points: [] })
      groups.get(key)!.points.push(hit.point)
    }
    return [...groups.values()]
      .sort((a, b) => b.points.length - a.points.length)
      .slice(0, 6)
      // The middle sample, not the average: that one is on the surface.
      .map((g) => ({ name: g.name, point: built(g.name, g.points[g.points.length >> 1]), ...(g.face >= 0 ? { face: g.face } : {}), share: g.points.length / total }))
  }

  /** Where the camera looks (unit vector). */
  lookDirection(): V3 {
    const d = this.camera.getWorldDirection(new THREE.Vector3())
    return [round(d.x), round(d.y), round(d.z)]
  }

  /** The view as on screen with a mark drawn in red, as a JPEG data URL. */
  markPicture(outline: { x: number; y: number }[], max = 1280, strokes?: { points: { x: number; y: number }[]; closed: boolean }[]): string {
    const w = this.canvas.clientWidth || 1
    const h = this.canvas.clientHeight || 1
    const k = Math.min(max / Math.max(w, h), this.canvas.width / w)
    const c = document.createElement('canvas')
    c.width = Math.round(w * k)
    c.height = Math.round(h * k)
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.drawImage(this.canvas, 0, 0, c.width, c.height)
    g.strokeStyle = '#e11d1d'
    g.lineWidth = 3 * k
    g.beginPath()
    if (strokes) {
      for (const s of strokes) {
        s.points.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k)))
        if (s.closed) g.closePath()
      }
      g.stroke()
      return c.toDataURL('image/jpeg', 0.88)
    }
    if (outline.length < 3) g.arc(outline[0].x * k, outline[0].y * k, 16 * k, 0, Math.PI * 2)
    else outline.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k)))
    g.closePath()
    g.stroke()
    return c.toDataURL('image/jpeg', 0.88)
  }

  /** The point under the cursor on the plane through at that faces the camera: where a pulled body is taken. */
  dragPoint(clientX: number, clientY: number, at: V3): V3 {
    const r = this.canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), this.camera)
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), new THREE.Vector3(...at))
    const p = ray.ray.intersectPlane(plane, new THREE.Vector3())
    return p ? [p.x, p.y, p.z] : at
  }

  /** Signed turn (degrees) of the pointer about a line in space from one place on the screen to another, right-handed about axis. */
  turnBetween(a: { x: number; y: number }, b: { x: number; y: number }, origin: V3, axis: V3): number {
    const r = this.canvas.getBoundingClientRect()
    const c = this.toScreen(origin)
    const view = new THREE.Vector3(...origin).sub(this.camera.position).normalize()
    const n = new THREE.Vector3(...axis)
    const toward = -n.dot(view)
    if (Math.abs(toward) > 0.3) {
      const at = (p: { x: number; y: number }) => Math.atan2(-(p.y - r.top - c.y), p.x - r.left - c.x)
      const d = at(b) - at(a)
      return (Math.sign(toward) * Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI
    }
    // Seen from the side: moving across the axis rolls it, like a thumb on a wheel.
    const near = this.toScreen([origin[0] + axis[0], origin[1] + axis[1], origin[2] + axis[2]])
    const l = Math.hypot(near.x - c.x, near.y - c.y) || 1
    return ((b.x - a.x) * -(near.y - c.y) + (b.y - a.y) * (near.x - c.x)) / l
  }

  /** Off while the pointer draws on the view instead of turning it. */
  setOrbit(on: boolean) {
    this.controls.enabled = on
  }

  /**
   * pick, snapped: the nearest vertex, edge midpoint or arc center of the
   * body under the cursor within px screen pixels, else the nearest point
   * on an edge, else the surface point. Bodies seen through a transparent
   * one count too.
   */
  pickSnap(clientX: number, clientY: number, px = 12): Pick | undefined {
    const r = this.canvas.getBoundingClientRect()
    const mx = clientX - r.left
    const my = clientY - r.top
    const ndc = new THREE.Vector2((mx / r.width) * 2 - 1, -(my / r.height) * 2 + 1)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(ndc, this.camera)
    const hits = ray.intersectObjects([...this.model.children, ...this.partGroup.children], true).filter((h) => (h.object as THREE.Mesh).isMesh)
    const names = [...new Set(hits.map((h) => h.object.userData.name as string).filter(Boolean))]
    const solid = hits.find((h) => !h.object.userData.seeThrough)
    // Only bodies under the cursor, so far ones never steal the snap.
    const screen = (p: V3) => {
      const v = new THREE.Vector3(...p).project(this.camera)
      return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height, z: v.z }
    }
    // A snap point hidden behind the first solid surface does not count.
    const depth = solid ? solid.distance : Infinity
    const visible = (p: V3) => this.camera.position.distanceTo(new THREE.Vector3(...p)) <= depth + Math.max(depth * 0.01, 0.05)

    let best: { p: V3; kind: SnapKind; d: number; name: string } | undefined
    const order: Record<SnapKind, number> = { vertex: 0, center: 1, midpoint: 2, edge: 3 }
    for (const name of names) {
      const s = this.snapsOf(name)
      if (!s) continue
      for (const kind of ['vertex', 'center', 'midpoint'] as const) {
        for (const p of s[kind]) {
          const q = screen(p)
          const d = Math.hypot(q.x - mx, q.y - my)
          if (d > px || q.z > 1 || !visible(p)) continue
          // Prefer vertices over centers over midpoints when they are close.
          if (!best || d + order[kind] * 2 < best.d + order[best.kind] * 2) best = { p, kind, d, name }
        }
      }
      if (best) continue
      for (const line of s.lines) {
        for (let i = 0; i + 1 < line.length; i++) {
          const a = screen(line[i])
          const b = screen(line[i + 1])
          const abx = b.x - a.x
          const aby = b.y - a.y
          const len2 = abx * abx + aby * aby || 1
          const t = Math.max(0, Math.min(1, ((mx - a.x) * abx + (my - a.y) * aby) / len2))
          const d = Math.hypot(a.x + abx * t - mx, a.y + aby * t - my)
          if (d > px * 0.6 || (best && d >= best.d)) continue
          const pa = line[i]
          const pb = line[i + 1]
          const p: V3 = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t]
          if (visible(p)) best = { p, kind: 'edge', d, name }
        }
      }
    }
    if (best) {
      const base = this.pick(clientX, clientY)
      return { name: best.name, face: base?.name === best.name ? base.face : -1, point: [round(best.p[0]), round(best.p[1]), round(best.p[2])], snap: best.kind }
    }

    return this.pick(clientX, clientY)
  }

  private snapsOf(name: string): Snaps | undefined {
    const hit = this.snaps.get(name)
    if (hit) return hit
    const m = this.meshes.find((x) => x.name === name)
    if (!m) return undefined
    const s = snapPoints(m)
    this.snaps.set(name, s)
    return s
  }

  /**
   * The B-rep edge under the cursor (within px screen pixels) of the body
   * under it, by its index (as list_edges numbers them); undefined when the
   * cursor is not near an edge of that body.
   */
  pickEdge(clientX: number, clientY: number, px = 7): { name: string; edge: number } | undefined {
    const base = this.pick(clientX, clientY)
    if (!base) return undefined
    const m = this.meshes.find((x) => x.name === base.name)
    if (!m?.edgeGroups.length) return undefined
    // An edge behind the surface under the cursor (the far side of the body) is not the one clicked.
    const depth = this.camera.position.distanceTo(new THREE.Vector3(...base.point))
    const slack = Math.max(depth * 0.01, 0.05)
    const r = this.canvas.getBoundingClientRect()
    const o = this.model.children.find((c) => c.userData.name === base.name)
    o?.updateMatrixWorld()
    const v = new THREE.Vector3()
    const toWorld = (p: V3): V3 => {
      if (!o) return p
      v.set(...p).applyMatrix4(o.matrixWorld)
      return [v.x, v.y, v.z]
    }
    const project = (p: V3) => {
      v.set(...p).project(this.camera)
      return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height, z: v.z }
    }
    const cam = this.camera.position
    const edge = nearestEdge(m, { x: clientX - r.left, y: clientY - r.top }, toWorld, project, [cam.x, cam.y, cam.z], depth + slack, px)
    return edge === undefined ? undefined : { name: base.name, edge }
  }

  private elementMarkers: THREE.Object3D[] = []
  private elements: { name: string; face?: number; edge?: number }[] = []

  /** Highlights faces or edges of bodies (what is being measured: one, or two to measure between), or nothing. */
  highlightElements(list: { name: string; face?: number; edge?: number }[]) {
    this.elements = list
    // Markers on a body object that was rebuilt went (and were freed) with it.
    for (const m of this.elementMarkers) {
      if (m.parent?.parent !== this.model) continue
      m.parent.remove(m)
      disposeTree(m)
    }
    this.elementMarkers = []
    list.forEach((e, i) => {
      const m = this.meshes.find((x) => x.name === e.name)
      const o = this.model.children.find((c) => c.userData.name === e.name)
      if (!m || !o) return
      // The first pick blue, the second (measured against) violet.
      const color = i === 0 ? 0x3b82f6 : 0x8b5cf6
      let marker: THREE.Object3D | undefined
      if (e.face !== undefined && e.face * 2 < m.faceGroups.length) {
        const start = m.faceGroups[e.face * 2]
        const count = m.faceGroups[e.face * 2 + 1]
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3))
        geo.setIndex(new THREE.BufferAttribute(m.triangles.slice(start, start + count), 1))
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthTest: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, clippingPlanes: this.clip })
        marker = new THREE.Mesh(geo, mat)
      } else if (e.edge !== undefined && e.edge * 2 < m.edgeGroups.length) {
        const start = m.edgeGroups[e.edge * 2]
        const count = m.edgeGroups[e.edge * 2 + 1]
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(m.edges.slice(start * 3, (start + count) * 3), 3))
        marker = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, depthTest: false }))
      }
      if (!marker) return
      marker.renderOrder = 9
      // Display only: clicks go through it to the body, and AO and shadows leave it out.
      marker.raycast = () => {}
      marker.userData.noAO = true
      o.add(marker)
      this.elementMarkers.push(marker)
    })
  }

  /** Marks the point the cursor would snap to (or nothing). */
  showSnap(p: Pick | undefined) {
    if (this.snapMarker) {
      this.measureGroup.remove(this.snapMarker)
      disposeTree(this.snapMarker)
      this.snapMarker = undefined
    }
    if (!p?.snap) return
    const size = this.camera.position.distanceTo(new THREE.Vector3(...p.point)) / 90
    const mat = new THREE.LineBasicMaterial({ color: SELECTED, depthTest: false })
    let geo: THREE.BufferGeometry
    if (p.snap === 'vertex') geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size, size, size))
    else if (p.snap === 'center') {
      const pts: THREE.Vector3[] = []
      for (let i = 0; i <= 24; i++) pts.push(new THREE.Vector3(Math.cos((i / 24) * Math.PI * 2) * size * 0.7, Math.sin((i / 24) * Math.PI * 2) * size * 0.7, 0))
      pts.push(new THREE.Vector3(-size, 0, 0), new THREE.Vector3(size, 0, 0))
      geo = new THREE.BufferGeometry().setFromPoints(pts)
    } else if (p.snap === 'midpoint') {
      const h = size * 0.6
      geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-h, -h * 0.6, 0), new THREE.Vector3(h, -h * 0.6, 0), new THREE.Vector3(0, h, 0), new THREE.Vector3(-h, -h * 0.6, 0)])
    } else geo = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(size * 0.45))
    const o = p.snap === 'vertex' || p.snap === 'edge' ? new THREE.LineSegments(geo, mat) : new THREE.Line(geo, mat)
    o.position.set(...p.point)
    // 2D markers face the camera.
    if (p.snap === 'center' || p.snap === 'midpoint') o.quaternion.copy(this.camera.quaternion)
    o.renderOrder = 11
    this.snapMarker = o
    this.measureGroup.add(o)
  }

  /**
   * Renders fixed views offscreen for an agent and returns PNG base64.
   * Highlighted bodies are orange, the rest grey; hidden ones are left out.
   */
  private shot: THREE.WebGLRenderer | undefined
  private shotTimer: ReturnType<typeof setTimeout> | undefined

  /** The offscreen renderer is a second WebGL context with its own buffers: it goes when no render asked for a while. */
  private releaseShot() {
    clearTimeout(this.shotTimer)
    this.shotTimer = undefined
    if (!this.shot) return
    releaseRenderer(this.shot)
    this.shot = undefined
  }

  /**
   * Renders fixed views offscreen for an agent and returns PNG base64.
   * Highlighted bodies are orange, the rest grey; hidden ones are left out.
   * A section removes the material between the camera and the cut plane.
   */
  async renderViews(opts: RenderOptions): Promise<{ images: { mime: string; data: string }[]; views: string[] }> {
    const canvases = await this.renderCanvases(opts, opts.size, opts.size)
    const images = canvases.map((c) => {
      const url = c.toDataURL('image/png')
      return { mime: 'image/png', data: url.slice(url.indexOf(',') + 1) }
    })
    return { images, views: opts.views }
  }

  /** Renders tiles into one grid image, each tile labelled with its title (review sheets). */
  async renderSheet(tiles: RenderOptions[], cols: number): Promise<{ mime: string; data: string }> {
    const size = tiles[0]?.size ?? 320
    const rows = Math.ceil(tiles.length / cols)
    const sheet = document.createElement('canvas')
    sheet.width = cols * size + (cols + 1) * 4
    sheet.height = rows * size + (rows + 1) * 4
    const ctx = sheet.getContext('2d')!
    ctx.fillStyle = '#c9cacd'
    ctx.fillRect(0, 0, sheet.width, sheet.height)
    for (let i = 0; i < tiles.length; i++) {
      const [c] = await this.renderCanvases(tiles[i], size, size)
      ctx.drawImage(c, 4 + (i % cols) * (size + 4), 4 + Math.floor(i / cols) * (size + 4))
    }
    const url = sheet.toDataURL('image/png')
    return { mime: 'image/png', data: url.slice(url.indexOf(',') + 1) }
  }

  /**
   * Records a video offscreen, frame by frame: frame(t) says what each frame
   * shows (pose, camera, caption), each frame is encoded with its own time
   * stamp (WebCodecs, VP9 or VP8), so the video does not depend on how fast
   * the page draws or whether the tab is in the background.
   */
  async recordVideo(o: { duration: number; fps: number; width: number; height: number; frame: (t: number) => RenderOptions }): Promise<Blob> {
    if (typeof VideoEncoder === 'undefined') throw new Error('this browser cannot encode video (no WebCodecs VideoEncoder; Chrome, Edge and Safari 17+ have it); use review_sheet to check the frames instead')
    // VP9 needs even sizes in most encoders.
    const width = o.width - (o.width % 2)
    const height = o.height - (o.height % 2)
    const candidates: { codec: string; mux: 'V_VP9' | 'V_VP8' }[] = [
      { codec: 'vp09.00.40.08', mux: 'V_VP9' },
      { codec: 'vp8', mux: 'V_VP8' },
    ]
    let pick: (typeof candidates)[number] | undefined
    for (const c of candidates) {
      const s = await VideoEncoder.isConfigSupported({ codec: c.codec, width, height, bitrate: 6_000_000, framerate: o.fps })
      if (s.supported) {
        pick = c
        break
      }
    }
    if (!pick) throw new Error('this browser cannot encode VP9 or VP8 video; use review_sheet instead')
    const frames: WebmFrame[] = []
    let failure: Error | undefined
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        frames.push({ data, ms: chunk.timestamp / 1000, key: chunk.type === 'key' })
      },
      error: (e) => (failure = e as Error),
    })
    encoder.configure({ codec: pick.codec, width, height, bitrate: 6_000_000, framerate: o.fps })
    const n = Math.max(1, Math.round(o.duration * o.fps))
    try {
      for (let i = 0; i < n; i++) {
        if (failure) throw failure
        const [c] = await this.renderCanvases(o.frame(i / o.fps), width, height)
        const vf = new VideoFrame(c, { timestamp: Math.round((i * 1_000_000) / o.fps), duration: Math.round(1_000_000 / o.fps) })
        encoder.encode(vf, { keyFrame: i % (o.fps * 2) === 0 })
        vf.close()
        // Let the encoder drain so memory stays bounded on long videos.
        while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5))
      }
      await encoder.flush()
    } finally {
      if (encoder.state !== 'closed') encoder.close()
    }
    if (failure) throw failure
    return muxWebm({ codec: pick.mux, width, height, frames, durationMs: (n * 1000) / o.fps })
  }

  /** The bodies for the offline viewer (the runtime script is added by the caller; export_viewer packs the meshes). */
  viewerBodies(): import('../engine/registry').ViewerScene['bodies'] {
    const hidden = this.hiddenBlocks()
    return this.meshes
      .filter((m) => !hidden.has(m.name))
      .map((m) => ({
        name: m.name,
        color: m.material?.color ?? m.color ?? '#a9aaa2',
        opacity: m.material?.opacity ?? m.opacity ?? 1,
        metalness: m.material?.metalness ?? 0.1,
        roughness: m.material?.roughness ?? 0.55,
        vertices: m.vertices,
        triangles: m.triangles,
        faceGroups: m.faceGroups,
        ...(m.colors ? { colors: m.colors } : {}),
        ...(m.explode ? { explode: m.explode as [number, number, number] } : {}),
      }))
  }

  private async renderCanvases(opts: RenderOptions, width: number, height: number): Promise<HTMLCanvasElement[]> {
    if (this.disposed) throw new Error('this view was closed; open the project tab and render again')
    clearTimeout(this.shotTimer)
    this.shotTimer = setTimeout(() => this.releaseShot(), SHOT_IDLE)
    // A separate renderer with its own canvas, so color management matches
    // the viewport and toDataURL works directly.
    if (!this.shot) {
      this.shot = new THREE.WebGLRenderer({ antialias: true, stencil: true, preserveDrawingBuffer: true, reversedDepthBuffer: true })
      this.shot.localClippingEnabled = true
    }
    const r = this.shot
    r.setPixelRatio(1)
    r.setSize(width, height, false)
    const size = Math.min(width, height)

    const cam = new THREE.PerspectiveCamera(35, width / height, 0.1, 10000)
    const hide = new Set(opts.hide ?? [])
    const hl = new Set(opts.highlight ?? [])
    const iso = new Set(opts.isolate ?? [])
    const ghostOf = (name: string) => iso.size > 0 && !iso.has(name)
    const clip = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0)
    const planes = opts.section ? [clip] : []

    const shading: Shading = opts.shading ?? (opts.edges === false ? 'realistic' : 'normal')
    const real = shading === 'realistic'
    r.toneMapping = real ? REAL_LIGHT.toneMapping : THREE.NoToneMapping
    r.toneMappingExposure = real ? REAL_LIGHT.exposure : 1

    // Each body at its pose (motion sample), then moved by its display offset (explode).
    const place = (o: THREE.Object3D, name: string) => {
      const p = opts.poses?.[name]
      const off = opts.offsets?.[name]
      if (p) {
        const q = new THREE.Quaternion(p.q[0], p.q[1], p.q[2], p.q[3])
        const m = new THREE.Matrix4().makeRotationFromQuaternion(q).setPosition(p.t[0], p.t[1], p.t[2])
        o.applyMatrix4(m)
      }
      if (off) o.position.add(new THREE.Vector3(off[0], off[1], off[2]))
    }

    const group = new THREE.Group()
    const blocks = this.hiddenBlocks()
    for (const m of this.meshes) {
      if (hide.has(m.name) || (blocks.has(m.name) && !hl.has(m.name)) || (opts.boardOnly && !isBoardBody(m.name))) continue
      const o = bodyObject(m, hl.has(m.name) ? RENDER.highlight : undefined, planes, opts.edges !== false, RENDER, false, environment(r), shading, ghostOf(m.name), new THREE.Vector2(width, height))
      place(o, m.name)
      group.add(o)
    }
    for (const m of real ? [] : opts.plan ?? []) group.add(moduleObject(m, RENDER.bg, new THREE.Vector2(width, height), planes))
    for (const p of this.parts) {
      if (hide.has(`part_${p.ref}`) || hl.has(`part_${p.ref}`) || ghostOf(`part_${p.ref}`)) continue
      const o = partObject(p, planes)
      place(o, `part_${p.ref}`)
      group.add(o)
    }
    if (this.copper && !hide.has('board')) {
      try {
        const cu = boardCopper(this.copper.pcb, this.copper.st)
        place(cu, 'board')
        group.add(cu)
      } catch (e) {
        console.warn('board copper', e)
      }
    }
    if (!real || !opts.poses) {
      for (const sk of this.sketches) {
        if (opts.boardOnly || hide.has(sk.name) || (sk.used && !hl.has(sk.name))) continue
        for (const o of sketchObjects(sk, hl.has(sk.name))) group.add(o)
      }
    }

    const scene = new THREE.Scene()
    scene.background = real ? backdrop() : new THREE.Color(RENDER.bg)
    if (real) scene.environment = environment(r)
    scene.environmentIntensity = REAL_LIGHT.env
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, real ? REAL_LIGHT.hemi : 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, real ? 0 : 1.5)
    scene.add(sun)
    scene.add(group)
    const box = new THREE.Box3().setFromObject(group)
    if (box.isEmpty()) box.set(new THREE.Vector3(-20, -20, 0), new THREE.Vector3(20, 20, 20))
    // The realistic picture is the studio's: a floor shadow and ambient occlusion, no grid.
    const studio = real ? new Studio(r, scene, cam, { samples: 4 }) : undefined
    if (studio) {
      studio.enable(true)
      studio.fit(box, REAL_LIGHT.sun)
      studio.setClip(planes)
      studio.setSize(width, height, 1)
    }
    // Section: the cut faces of solid bodies are filled (caps), so walls read as walls.
    const capGroup = new THREE.Group()
    const caps = opts.section ? addSectionCaps(group, clip, capGroup, (m) => (m.material as THREE.MeshStandardMaterial).color) : []
    scene.add(capGroup)
    // Motion traces: drawn over the model, faint where a body hides them.
    const traceGroup = new THREE.Group()
    for (const t of opts.traces ?? []) traceGroup.add(traceObject(t.points, t.color, Math.max(2, Math.min(width, height) / 220), { w: width, h: height }, t.at))
    scene.add(traceGroup)
    // focus: frame on the named bodies; the grid and axes still follow the whole scene.
    const focusBox = new THREE.Box3()
    if (opts.focus?.length) {
      const want = new Set(opts.focus)
      for (const o of group.children) if (want.has(o.userData.name)) focusBox.expandByObject(o)
    }
    const view = focusBox.isEmpty() ? box : focusBox
    const center = view.getCenter(new THREE.Vector3())
    const radius = Math.max(view.getSize(new THREE.Vector3()).length() / 2, focusBox.isEmpty() ? 1 : 2)
    const whole = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1)
    const cells = Math.max(10, Math.ceil((whole * 4) / 10))
    const grid = new THREE.GridHelper(cells * 10, cells, RENDER.grid, RENDER.gridMinor)
    grid.rotation.x = Math.PI / 2
    const gc = box.getCenter(new THREE.Vector3())
    grid.position.set(Math.round(gc.x / 10) * 10, Math.round(gc.y / 10) * 10, box.min.z - 0.01)
    grid.visible = !real
    scene.add(grid)
    const triad = axes(Math.max(10, radius * 0.4))
    triad.visible = !real
    scene.add(triad)

    // Labels: board parts by ref, other bodies by name, at the top of their box.
    const tags: { text: string; at: THREE.Vector3 }[] = []
    const boxOf = (name: string) => {
      const b = new THREE.Box3()
      for (const o of group.children) if (o.userData.name === name) b.expandByObject(o)
      return b
    }
    if (opts.labels) {
      const only = Array.isArray(opts.labels) ? new Set(opts.labels) : undefined
      const seen = new Set<string>()
      for (const o of group.children) {
        const name = o.userData.name as string | undefined
        if (!name || seen.has(name)) continue
        if (only ? !only.has(name) : !name.startsWith('part_')) continue
        seen.add(name)
        const b = boxOf(name)
        if (b.isEmpty()) continue
        const c = b.getCenter(new THREE.Vector3())
        tags.push({ text: name.startsWith('part_') ? name.slice(5) : name, at: new THREE.Vector3(c.x, c.y, b.max.z) })
      }
    }
    for (const m of real ? [] : opts.plan ?? []) {
      const b = boxOf(`plan:${m.name}`)
      const c = b.getCenter(new THREE.Vector3())
      tags.push({ text: m.title, at: new THREE.Vector3(c.x, c.y, b.max.z) })
    }
    // Callouts: the anchor moves with its body (pose, then offset).
    for (const c of opts.callouts ?? []) {
      let at: THREE.Vector3
      if (c.at) {
        at = new THREE.Vector3(...c.at)
        const p = opts.poses?.[c.body]
        if (p) at.applyQuaternion(new THREE.Quaternion(p.q[0], p.q[1], p.q[2], p.q[3])).add(new THREE.Vector3(...p.t))
        const off = opts.offsets?.[c.body]
        if (off) at.add(new THREE.Vector3(...off))
      } else {
        const b = boxOf(c.body)
        if (b.isEmpty()) continue
        const m = b.getCenter(new THREE.Vector3())
        at = new THREE.Vector3(m.x, m.y, b.max.z)
      }
      tags.push({ text: c.text, at })
    }

    const out: HTMLCanvasElement[] = []
    const dirs: { name: string; dir: THREE.Vector3 }[] = opts.direction
      ? [{ name: opts.views[0] ?? 'view', dir: new THREE.Vector3(...opts.direction) }]
      : opts.views.map((v) => ({ name: v, dir: VIEW_DIRS[v] ?? VIEW_DIRS.iso }))
    for (const { name: viewName, dir: d } of dirs) {
      const dir = d.clone().normalize()
      if (opts.section) {
        if (opts.sectionFlip !== undefined) sectionPlane(clip, { ...opts.section, flip: opts.sectionFlip })
        else {
          const axis = AXES[opts.section.axis]
          // Keep the side away from the camera; Three clips where n·p + c < 0.
          const side = dir.dot(axis) > 1e-6 ? -1 : 1
          clip.normal.copy(axis).multiplyScalar(side)
          clip.constant = -side * opts.section.at
        }
        for (const c of caps) placeCap(c, clip, box.getCenter(new THREE.Vector3()), whole)
      }
      // Fit the sphere in the narrower field of view.
      const fovV = (cam.fov * Math.PI) / 180
      const fovH = 2 * Math.atan(Math.tan(fovV / 2) * cam.aspect)
      const dist = (radius / Math.sin(Math.min(fovV, fovH) / 2)) * 1.05
      const up = Math.abs(dir.z) > 0.999 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1)
      cam.position.copy(center).add(dir.clone().multiplyScalar(dist))
      cam.up.copy(up)
      cam.near = Math.max(dist - radius * 1.5, dist / 200)
      cam.far = dist + Math.max(radius, whole) * 3
      if (!focusBox.isEmpty()) cam.near = Math.max(dist / 500, 0.05)
      cam.lookAt(center)
      cam.updateProjectionMatrix()
      sun.position.copy(cam.position).add(new THREE.Vector3(radius, -radius, radius * 2))

      if (studio) studio.render()
      else r.render(scene, cam)

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(r.domElement, 0, 0)
      ctx.font = `${Math.round(size / 28)}px system-ui, sans-serif`
      ctx.fillStyle = '#444'
      ctx.fillText(opts.title ?? viewName + (opts.section ? ` · section ${opts.section.axis}=${opts.section.at}` : ''), 8, Math.round(size / 20))
      if (tags.length) drawTags(ctx, tags, cam, width, height, opts.section ? clip : undefined)
      if (opts.dims?.length) {
        const proj = (p: V3) => {
          const w = new THREE.Vector3(...p)
          if (opts.section && clip.distanceToPoint(w) < -1e-6) return undefined
          const v = w.project(cam)
          return v.z < -1 || v.z > 1 ? undefined : { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height }
        }
        const sizes = new Map<string, number>()
        for (const o of group.children) {
          const n = o.userData.name as string
          if (n && !sizes.has(n)) sizes.set(n, boxOf(n).getSize(new THREE.Vector3()).length())
        }
        const k = Math.min(width, height) / 512
        drawDims(ctx, dropOverlaps(layoutDims(opts.dims.map((l) => faceCamera(l, [cam.position.x, cam.position.y, cam.position.z])), proj, (l) => Math.max(2, (sizes.get(l.body) ?? radius) * 0.08)), 7 * Math.max(1, k), 17 * Math.max(1, k)), k)
      }
      if (opts.charts?.length) drawChartStack(ctx, opts.charts, width, height, opts.chartCursor, opts.caption ? Math.max(40, Math.min(width, height) / 9) : 0)
      if (opts.caption) drawCaption(ctx, opts.caption, width, height)
      out.push(canvas)
    }

    group.traverse((c) => {
      const m = c as THREE.Mesh
      m.geometry?.dispose()
      // Board copper materials are shared module singletons.
      if (!m.userData.overlay) (m.material as THREE.Material | undefined)?.dispose?.()
    })
    grid.geometry.dispose()
    ;(grid.material as THREE.Material).dispose()
    disposeTree(triad)
    disposeTree(capGroup)
    disposeTree(traceGroup)
    studio?.dispose()
    r.shadowMap.enabled = false

    return out
  }
}

const VIEW_DIRS: Record<string, THREE.Vector3> = {
  iso: new THREE.Vector3(1, -1, 0.8),
  iso_back: new THREE.Vector3(-1, 1, 0.8),
  top: new THREE.Vector3(0, -0.0001, 1),
  bottom: new THREE.Vector3(0, 0.0001, -1),
  front: new THREE.Vector3(0, -1, 0.0001),
  back: new THREE.Vector3(0, 1, 0.0001),
  left: new THREE.Vector3(-1, 0, 0.0001),
  right: new THREE.Vector3(1, 0, 0.0001),
}

function round(v: number) {
  return Math.round(v * 100) / 100
}

/**
 * Writes name tags into a rendered image: a short leader from the body's top
 * to a boxed label. Tags that would cover each other move up until they fit.
 * Points cut away by the section or behind the camera are left out.
 */
function drawTags(ctx: CanvasRenderingContext2D, tags: { text: string; at: THREE.Vector3 }[], cam: THREE.PerspectiveCamera, width: number, height: number, clip?: THREE.Plane) {
  const font = Math.max(11, Math.round(Math.min(width, height) / 48))
  ctx.font = `600 ${font}px system-ui, sans-serif`
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = []
  const pts = tags
    .filter((t) => !clip || clip.distanceToPoint(t.at) >= 0)
    .map((t) => {
      const v = t.at.clone().project(cam)
      return { text: t.text, x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height, z: v.z }
    })
    .filter((p) => p.z > -1 && p.z < 1 && p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height)
    .sort((a, b) => a.y - b.y)
  for (const p of pts) {
    const w = ctx.measureText(p.text).width + 8
    const h = font + 6
    const x0 = Math.min(Math.max(p.x - w / 2, 2), width - w - 2)
    let y0 = p.y - h - 10
    const hits = (r: { x0: number; y0: number; x1: number; y1: number }) => !(x0 + w < r.x0 || x0 > r.x1 || y0 + h < r.y0 || y0 > r.y1)
    for (let i = 0; i < 40 && placed.some(hits); i++) y0 -= h * 0.6
    if (y0 < 2) y0 = 2
    placed.push({ x0, y0, x1: x0 + w, y1: y0 + h })
    ctx.strokeStyle = 'rgba(20, 20, 20, 0.75)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    ctx.lineTo(Math.min(Math.max(p.x, x0 + 3), x0 + w - 3), y0 + h)
    ctx.stroke()
    ctx.fillStyle = 'rgba(20, 20, 20, 0.82)'
    ctx.fillRect(x0, y0, w, h)
    ctx.fillStyle = '#fff'
    ctx.fillText(p.text, x0 + 4, y0 + h - 5)
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(20, 20, 20, 0.9)'
    ctx.fill()
  }
}

/** A caption on a dark band across the bottom of the image, wrapped to fit. */
function drawCaption(ctx: CanvasRenderingContext2D, text: string, width: number, height: number) {
  const font = Math.max(12, Math.round(Math.min(width, height) / 26))
  ctx.font = `600 ${font}px system-ui, sans-serif`
  const max = width - font * 2
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (ctx.measureText(next).width > max && line) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  const lh = font * 1.3
  const band = lines.length * lh + font
  ctx.fillStyle = 'rgba(16, 17, 19, 0.78)'
  ctx.fillRect(0, height - band, width, band)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  lines.forEach((l, i) => ctx.fillText(l, width / 2, height - band + font * 0.5 + lh * (i + 0.78)))
  ctx.textAlign = 'start'
}

function axes(len: number) {
  const g = new THREE.Group()
  const mk = (to: THREE.Vector3, color: number) => {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), to])
    g.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest: false })))
  }
  mk(new THREE.Vector3(len, 0, 0), 0xd64545)
  mk(new THREE.Vector3(0, len, 0), 0x3a9a4a)
  mk(new THREE.Vector3(0, 0, len), 0x3b6fd6)
  g.renderOrder = 10
  return g
}

/** How long the offscreen renderer of agent renders is kept after the last one. */
const SHOT_IDLE = 60_000

/** Frees a renderer with its environment and gives its WebGL context back to the browser. */
function releaseRenderer(r: THREE.WebGLRenderer) {
  disposeEnvironment(r)
  r.dispose()
  r.forceContextLoss()
}

function disposeTree(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh
    m.geometry?.dispose()
    const mat = m.material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
    else mat?.dispose()
    // A body that was ghosted keeps both its own and its ghost material.
    ;(c.userData.solidMat as THREE.Material | undefined)?.dispose()
    ;(c.userData.ghostMat as THREE.Material | undefined)?.dispose()
  })
}

/** A real part model placed on the board. */
function partObject(p: PlacedModel, clip: THREE.Plane[] = []): THREE.Group {
  const g = new THREE.Group()
  g.userData.name = `part_${p.ref}`
  for (const grp of p.mesh.groups) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(grp.positions, 3))
    geo.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(grp.color[0], grp.color[1], grp.color[2]),
      metalness: 0.2,
      roughness: 0.55,
      side: THREE.DoubleSide,
      clippingPlanes: clip,
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.userData.name = `part_${p.ref}`
    mesh.castShadow = true
    mesh.receiveShadow = true
    g.add(mesh)
  }
  // Footprint space → board: mirror for the bottom, rotate, move, lift.
  if (p.side === 'bottom') g.scale.set(-1, 1, -1)
  const outer = new THREE.Group()
  outer.add(g)
  outer.rotation.z = (p.rotation * Math.PI) / 180
  outer.position.set(p.at.x, p.at.y, p.z)
  outer.userData.name = `part_${p.ref}`
  return outer
}

function sketchObjects(s: SketchLines, selected: boolean): THREE.Object3D[] {
  const color = !s.ok ? 0xc4372f : selected ? SELECTED : s.dof > 0 ? 0xb87414 : 0x2f8a56
  const out: THREE.Object3D[] = []
  const mk = (arr: Float32Array, mat: THREE.LineBasicMaterial | THREE.LineDashedMaterial) => {
    if (!arr.length) return
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    const l = new THREE.LineSegments(g, mat)
    if (mat instanceof THREE.LineDashedMaterial) l.computeLineDistances()
    l.renderOrder = 5
    l.userData.sketch = s.name
    out.push(l)
  }
  const opacity = s.used && !selected ? 0.35 : 1
  mk(s.lines, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: !selected }))
  mk(s.construction, new THREE.LineDashedMaterial({ color, dashSize: 1.5, gapSize: 1, transparent: true, opacity: opacity * 0.7 }))
  return out
}

function bodyObject(
  m: MeshData,
  override?: number,
  clip: THREE.Plane[] = [],
  edges = true,
  palette = { body: BODY, edge: EDGE },
  selected = false,
  env?: THREE.Texture,
  shading: Shading = 'normal',
  ghost = false,
  size = VIEW_SIZE,
): THREE.Group {
  const g = new THREE.Group()
  g.userData.name = m.name

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3))
  geo.setIndex(new THREE.BufferAttribute(m.triangles, 1))

  // In the CAD view a material shows its base color, so bodies stay apart.
  const base = m.material ? new THREE.Color(m.material.color).getHex() : m.color ? new THREE.Color(m.color).getHex() : palette.body
  const color = override ?? base
  // Slicer paint (3MF): per-vertex filament colors; unpainted corners (-1) take the body color.
  const paint = m.colors && override === undefined && shading !== 'xray' && shading !== 'wireframe'
  if (paint) {
    const c = new THREE.Color(base)
    const rgb = m.colors!.slice()
    const tmp = new THREE.Color()
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i] < 0) {
        rgb[i] = c.r
        rgb[i + 1] = c.g
        rgb[i + 2] = c.b
      } else {
        // Filament colors are sRGB; vertex colors are linear.
        tmp.setRGB(rgb[i], rgb[i + 1], rgb[i + 2], THREE.SRGBColorSpace)
        rgb[i] = tmp.r
        rgb[i + 1] = tmp.g
        rgb[i + 2] = tmp.b
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
  }
  // See-through bodies: no depth writes, so what is inside shows; their
  // edges stay faint but visible.
  const xray = shading === 'xray'
  const wire = shading === 'wireframe'
  const ownOpacity = m.opacity !== undefined && m.opacity < 1 ? m.opacity : 1
  // A ghost (isolate: not one of the bodies looked at) is a faint grey silhouette.
  const opacity = ghost ? Math.min(ownOpacity, 0.12) : xray ? Math.min(ownOpacity, 0.22) : wire ? 0.04 : ownOpacity
  const usePbr = shading === 'realistic' && !!m.material && override === undefined && !ghost
  const seeThrough = opacity < 1 || (usePbr && (m.material?.opacity ?? 1) < 1)
  // The viewport keeps its section plane on every material, parked far away when there is no cut, and fills
  // cuts with caps: front faces are enough there. Agent renders cut with a plane of their own.
  const parked = clip.some((p) => VIEWPORT_PLANES.has(p))
  const side = (clip.length && !parked) || xray ? THREE.DoubleSide : THREE.FrontSide
  if (usePbr && needsUV(m.material)) geo.setAttribute('uv', new THREE.BufferAttribute(computeUV(m.vertices, m.normals, m.material!.uv), 2))
  const mat = usePbr
    ? pbrMaterial(m.material!, { clip, side, emissiveBoost: selected ? 0.15 : 0, env })
    : new THREE.MeshStandardMaterial({
        color: ghost ? 0x9a9ca3 : paint ? 0xffffff : color,
        vertexColors: !!paint && !ghost,
        transparent: seeThrough,
        opacity,
        depthWrite: !seeThrough,
        // Selection lifts the body slightly and draws its edges in the
        // selection colour, so the body keeps the colour it was given.
        emissive: selected ? color : 0x000000,
        emissiveIntensity: selected ? 0.18 : 0,
        metalness: shading === 'realistic' ? 0.1 : 0.05,
        roughness: shading === 'realistic' ? 0.55 : 0.65,
        envMap: shading === 'realistic' ? env ?? null : null,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        side,
        clippingPlanes: clip,
      })
  const drawn = shading === 'sketch' && !ghost
  // A body keeps its own colour as the colour of its lines.
  const line = selected ? palette.edge : override ?? (m.color ? color : SKETCH)
  if (drawn) mat.dispose()
  const mesh = new THREE.Mesh(geo, drawn ? sketchFill(line, palette === RENDER ? RENDER.bg : PAPER, clip) : mat)
  mesh.userData.name = m.name
  mesh.userData.seeThrough = seeThrough
  mesh.userData.body = true
  mesh.userData.ghost = ghost
  mesh.castShadow = !seeThrough
  mesh.receiveShadow = !seeThrough
  if (seeThrough) mesh.renderOrder = 2
  g.add(mesh)

  if (!ghost && m.decals?.length && override === undefined && (shading === 'realistic' || shading === 'normal')) {
    for (const d of decalObjects(mesh, m.decals, clip, shading === 'realistic' ? env : undefined)) {
      d.userData.name = m.name
      g.add(d)
    }
  }

  if (drawn) {
    const eg = new THREE.BufferGeometry()
    eg.setAttribute('position', new THREE.BufferAttribute(m.edges, 3))
    for (const o of sketchLines(geo, eg, line, size, clip)) {
      o.userData.name = m.name
      g.add(o)
    }
    return g
  }

  // Realistic views read as a product, not a drawing: edges only when selected.
  const showEdges = edges && m.edges.length && (shading !== 'realistic' || selected || override !== undefined) && !(ghost && shading === 'realistic')
  if (showEdges) {
    const faint = seeThrough && !wire
    const eg = new THREE.BufferGeometry()
    eg.setAttribute('position', new THREE.BufferAttribute(m.edges, 3))
    const lines = new THREE.LineSegments(
      eg,
      new THREE.LineBasicMaterial({
        color: selected ? SELECTED : wire && (m.material || m.color) ? color : palette.edge,
        clippingPlanes: clip,
        transparent: faint,
        opacity: faint ? Math.max(0.35, opacity) : 1,
      }),
    )
    lines.userData.name = m.name
    g.add(lines)
  }

  return g
}

/**
 * The B-rep edge of a body nearest to a screen point within px pixels, by
 * index (edgeGroups): its segments are moved to the world (toWorld),
 * projected (project gives px and NDC z), and a segment farther from the
 * camera than maxDepth at the nearest point (behind the surface clicked) is
 * not taken.
 */
export function nearestEdge(m: { edges: Float32Array; edgeGroups: Uint32Array }, at: { x: number; y: number }, toWorld: (p: V3) => V3, project: (p: V3) => { x: number; y: number; z: number }, cam: V3, maxDepth: number, px = 7): number | undefined {
  const E = m.edges
  const pt = (i: number): V3 => toWorld([E[i * 3], E[i * 3 + 1], E[i * 3 + 2]])
  let best: { edge: number; d: number } | undefined
  for (let g = 0; g < m.edgeGroups.length / 2; g++) {
    const start = m.edgeGroups[g * 2]
    const count = m.edgeGroups[g * 2 + 1]
    for (let i = start; i + 1 < start + count; i += 2) {
      const wa = pt(i)
      const wb = pt(i + 1)
      const a = project(wa)
      const b = project(wb)
      if (a.z > 1 || b.z > 1) continue
      const abx = b.x - a.x
      const aby = b.y - a.y
      const len2 = abx * abx + aby * aby || 1
      const t = Math.max(0, Math.min(1, ((at.x - a.x) * abx + (at.y - a.y) * aby) / len2))
      const d = Math.hypot(a.x + abx * t - at.x, a.y + aby * t - at.y)
      if (d > px || (best && d >= best.d)) continue
      const w: V3 = [wa[0] + (wb[0] - wa[0]) * t, wa[1] + (wb[1] - wa[1]) * t, wa[2] + (wb[2] - wa[2]) * t]
      if (dist(w, cam) > maxDepth) continue
      best = { edge: g, d }
    }
  }
  return best?.edge
}

/** Ends, midpoints and arc centers of a body's B-rep edges. */
export function snapPoints(m: MeshData): Snaps {
  const out: Snaps = { vertex: [], midpoint: [], center: [], lines: [] }
  // Edges meet at vertices: keep each point once per kind.
  const seen = new Set<string>()
  const add = (list: V3[], p: V3) => {
    const k = (list === out.vertex ? 'v' : 'c') + p.map((v) => v.toFixed(3)).join(',')
    if (seen.has(k)) return
    seen.add(k)
    list.push(p)
  }
  const e = m.edges
  const groups = m.edgeGroups?.length ? m.edgeGroups : new Uint32Array([0, e.length / 3])
  for (let g = 0; g < groups.length; g += 2) {
    const start = groups[g]
    const count = groups[g + 1]
    if (count < 2) continue
    // Edges are line segments: points 2i and 2i+1. Join them into a polyline.
    const pts: V3[] = []
    for (let i = start; i < start + count; i++) {
      const p: V3 = [e[i * 3], e[i * 3 + 1], e[i * 3 + 2]]
      const last = pts[pts.length - 1]
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) > 1e-6) pts.push(p)
    }
    if (pts.length < 2) continue
    out.lines.push(pts)
    const a = pts[0]
    const b = pts[pts.length - 1]
    const closed = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4
    if (!closed) {
      add(out.vertex, a)
      add(out.vertex, b)
    }
    // Midpoint along the length.
    let total = 0
    for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i])
    if (!closed && total > 1e-6) {
      let walked = 0
      for (let i = 1; i < pts.length; i++) {
        const d = dist(pts[i - 1], pts[i])
        if (walked + d >= total / 2) {
          const t = (total / 2 - walked) / (d || 1)
          const p0 = pts[i - 1]
          const p1 = pts[i]
          out.midpoint.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t])
          break
        }
        walked += d
      }
    }
    // Arcs and circles: the center of the circle through three points.
    if (pts.length >= 3) {
      const c = circleCenter(pts[0], pts[Math.floor(pts.length / 3)], pts[Math.floor((2 * pts.length) / 3)])
      if (c && pts.every((p) => Math.abs(dist(p, c) - dist(pts[0], c)) < Math.max(1e-3, dist(pts[0], c) * 0.02))) add(out.center, c)
    }
  }

  return out
}

function dist(a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** Center of the circle through three points, or undefined when collinear. */
function circleCenter(a: V3, b: V3, c: V3): V3 | undefined {
  const ab = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  const ac = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])
  const n = new THREE.Vector3().crossVectors(ab, ac)
  const n2 = n.lengthSq()
  if (n2 < 1e-12) return undefined
  const t1 = new THREE.Vector3().crossVectors(n, ab).multiplyScalar(ac.lengthSq())
  const t2 = new THREE.Vector3().crossVectors(ac, n).multiplyScalar(ab.lengthSq())
  const o = t1.add(t2).divideScalar(2 * n2)

  return [a[0] + o.x, a[1] + o.y, a[2] + o.z]
}
