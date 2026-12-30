// Rig commands: motors, screws, sensors and the control panel of a design,
// and run_controls, which operates the panel headless so a model can check
// that the machine does what its buttons say.

import { z } from 'zod'

import { actuatorKey } from './actuators'
import { type Actuator, type Control, type Doc, type Rig, type RigScrew, type Sensor, cloneDoc } from './doc'
import { evaluate, namesIn } from './expr'
import { define } from './registry'
import { RIG_TIME, partLimits, rigUnknowns } from './rig'
import { controlDefault } from './rig-run'
import { featureRef, ident } from './schema'
import { SERVOS, servoKey } from './servos'
import { METRIC_SIZES } from './stdparts'

const v3n = z.tuple([z.number(), z.number(), z.number()])
const mode = z.enum(['merge', 'replace']).default('merge').describe('merge adds or replaces by name; replace sets the whole list')
const remove = z.array(z.string()).optional().describe('Names to take out')

function merged<T>(old: T[] | undefined, add: T[], key: (t: T) => string, how: 'merge' | 'replace', drop: string[] | undefined, what: string): T[] {
  const names = add.map(key)
  const twice = names.find((n, i) => names.indexOf(n) !== i)
  if (twice) throw new Error(`${what} "${twice}" is given twice`)
  const have = how === 'replace' ? [] : (old ?? [])
  for (const n of drop ?? []) if (!(old ?? []).some((x) => key(x) === n)) throw new Error(`no ${what} "${n}"; there are: ${(old ?? []).map(key).join(', ') || '(none)'}`)
  const out = have.filter((x) => !drop?.includes(key(x)))
  for (const x of add) {
    const i = out.findIndex((y) => key(y) === key(x))
    if (i < 0) out.push(x)
    else out[i] = x
  }
  return out
}

/** Writes one list of the rig; an empty rig leaves the document. */
function withRig(doc: Doc, change: (rig: Rig) => void): Doc {
  const next = cloneDoc(doc)
  const rig: Rig = { ...(next.rig ?? {}) }
  change(rig)
  for (const k of ['actuators', 'sensors', 'controls', 'screws'] as const) if (!rig[k]?.length) delete rig[k]
  if (Object.values(rig).some((v) => v !== undefined)) next.rig = rig
  else delete next.rig
  // One namespace: an expression must mean one thing.
  const seen = new Map<string, string>([[RIG_TIME, 'the time in seconds'], ...next.parameters.map((p) => [p.name, 'a parameter'] as [string, string])])
  for (const [kind, list] of [['a control', next.rig?.controls], ['a sensor', next.rig?.sensors]] as const)
    for (const x of list ?? []) {
      if (seen.has(x.name)) throw new Error(`"${x.name}" is already ${seen.get(x.name)}; expressions read controls, sensors and parameters by name, so pick another name`)
      seen.set(x.name, kind)
    }
  return next
}

const syntax = (where: string, e: string | undefined) => {
  if (e === undefined) return
  try {
    namesIn(e)
    evaluate(e, () => 1)
  } catch (err) {
    const text = (err as Error).message
    if (!/division by zero|finite/.test(text)) throw new Error(`${where} = "${e}": ${text}`)
  }
}
const body = (doc: Doc, where: string, n: string | undefined) => {
  if (n !== undefined && !doc.features.some((f) => f.name === n)) throw new Error(`${where}: no feature "${n}"`)
}
const pending = (doc: Doc) => {
  const u = rigUnknowns(doc)
  return u.length ? `; still to add: ${u.join('; ')}` : ''
}

define({
  name: 'set_actuators',
  group: 'motion',
  kind: 'mutate',
  description:
    'Put motors, servos and pistons on joints, so the design runs under its own power in Try it (the document stays as it is). body is a body that turns or slides: a gear of a train (the whole train turns with it, at its ratios), a mated part (revolute, slider), a set_motion joint, or a screw of set_screws. mode speed: command in rpm (slides mm/s); position (servo): degrees or mm, the value of the mate; force: N·m or N. command, power and brake are expressions over controls (set_controls), sensors (set_sensors), parameters and t (seconds), e.g. "power * dir * rpm" or "(1 - closed) * 20". Limits make it real: part (a servo or actuator of the library) or torque (stall) and speed (no-load); a motor too weak for its load slows down and stalls. Without limits it is as strong as needed. Then set_controls, and check with run_controls.',
  args: z.object({
    actuators: z
      .array(
        z.object({
          name: ident,
          body: featureRef,
          mode: z.enum(['speed', 'position', 'force']),
          command: z.string().min(1).describe('Expression: rpm or mm/s, degrees or mm, N·m or N'),
          power: z.string().optional().describe('On while this expression is not 0 (default on); off, it turns freely unless braked or self-locking'),
          brake: z.string().optional().describe('Expression 0..1: share of the torque that holds it when it is off'),
          part: z.string().optional().describe('Library servo or actuator (find_std_parts), e.g. "MG996R", "AK70-10": torque and speed from its datasheet'),
          torque: z.number().positive().optional().describe('Stall torque at this joint, N·m (after its gearbox); slides: force, N'),
          speed: z.number().positive().optional().describe('No-load speed at this joint, rpm; slides: mm/s'),
          self_locking: z.boolean().optional().describe('Holds its place without power (worm gear, lead screw)'),
        }),
      )
      .max(40)
      .default([]),
    remove,
    mode,
  }),
  examples: [
    { actuators: [{ name: 'motor', body: 'pinion', mode: 'speed', command: 'dir * rpm', power: 'power', torque: 0.4, speed: 1500 }] },
    { actuators: [{ name: 'shoulder', body: 'upper_arm', mode: 'position', command: 'shoulder_angle', part: 'MG996R' }] },
  ],
  apply(doc, a) {
    for (const x of a.actuators) {
      const at = `actuator ${x.name}`
      body(doc, at, x.body)
      syntax(`${at} command`, x.command)
      syntax(`${at} power`, x.power)
      syntax(`${at} brake`, x.brake)
      if (x.part && !partLimits(x.part)) throw new Error(`${at}: unknown part "${x.part}"; servos: ${Object.keys(SERVOS).join(', ')}; actuators: find_std_parts kind "actuator". For another motor give torque and speed`)
    }
    const list = a.actuators.map((x): Actuator => (x.part ? { ...x, part: actuatorKey(x.part) ?? servoKey(x.part) } : x))
    const next = withRig(doc, (rig) => (rig.actuators = merged(rig.actuators, list, (x) => x.name, a.mode, a.remove, 'actuator')))
    return { doc: next, summary: `actuators: ${next.rig?.actuators?.map((x) => `${x.name} (${x.body})`).join(', ') || 'none'}${pending(next)}` }
  },
})

define({
  name: 'set_screws',
  group: 'motion',
  kind: 'mutate',
  description:
    'Say which bodies are screws that can be turned in Try it: with the mouse (Turn), or by an actuator (a screwdriver). A screw moves by its pitch per turn, seats, then clamps: the torque rises with the clamp force (thread and head friction), it stops where the torque ends, loosens the other way, comes out at the end of its thread and yields when overtightened (class 8.8). Library screws and bolts (std_part) know their size, axis and place; for others give size, axis (the way it moves when tightened) and origin. As built it is seated: start_out backs it out at the start. The body must be the screw alone, not joined with others. The thread is calculated, not collided: it does not check that the hole fits (check_assembly does).',
  args: z.object({
    screws: z
      .array(
        z.object({
          body: featureRef,
          into: featureRef.optional().describe('The part it is screwed into, when that part moves (default the still parts)'),
          size: z.string().optional().describe(`Metric size: ${Object.keys(METRIC_SIZES).join(', ')}`),
          d: z.number().positive().optional().describe('Thread diameter, mm (instead of size)'),
          pitch: z.number().positive().optional().describe('Travel per turn, mm (default coarse)'),
          head_d: z.number().positive().optional().describe('Head diameter, mm'),
          axis: v3n.optional(),
          origin: v3n.optional().describe('A point on the axis, mm'),
          left_hand: z.boolean().optional(),
          to_seat: z.number().min(0).optional().describe('Travel from as built to seated, mm (default 0: built seated)'),
          start_out: z.number().min(0).optional().describe('Backed out by this much when Try it starts, mm (default as built)'),
          engagement: z.number().positive().optional().describe('Thread in the material when seated, mm (default 1.5 d)'),
          grip: z.number().positive().optional().describe('Thickness of what it clamps, mm (default 2 d)'),
          clamped_E: z.number().positive().optional().describe("Young's modulus of the clamped parts, MPa (default 2300, printed PLA; aluminium 69000, steel 205000)"),
          friction: z.number().min(0.02).max(1).optional().describe('Thread and head friction (default 0.15)'),
          running_torque: z.number().min(0).optional().describe('Torque before it seats, N·m (default 0.002; a lock nut or a thread cut in plastic takes more)'),
        }),
      )
      .max(100)
      .default([]),
    remove,
    mode,
  }),
  examples: [{ screws: [{ body: 'lid_screw', start_out: 4 }] }],
  apply(doc, a) {
    for (const s of a.screws) {
      body(doc, 'screw', s.body)
      body(doc, `screw ${s.body} into`, s.into)
      if (s.into === s.body) throw new Error(`screw ${s.body}: into is the part it goes into, not the screw itself`)
      if (s.size && !METRIC_SIZES[s.size.toUpperCase()]) throw new Error(`screw ${s.body}: unknown size "${s.size}"; sizes: ${Object.keys(METRIC_SIZES).join(', ')}, or give d and pitch`)
      if (s.axis && !s.axis.some((x) => x)) throw new Error(`screw ${s.body}: axis is zero`)
    }
    const next = withRig(doc, (rig) => (rig.screws = merged<RigScrew>(rig.screws, a.screws, (x) => x.body, a.mode, a.remove, 'screw')))
    return { doc: next, summary: `screws: ${next.rig?.screws?.map((x) => x.body).join(', ') || 'none'}` }
  },
})

define({
  name: 'set_sensors',
  group: 'motion',
  kind: 'mutate',
  description:
    'Measure the running design in Try it: values the control panel shows live and the actuator expressions can use (a limit switch that stops a motor). angle (°), position (mm) and speed (rpm, mm/s) of a joint; torque of an actuator (N·m, N); clamp force of a screw (N); coordinate of a body point along axis (mm); distance between two bodies\' points (mm); touch: 1 while a body touches to (a body, "floor", or anything). Touch sees loose bodies (set_motion physics) against parts and the floor, not two jointed parts against each other: use distance or position for those. tilt of the whole design (°); expr computes from other sensors, controls and parameters, e.g. "motor_rpm / output_rpm".',
  args: z.object({
    sensors: z
      .array(
        z.object({
          name: ident,
          kind: z.enum(['angle', 'speed', 'position', 'torque', 'clamp', 'coordinate', 'distance', 'touch', 'tilt', 'expr']),
          body: featureRef.optional(),
          to: z.string().optional().describe('distance, touch: the other body (touch: or "floor")'),
          actuator: z.string().optional().describe('torque: the actuator'),
          axis: z.enum(['X', 'Y', 'Z']).optional().describe('coordinate (default Z)'),
          at: v3n.optional().describe('coordinate, distance: point on body, mm as built (default its middle)'),
          to_at: v3n.optional().describe('distance: point on to'),
          expr: z.string().optional(),
          label: z.string().max(40).optional(),
          unit: z.string().max(10).optional().describe('Shown unit (known for all but expr)'),
          hidden: z.boolean().optional().describe('Only for expressions, not in the panel'),
        }),
      )
      .max(60)
      .default([]),
    remove,
    mode,
  }),
  examples: [{ sensors: [{ name: 'output_rpm', kind: 'speed', body: 'wheel', label: 'Output' }, { name: 'at_top', kind: 'touch', body: 'load', to: 'stop', hidden: true }] }],
  apply(doc, a) {
    for (const s of a.sensors) {
      const at = `sensor ${s.name}`
      body(doc, at, s.body)
      if (s.to !== 'floor') body(doc, `${at} to`, s.to)
      if (s.to === 'floor' && s.kind !== 'touch') throw new Error(`${at}: only touch knows the floor; use coordinate for a height`)
      if (s.kind === 'expr') {
        if (!s.expr) throw new Error(`${at}: kind expr needs expr`)
        syntax(at, s.expr)
      } else if (s.kind === 'torque') {
        if (!s.actuator) throw new Error(`${at}: kind torque needs actuator`)
        if (!doc.rig?.actuators?.some((x) => x.name === s.actuator)) throw new Error(`${at}: no actuator "${s.actuator}"; add it with set_actuators first`)
      } else if (s.kind !== 'tilt' && !s.body) throw new Error(`${at}: kind ${s.kind} needs body`)
      if (s.kind === 'distance' && !s.to) throw new Error(`${at}: kind distance needs to`)
    }
    const next = withRig(doc, (rig) => (rig.sensors = merged<Sensor>(rig.sensors, a.sensors, (x) => x.name, a.mode, a.remove, 'sensor')))
    return { doc: next, summary: `sensors: ${next.rig?.sensors?.map((x) => x.name).join(', ') || 'none'}${pending(next)}` }
  },
})

define({
  name: 'set_controls',
  group: 'motion',
  kind: 'mutate',
  description:
    'Build the control panel of the design: the user presses Try it and operates the machine with it, like the real one. switch (0/1, stays), button (1 while pressed), slider (min..max, spring: true jumps back), choice (options with values, e.g. Reverse -1, Stop 0, Forward 1), joystick (-1..1 or min..max, jumps back). A control does nothing by itself: actuator expressions (set_actuators) read it by name. Sensors that are not hidden show below as live readings, and an emergency stop is always there. held false lets the design move over the floor (a vehicle, a walking robot); default true, fixed like a machine on a bench. Give controls the names and ranges of the real machine, start in a safe state (power off), then check with run_controls.',
  args: z.object({
    title: z.string().max(60).optional(),
    held: z.boolean().optional(),
    controls: z
      .array(
        z.object({
          name: ident,
          kind: z.enum(['switch', 'button', 'slider', 'choice', 'joystick']),
          label: z.string().max(40).optional(),
          min: z.number().optional(),
          max: z.number().optional(),
          step: z.number().positive().optional(),
          default: z.number().optional().describe('Value at the start (default 0, or the nearest in range; choice: the first option)'),
          unit: z.string().max(10).optional(),
          spring: z.boolean().optional(),
          options: z.array(z.object({ label: z.string().max(24), value: z.number() })).min(2).max(8).optional(),
        }),
      )
      .max(40)
      .default([]),
    remove,
    mode,
  }),
  examples: [{ title: 'Gearbox', controls: [{ name: 'power', kind: 'switch', label: 'Motor power' }, { name: 'rpm', kind: 'slider', min: 0, max: 1500, default: 600, unit: 'rpm', label: 'Speed' }, { name: 'dir', kind: 'choice', label: 'Direction', options: [{ label: 'Forward', value: 1 }, { label: 'Reverse', value: -1 }] }] }],
  apply(doc, a) {
    for (const c of a.controls) {
      if (c.kind === 'slider' && (c.min === undefined || c.max === undefined)) throw new Error(`control ${c.name}: a slider needs min and max`)
      if (c.kind === 'choice' && !c.options) throw new Error(`control ${c.name}: a choice needs options: [{ label, value }]`)
      if (c.min !== undefined && c.max !== undefined && c.min >= c.max) throw new Error(`control ${c.name}: min must be below max`)
      const d = controlDefault(c)
      if (c.kind === 'choice' ? !c.options!.some((o) => o.value === d) : d < (c.min ?? (c.kind === 'joystick' ? -1 : 0)) || d > (c.max ?? 1)) throw new Error(`control ${c.name}: default ${d} is not ${c.kind === 'choice' ? 'one of its options' : 'in its range'}`)
    }
    const next = withRig(doc, (rig) => {
      rig.controls = merged<Control>(rig.controls, a.controls, (x) => x.name, a.mode, a.remove, 'control')
      if (a.title !== undefined) rig.title = a.title
      if (a.held !== undefined) rig.held = a.held
    })
    return { doc: next, summary: `control panel: ${next.rig?.controls?.map((x) => x.name).join(', ') || 'none'}${pending(next)}` }
  },
})

define({
  name: 'get_controls',
  group: 'query',
  kind: 'query',
  description: 'Read how the design is operated in Try it: controls with their range and start value, actuators with the joint they drive and their limits (from the datasheet when they have a part), sensors, screws with their pitch, travel and the torque per clamp force, and problems (a body without a joint, a name nothing defines).',
  args: z.object({}),
  async run(ctx) {
    if (!ctx.doc.rig) return { note: 'No motors or controls yet: set_actuators drives joints, set_controls makes the panel, set_sensors the readings, set_screws what can be screwed. get_motion lists the joints there are.' }
    const { rig, problems } = await ctx.kernel.motion()
    const r = (v: number) => Number(v.toPrecision(4))
    return {
      ...(rig!.title ? { title: rig!.title } : {}),
      held: rig!.held,
      controls: rig!.controls.map((c) => ({ ...c, start: controlDefault(c) })),
      actuators: rig!.actuators.map(({ torque, speed, ...a }) => ({
        ...a,
        stall: torque === undefined ? 'unlimited' : `${r(torque)} ${a.joint === 'rotate' ? 'N·m' : 'N'}`,
        no_load: speed === undefined ? 'unlimited' : a.joint === 'rotate' ? `${r((speed * 30) / Math.PI)} rpm` : `${r(speed * 1000)} mm/s`,
      })),
      sensors: rig!.sensors,
      screws: rig!.screws.map((s) => ({ body: s.body, ...(s.into ? { into: s.into } : {}), pitch: s.pitch, starts_out_mm: r(s.seat - s.start), engagement: s.engagement, tighten_Nm_per_kN: r(s.tighten * 1000), loosen_Nm_per_kN: r(s.loosen * 1000), yields_at_N: Math.round(s.yield), yields_at_Nm: r(s.yield * s.tighten) })),
      ...(problems.length ? { problems } : {}),
    }
  },
})

define({
  name: 'run_controls',
  group: 'query',
  kind: 'query',
  description:
    'Operate the control panel without showing it and read what the machine does: the same physics as Try it. steps happen at their time: set controls ({ power: 1, rpm: 800 }), cut the power (emergency stop), push a body with newtons, or turn a body or screw by hand (degrees, with at most torque N·m). Returns controls, sensors, each actuator\'s speed and torque (stalled: too weak for its load), screws (mm to go, clamp force, torque) and joints at sample times. expect checks expressions over sensors, controls and parameters, e.g. "abs(output_rpm - 300) < 15": at a time, or at the end; ok tells whether all held. Run it after every change of the rig: each control does what its label says, both directions, at full load, and nothing stalls that should move.',
  args: z.object({
    seconds: z.number().positive().max(30).optional().describe('Default 3'),
    samples: z.number().int().min(1).max(30).optional().describe('Default 4'),
    held: z.boolean().optional().describe("Default the panel's"),
    steps: z
      .array(
        z.object({
          at: z.number().min(0).default(0).describe('Seconds'),
          set: z.record(z.string(), z.number()).optional().describe('Control values'),
          power: z.boolean().optional().describe('false: emergency stop; true: power back'),
          turn: z.object({ body: featureRef, angle: z.number().describe('Degrees; screws: positive tightens'), torque: z.number().positive().optional().describe('N·m (default 1)') }).nullable().optional().describe('By hand; null lets go'),
          push: z.array(z.object({ body: featureRef, force: v3n, at: v3n.optional() })).max(12).optional().describe('Forces from now on; [] ends them'),
        }),
      )
      .max(100)
      .default([]),
    expect: z.array(z.object({ expr: z.string(), at: z.number().positive().optional().describe('Seconds (default the end)') })).max(40).optional(),
  }),
  examples: [{ seconds: 3, steps: [{ at: 0, set: { power: 1, rpm: 600 } }, { at: 2, power: false }], expect: [{ expr: 'abs(output_rpm - 150) < 10', at: 1.8 }] }],
  async run(ctx, a) {
    if (!ctx.doc.rig) throw new Error('nothing to operate: add set_actuators, set_screws, set_sensors or set_controls first')
    return ctx.kernel.runRig({ ...a, seconds: a.seconds ?? 3, samples: a.samples ?? 4 })
  },
})
