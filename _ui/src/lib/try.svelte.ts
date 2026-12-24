// Trying the design with the mouse: a try world running in the page. Bodies
// are pulled like with a finger; the document never changes.

import type { Doc } from '../engine'
import type { MeshData } from '../engine/kernel'
import type { MotionPlan, V3 } from '../engine/motion'
import { initPhysics, type Pose } from '../engine/physics'
import { createTryWorld, tryWeights, type TryWorld } from '../engine/try-world'

export class Trial {
  on = $state(false)
  held = $state(false)
  pulling = $state('')
  note = $state('')
  private world: TryWorld | undefined
  private raf = 0
  private last = 0
  private run = 0

  constructor(private pose: (p: Map<string, Pose> | undefined) => void) {}

  async start(doc: Doc, meshes: MeshData[], plan: MotionPlan) {
    this.stop()
    const run = this.run
    await initPhysics()
    if (run !== this.run) return
    this.world = createTryWorld(meshes, plan, tryWeights(doc), { held: this.held })
    this.note = this.world.notes[0] ?? ''
    this.on = true
    this.last = performance.now()
    const tick = (now: number) => {
      if (!this.world) return
      this.world.step(Math.min(0.05, (now - this.last) / 1000))
      this.last = now
      this.pose(this.world.poses())
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  grab(body: string, at: V3): boolean {
    const ok = !!this.world?.grab(body, at)
    if (ok) this.pulling = body
    return ok
  }

  drag(to: V3) {
    this.world?.drag(to)
  }

  release() {
    this.world?.release()
    this.pulling = ''
  }

  stop() {
    this.run++
    cancelAnimationFrame(this.raf)
    this.world?.dispose()
    this.world = undefined
    this.on = false
    this.pulling = ''
    this.note = ''
    this.pose(undefined)
  }
}
