// A screw in its thread, turned by a hand or a driver. It runs free (a
// little friction) until its head seats; from there every degree stretches
// it and squeezes the parts, so the torque it takes rises with the clamp
// force (thread and head friction plus the pitch). Quasi-static: a screw
// stays where the torque leaves it.

import type { Pose } from './physics'
import { quatOf } from './motion'
import type { ScrewPlan } from './rig'
import type { ScrewNow } from './try-world'
import { add3, mul3, sub3 } from './vec3'
import { rotate } from './physics'

export interface ScrewRun {
  /** Tightened from as built, rad, and how fast (rad/s). */
  readonly angle: number
  readonly speed: number
  /** Turns by up to this much (rad) with up to this torque (N·m); the torque it took. */
  turn(by: number, torque: number, dt: number): number
  rest(): void
  pose(): Pose
  now(): Omit<ScrewNow, 'body'>
}

export function createScrew(p: ScrewPlan): ScrewRun {
  /** mm of travel per rad. */
  const lead = p.pitch / (2 * Math.PI)
  let seat = p.seat / lead
  const out = (p.stops ? p.stops[0] : p.seat - p.engagement) / lead
  const last = p.stops ? p.stops[1] / lead : Infinity
  let angle = p.start / lead
  let speed = 0
  let torque = 0
  let yielded = false
  const clampAt = (a: number) => p.stops ? 0 : Math.max(0, (a - seat) * lead * p.stiffness)
  const move = (to: number, dt: number) => {
    speed = (to - angle) / dt
    angle = to
  }
  return {
    get angle() { return angle },
    get speed() { return speed },
    turn(by, most, dt) {
      if (!by || most < p.running) {
        move(angle, dt)
        return (torque = Math.sign(by) * Math.min(most, p.running))
      }
      if (by > 0) {
        // As far as this torque turns it, never back.
        const end = p.stops ? last : seat + (most - p.running) / p.tighten / p.stiffness / lead
        move(Math.max(angle, Math.min(angle + by, end)), dt)
        // Past yield the screw stretches for good: the force stays, the seat moves on.
        if (clampAt(angle) > p.yield) {
          seat = angle - p.yield / p.stiffness / lead
          yielded = true
        }
        return (torque = angle >= end - 1e-9 ? most : p.running + clampAt(angle) * p.tighten)
      }
      const takes = p.running + clampAt(angle) * p.loosen
      if (takes > most) {
        move(angle, dt)
        return (torque = -most)
      }
      move(Math.max(out, angle + by), dt)
      return (torque = -takes)
    },
    rest() {
      speed = 0
      torque = 0
    },
    pose() {
      const q = quatOf(p.axis, ((p.left ? -angle : angle) * 180) / Math.PI)
      return { q, t: add3(sub3(p.origin, rotate(q, p.origin)), mul3(p.axis, angle * lead)) }
    },
    now() {
      const clamp = clampAt(angle)
      return { gap: Math.max(0, (seat - angle) * lead), clamp, torque, state: angle <= out + 1e-9 ? 'out' : yielded ? 'yielded' : clamp > 0 ? 'seated' : 'loose' }
    },
  }
}
