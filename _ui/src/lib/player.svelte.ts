// Playback: advances the driven parameter in real time and poses the body
// meshes from the motion plan, with loose bodies from a Rapier world running
// in the page and soft bodies from a NeDO world on the GPU. Nothing is
// rebuilt while playing; Stop puts every body back and, with "keep", writes
// the reached value to the document once.

import type { MeshData } from '../engine/kernel'
import type { MotionPlan } from '../engine/motion'
import { createWorld, drivenPose, initPhysics, type PhysicsWorld, type Pose } from '../engine/physics'
import { createSoftWorld, setSoftWeights, type SoftWorld } from '../engine/soft-world'
import nedoWeights from 'nedo-web-sim/assets/weights/nedo-2026-12-05.fp32.nedw?url'

setSoftWeights(new URL(nedoWeights, import.meta.url))

export class Player {
  playing = $state(false)
  value = $state(0)
  time = $state(0)
  speed = $state(1)
  error = $state('')

  private plan: MotionPlan | undefined
  private world: PhysicsWorld | undefined
  private soft: SoftWorld | undefined
  private raf = 0
  private last = 0
  private dir = 1
  /** Bumped by stop, so a start still loading its worlds gives up. */
  private run = 0

  constructor(
    private pose: (p: Map<string, Pose> | undefined) => void,
    private deform: (d: Map<string, Float32Array> | undefined) => void = () => {},
  ) {}

  get param() {
    return this.plan?.param
  }

  async start(plan: MotionPlan, meshes: MeshData[]) {
    this.stop()
    const run = this.run
    this.error = ''
    this.plan = plan
    this.value = plan.base
    this.time = 0
    this.dir = 1
    if (plan.physics.length) {
      try {
        await initPhysics()
        if (run !== this.run) return
        this.world = createWorld(meshes, plan)
      } catch (e) {
        if (run !== this.run) return
        this.error = `physics: ${(e as Error).message}`
      }
    }
    if (plan.physics.some((p) => p.soft)) {
      try {
        const soft = await createSoftWorld(meshes, plan, { play: true })
        if (run !== this.run) return soft?.dispose()
        this.soft = soft
        if (soft?.notes.length) this.error = soft.notes[0]
      } catch (e) {
        if (run !== this.run) return
        this.error = `soft bodies: ${(e as Error).message}`
      }
    }
    if (!plan.moves.length && !this.world && !this.soft) {
      this.error ||= plan.problems[0] ?? 'Nothing moves yet: drive a gear train from a parameter, or add joints or loose bodies with set_motion.'
      return
    }
    this.resume()
  }

  private advance(dt: number) {
    const p = this.plan!
    this.time += dt
    let v = this.value + p.speed * dt * this.dir
    if (p.range && p.mode !== 'forever') {
      const [lo, hi] = p.range
      if (p.mode === 'loop') {
        if (v > hi) v = lo + ((v - lo) % (hi - lo || 1))
      } else if (v > hi || v < lo) {
        this.dir = -this.dir
        v = Math.max(lo, Math.min(hi, v))
      }
    }
    this.value = v
    const poses = new Map<string, Pose>()
    if (this.world) {
      this.world.step(dt, v)
      for (const [k, pose] of this.world.poses()) poses.set(k, pose)
    } else {
      for (const m of p.moves) poses.set(m.body, drivenPose(m, v - p.base))
    }
    this.pose(poses)
    if (this.soft) {
      this.soft.step(dt, v)
      this.deform(this.soft.deformed())
    }
  }

  /** Stops and puts every body back where the document has it. */
  stop() {
    this.run++
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.world?.dispose()
    this.world = undefined
    this.soft?.dispose()
    this.soft = undefined
    this.pose(undefined)
    this.deform(undefined)
  }

  pause() {
    this.playing = false
    cancelAnimationFrame(this.raf)
  }

  resume() {
    if (!this.plan || this.playing) return
    this.playing = true
    this.last = performance.now()
    const tick = (now: number) => {
      if (!this.playing) return
      const dt = Math.min(0.05, (now - this.last) / 1000) * this.speed
      this.last = now
      this.advance(dt)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  /** True when there is a paused run to resume. */
  get paused() {
    return !this.playing && !!this.plan && this.time > 0
  }

  reset() {
    this.stop()
    this.plan = undefined
    this.time = 0
  }
}
