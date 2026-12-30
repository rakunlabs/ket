// Trying the design with the mouse and its control panel: a try world
// running in the page. Bodies are pulled like with a finger, joints and
// screws turned by hand, motors run from the panel; the document never
// changes.

import type { Doc } from '../engine'
import type { MeshData } from '../engine/kernel'
import type { MotionPlan, V3 } from '../engine/motion'
import { initPhysics, type Pose } from '../engine/physics'
import type { RigPlan } from '../engine/rig'
import { createRigRun, type RigRun } from '../engine/rig-run'
import { createTryWorld, type JointNow, type ScrewNow, tryWeights, type TryWorld } from '../engine/try-world'

export class Trial {
  on = $state(false)
  held = $state(false)
  pulling = $state('')
  turning = $state('')
  note = $state('')
  /** Turn joints with the mouse instead of pulling. */
  turn = $state(false)
  /** Most torque of the hand, N·m. */
  torque = $state(1)
  rig = $state.raw<RigPlan>()
  controls = $state<Record<string, number>>({})
  sensors = $state.raw<Record<string, number>>({})
  motors = $state.raw<ReturnType<RigRun['motors']>>([])
  screws = $state.raw<ScrewNow[]>([])
  powered = $state(true)
  private world: TryWorld | undefined
  private panel: RigRun | undefined
  private raf = 0
  private last = 0
  private shown = 0
  private run = 0
  private angle = 0
  private from = 0
  private left = false

  constructor(private pose: (p: Map<string, Pose> | undefined) => void) {}

  /** held: undefined takes what the design says (a machine on a bench, a vehicle). */
  async start(doc: Doc, meshes: MeshData[], plan: MotionPlan, held?: boolean) {
    this.stop()
    const run = this.run
    await initPhysics()
    if (run !== this.run) return
    this.held = held ?? plan.rig?.held ?? false
    this.world = createTryWorld(meshes, plan, tryWeights(doc), { held: this.held })
    this.rig = plan.rig
    this.panel = plan.rig && createRigRun(plan.rig, this.world)
    this.controls = this.panel?.controls() ?? {}
    this.powered = true
    this.note = this.world.notes[0] ?? ''
    this.read()
    this.on = true
    this.last = performance.now()
    const tick = (now: number) => {
      if (!this.world) return
      const dt = Math.min(0.05, (now - this.last) / 1000)
      if (this.panel) this.panel.step(dt)
      else this.world.step(dt)
      this.last = now
      this.pose(this.world.poses())
      // Readings a person can follow.
      if (now - this.shown > 100) {
        this.shown = now
        this.read()
      }
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  private read() {
    if (!this.panel || !this.world) return
    this.sensors = this.panel.sensors()
    this.motors = this.panel.motors()
    this.screws = this.world.screws()
    if (this.panel.errors.length) this.note = this.panel.errors[0]
  }

  set(name: string, value: number) {
    this.panel?.set(name, value)
    this.controls = this.panel?.controls() ?? {}
  }

  power(on: boolean) {
    this.panel?.power(on)
    this.powered = on
  }

  grab(body: string, at: V3): boolean {
    const ok = !!this.world?.grab(body, at)
    if (ok) this.pulling = body
    else {
      const by = this.world?.threaded(body)?.screw
      this.note = by && by !== body ? `${body} moves with the screw ${by}: turn that` : `${body} is a still part, held in place`
    }
    return ok
  }

  drag(to: V3) {
    this.world?.drag(to)
  }

  isScrew(body: string) {
    const t = this.world?.threaded(body)
    return !!t && (t.screw === body || !!this.world?.joint(body))
  }

  /** Takes hold of a turning joint; its line in space, or undefined when it does not turn. */
  grip(body: string): JointNow | undefined {
    if (!this.world?.turn(body, 0, this.torque)) return undefined
    this.turning = body
    this.angle = 0
    const j = this.world.joint(body)
    this.from = j?.amount ?? 0
    this.left = !!this.world.threaded(body)?.left
    this.note = ''
    return j
  }

  /** Turns what is held by some more degrees. */
  twist(by: number) {
    // A left-hand screw tightens the other way round.
    this.angle += this.left ? -by : by
    // Past a stop the hand slips: turning back answers at once instead of unwinding first.
    const now = (this.world?.joint(this.turning)?.amount ?? 0) - this.from
    if (this.world?.threaded(this.turning)?.stuck) this.angle = Math.max(now - 180, Math.min(now + 180, this.angle))
    this.world?.turn(this.turning, this.angle, this.torque)
    this.note = this.world?.threaded(this.turning)?.end && Math.abs(this.angle - now) > 20 ? `${this.turning} is at the end of its travel: turn it the other way` : ''
  }

  release() {
    this.world?.release()
    this.world?.turn(undefined)
    this.pulling = ''
    this.turning = ''
  }

  stop() {
    this.run++
    cancelAnimationFrame(this.raf)
    this.world?.dispose()
    this.world = undefined
    this.panel = undefined
    this.rig = undefined
    this.on = false
    this.pulling = ''
    this.turning = ''
    this.note = ''
    this.pose(undefined)
  }
}
