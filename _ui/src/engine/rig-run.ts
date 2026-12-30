// Runs the rig in a try world: the panel's values, the sensors and the
// expressions that turn them into what each motor does. Used by the
// viewport, the shared page and run_controls.

import type { Control } from './doc'
import { evaluate } from './expr'
import type { RigPlan } from './rig'
import { RIG_TIME } from './rig'
import type { TryWorld } from './try-world'
import { len3, sub3 } from './vec3'

export interface RigRun {
  /** Sets a control; the value is kept inside its range. */
  set(name: string, value: number): void
  /** Cuts the power of every motor (brakes and self-locking drives hold). */
  power(on: boolean): void
  readonly powered: boolean
  step(dt: number): void
  readonly time: number
  controls(): Record<string, number>
  sensors(): Record<string, number>
  motors(): { name: string; on: boolean; speed: number; torque: number; unit: 'rpm' | 'mm/s'; stalled: boolean }[]
  /** An expression over controls, sensors, parameters and t. */
  value(expr: string): number
  /** What went wrong in an expression, once each. */
  errors: string[]
}

export const controlDefault = (c: Control) => c.default ?? (c.kind === 'choice' ? (c.options?.[0]?.value ?? 0) : Math.max(c.min ?? (c.kind === 'joystick' ? -1 : 0), Math.min(c.max ?? 1, 0)))

export const controlRange = (c: Control): [number, number] => [c.min ?? (c.kind === 'joystick' ? -1 : 0), c.max ?? 1]

export function createRigRun(rig: RigPlan, world: TryWorld): RigRun {
  const controls = new Map(rig.controls.map((c) => [c.name, controlDefault(c)]))
  const sensors = new Map<string, number>()
  const errors: string[] = []
  const on = new Map<string, boolean>()
  let time = 0
  let powered = true
  const lookup = (n: string) => controls.get(n) ?? sensors.get(n) ?? rig.params[n] ?? (n === RIG_TIME ? time : undefined)
  const calc = (where: string, e: string | undefined, fallback: number) => {
    if (e === undefined) return fallback
    try {
      return evaluate(e, lookup)
    } catch (err) {
      const text = `${where} = "${e}": ${(err as Error).message}`
      if (!errors.includes(text)) errors.push(text)
      return 0
    }
  }
  const read = () => {
    for (const s of rig.sensors) {
      const j = s.kind === 'angle' || s.kind === 'position' || s.kind === 'speed' ? world.joint(s.body!) : undefined
      let v = 0
      if (s.kind === 'speed') v = j ? (j.kind === 'rotate' ? j.speed / 6 : j.speed) : 0
      else if (s.kind === 'angle' || s.kind === 'position') v = j?.amount ?? 0
      else if (s.kind === 'torque') v = world.motor(s.actuator!).torque
      else if (s.kind === 'clamp') v = world.screws().find((x) => x.body === s.body)?.clamp ?? 0
      else if (s.kind === 'coordinate') v = world.point(s.body!, s.at)['XYZ'.indexOf(s.axis ?? 'Z')]
      else if (s.kind === 'distance') v = len3(sub3(world.point(s.body!, s.at), world.point(s.to!, s.to_at)))
      else if (s.kind === 'touch') v = world.touching(s.body!, s.to) ? 1 : 0
      else if (s.kind === 'tilt') v = world.state().tilt
      else v = calc(`sensor ${s.name}`, s.expr, 0)
      sensors.set(s.name, v)
    }
  }
  // Sensors may use later ones: known names from the first reading on.
  for (const s of rig.sensors) sensors.set(s.name, 0)
  read()
  const step = (dt: number) => {
    for (const a of rig.actuators) {
      const cmd = calc(`actuator ${a.name} command`, a.command, 0)
      const live = powered && calc(`actuator ${a.name} power`, a.power, 1) !== 0
      on.set(a.name, live)
      const turn = a.joint === 'rotate'
      const target = a.mode === 'force' ? cmd : a.mode === 'speed' ? (turn ? (cmd * Math.PI) / 30 : cmd / 1000) : turn ? (cmd * Math.PI) / 180 : cmd / 1000
      world.drive(a.name, { mode: a.mode, target, on: live, brake: calc(`actuator ${a.name} brake`, a.brake, 0) })
    }
    world.step(dt)
    time += dt
    read()
  }
  return {
    errors,
    set(name, value) {
      const c = rig.controls.find((x) => x.name === name)
      if (!c) throw new Error(`no control "${name}"; there are: ${rig.controls.map((x) => x.name).join(', ') || '(none; add them with set_controls)'}`)
      const [lo, hi] = controlRange(c)
      controls.set(name, c.kind === 'choice' ? value : Math.max(lo, Math.min(hi, value)))
    },
    power(x) { powered = x },
    get powered() { return powered },
    get time() { return time },
    step,
    controls: () => Object.fromEntries(controls),
    sensors: () => Object.fromEntries(sensors),
    motors: () => rig.actuators.map((a) => {
      const j = world.joint(a.body)
      const m = world.motor(a.name)
      return { name: a.name, on: !!on.get(a.name), speed: (j?.speed ?? 0) / (a.joint === 'rotate' ? 6 : 1), torque: m.torque, unit: a.joint === 'rotate' ? 'rpm' : 'mm/s', stalled: m.stalled }
    }),
    value: (e) => evaluate(e, lookup),
  }
}
