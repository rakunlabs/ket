// Arm commands: arm_plan (size the actuators of a QDD arm from links,
// payload and TCP speed; pure, arm.ts) and arm_torques (gravity torque per
// joint of an arm modelled in the doc: actuator std_parts driven by revolute
// mates, at the pose as built and the worst over the joint limits).

import { z } from 'zod'

import { actuatorData, actuatorKey, ktOut } from './actuators'
import { armPlan, staged, gravityTorque } from './arm'
import { counterbalancePlan } from './counterbalance'
import { type Doc, bodies } from './doc'
import type { MateRow } from './motion'
import { type Ctx, define } from './registry'
import { type ChainJoint, forward, jointFrames, round } from './robot'
import { catalogueMass } from './std-mass'
import { featureRef, vec3 } from './schema'
import type { V3 } from './vec3'

define({
  name: 'arm_plan',
  group: 'query',
  kind: 'query',
  description:
    'Size the actuators of a robot arm before modelling it: DOF (4-7; 6 = base yaw, shoulder pitch, elbow pitch, wrist roll, wrist pitch, wrist roll), link lengths or reach, payload (at the tip, arm stretched horizontally: the worst gravity pose), gripper mass, TCP speed and acceleration, link mass per metre, bus voltage. For each joint from the wrist to the base (distal actuators load the proximal ones) it computes the static gravity torque of everything further out (links, actuators, gripper, payload), the dynamic torque to reach the TCP acceleration, the needed continuous (static × sf_continuous) and peak ((static + dynamic) × sf_peak) torque and speed, and picks the lightest QDD actuator in the catalogue that fits (rated, peak at that speed, voltage), unless actuators names one per joint. Reports utilisation, current, gear ratio / backdrivability, total mass, ≈ actuator cost, bus current at peak and while holding, and warnings (shoulder too weak → counterbalance / gas spring / higher ratio, wrist actuators too heavy, high-ratio joints not backdrivable). Quasi-static, planar; check the model with arm_torques.',
  args: z.object({
    dof: z.number().int().min(4).max(7).optional().describe('Joints (default 6)'),
    reach: z.number().positive().max(3).optional().describe('Shoulder axis to TCP, m (split into equal upper arm and forearm after the tool)'),
    links: z.object({ upper: z.number().positive().optional(), forearm: z.number().positive().optional(), tool: z.number().nonnegative().optional() }).optional().describe('Shoulder→elbow, elbow→wrist, wrist→TCP, m (tool default 0.1)'),
    payload_kg: z.number().nonnegative().describe('Payload at the TCP, kg'),
    gripper_kg: z.number().nonnegative().optional().describe('Gripper / tool mass at the TCP, kg (default 0.3)'),
    payload_offset: z.number().nonnegative().optional().describe('Payload centre off the wrist roll axes, m (default 0.03)'),
    tcp_speed: z.number().positive().optional().describe('Max TCP speed, m/s (default 0.5)'),
    tcp_accel: z.number().positive().optional().describe('Max TCP acceleration, m/s² (default 2)'),
    link_kg_per_m: z.number().positive().optional().describe('Link structure per metre, kg/m (default 0.6: Ø40 × 2 aluminium or carbon tube with clamps; printed PETG links ≈ 0.8-1.2)'),
    link_masses: z.object({ upper: z.number().nonnegative().optional(), forearm: z.number().nonnegative().optional() }).optional().describe('Link masses, kg (instead of per metre)'),
    actuators: z.record(z.string(), z.string()).optional().describe('Actuator per joint name, e.g. { "shoulder": "AK10-9" }; the others are picked'),
    volts: z.number().positive().optional().describe('Bus voltage, V (default 24: 6S LiPo; 48: 12S or a supply)'),
    sf_continuous: z.number().min(1).max(4).optional().describe('Rated ≥ static × this (default 1.3)'),
    sf_peak: z.number().min(1).max(4).optional().describe('Peak at speed ≥ (static + dynamic) × this (default 1.5)'),
    counterbalance: z.number().min(0).max(0.9).optional().describe('Share of the shoulder gravity torque a spring / gas spring takes (default 0)'),
    elbow_drive: z.enum(['at_elbow', 'at_shoulder']).optional().describe('at_shoulder: the elbow actuator sits on the shoulder axis and drives the elbow by belt / linkage (default at_elbow)'),
    qdd_only: z.boolean().optional().describe('Only backdrivable actuators (ratio ≤ 10)'),
    reduction: z.record(z.string(), z.number().min(1).max(50)).optional().describe('Extra stage after the actuator per joint (timing belt 20T→60T = 3, cycloidal 10-30), e.g. { "shoulder": 3, "elbow": 2 }: torque × ratio × efficiency, speed ÷ ratio. Lets cheap low-torque actuators (GIM8108-8) drive the shoulder; backdrivability drops with it'),
    reduction_efficiency: z.number().min(0.5).max(1).optional().describe('Efficiency of those stages (default 0.9, one belt stage; cycloidal ≈ 0.8)'),
  }),
  examples: [{ reach: 0.6, payload_kg: 1 }, { dof: 6, links: { upper: 0.3, forearm: 0.25, tool: 0.08 }, payload_kg: 0.5, tcp_speed: 1, volts: 24, counterbalance: 0.5 }],
  run(_ctx, a) {
    return armPlan(a)
  },
})

// ── arm_torques ──────────────────────────────────────────────────────

function parentOf(doc: Doc, name: string): string | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f) return undefined
  if ('mate' in f && f.mate) return f.mate.to
  if (f.type === 'transform') return f.target
  if (f.type === 'boolean') return f.target
  if (f.type === 'instance') return f.of
  if ('target' in f && typeof f.target === 'string') return f.target
  return undefined
}

function ancestors(doc: Doc, name: string): string[] {
  const out: string[] = []
  let p: string | undefined = name
  for (let k = 0; k < 200 && p; k++) {
    out.push(p)
    p = parentOf(doc, p)
  }
  return out
}

function stdActuator(doc: Doc, name: string): string | undefined {
  let f = doc.features.find((x) => x.name === name)
  for (let k = 0; k < 100 && f; k++) {
    if (f.type === 'std_part') return f.kind === 'actuator' ? actuatorKey(f.size) : undefined
    const next: string | undefined = f.type === 'transform' ? f.target : f.type === 'instance' ? f.of : undefined
    f = next ? doc.features.find((x) => x.name === next) : undefined
  }
  return undefined
}

/** The actuator that drives a joint: the joint body itself, or the actuator it is mated onto (through fastened parts). */
function actuatorOf(doc: Doc, joint: string): string | undefined {
  for (const p of ancestors(doc, joint)) {
    const a = stdActuator(doc, p)
    if (a) return a
  }
  return undefined
}

define({
  name: 'arm_torques',
  group: 'query',
  kind: 'query',
  description:
    'Gravity torque per joint of a robot arm modelled in the design: joints are bodies placed by revolute mates (e.g. each link mated revolute on the "output" of a QDD actuator std_part), listed from the base outward. Every visible body riding on a joint loads it at its center of mass (mass_properties; std_parts at catalogue mass), plus an optional payload at a TCP point. Reports per joint the torque in the pose as built and the worst over a sweep of the joint limits (steps per joint), the pose of the worst, the actuator found on the joint (the actuator std_part it is, or is mated onto, or actuators; belt / linkage driven joints: drives names the actuator feature and the reduction, rated / peak are then at the joint after the stage) with rated / peak torque and utilisation, and ok when the worst static torque × factor ≤ rated. counterbalance subtracts a spring\'s share of the gravity torque per joint. Static: no acceleration (arm_plan adds it).',
  args: z.object({
    joints: z.array(featureRef).min(1).describe('Joint bodies from the base outward (each placed by a revolute mate riding on the one before)'),
    payload_kg: z.number().nonnegative().optional().describe('Payload, kg, at tcp'),
    tcp: vec3.optional().describe('TCP point as built, world mm (default: the far end of the last joint body\'s box from its axis)'),
    actuators: z.record(z.string(), z.string()).optional().describe('Actuator per joint body, overriding what is found'),
    drives: z
      .record(z.string(), z.object({ actuator: z.string().describe('An actuator std_part feature, or a catalogue size'), reduction: z.number().min(1).max(50).optional().describe('Stage after it (belt 20T→40T = 2)'), efficiency: z.number().min(0.5).max(1).optional().describe('Of that stage (default 0.9)') }))
      .optional()
      .describe('Joints driven from elsewhere (an actuator on the turret turning the upper arm by belt): joint body → its actuator and the stage ratio; torque × ratio × efficiency'),
    counterbalance: z.record(z.string(), z.number().min(0).max(0.9)).optional().describe('Share of the gravity torque a spring carries per joint body, e.g. { "upper_j": 0.6 } (counterbalance_plan residual_pct says how close a gas spring gets): subtracted in every pose; unbalanced_worst_nm keeps the torque without it'),
    steps: z.number().int().min(2).max(13).optional().describe('Samples per joint over its limits (default 5; joints without limits ±90° from as built)'),
    factor: z.number().min(1).max(4).optional().describe('Rated ≥ worst static × this (default 1.3)'),
    density: z.number().positive().max(25).optional().describe('g/cm³ for bodies without a material density (default 1.24, PLA)'),
  }),
  examples: [{ joints: ['j1_link', 'j2_link', 'j3_link'], payload_kg: 0.5 }],
  async run(ctx: Ctx, a) {
    const doc = ctx.doc
    const plan = await ctx.kernel.motion()
    const rows: MateRow[] = plan.mates ?? []
    const chain: ChainJoint[] = a.joints.map((j) => {
      const m = rows.find((x) => x.body === j)
      if (!m) throw new Error(`arm_torques: "${j}" has no mate; joints are bodies placed by a revolute mate (get_mates lists them)`)
      if (m.kind !== 'revolute' && m.kind !== 'cylindrical') throw new Error(`arm_torques: "${j}" is mated ${m.kind}, not revolute`)
      return { name: j, origin: m.origin, axis: m.axis, angle0: m.angle, ...(m.limits?.angle ? { limits: m.limits.angle } : {}) }
    })
    for (let i = 1; i < a.joints.length; i++) {
      if (!ancestors(doc, a.joints[i]).slice(1).includes(a.joints[i - 1])) throw new Error(`arm_torques: "${a.joints[i]}" does not ride on "${a.joints[i - 1]}"; list joints from the base outward, each mated (directly or through fastened parts) onto the one before`)
    }
    const build = await ctx.kernel.build()
    const names = bodies(doc).map((f) => f.name).filter((n) => build.bodies.includes(n) && !n.startsWith('part_') && n !== 'board')
    const items = names.map((name) => {
      const f = doc.features.find((x) => x.name === name)
      const mat = f?.material ? doc.materials?.find((m) => m.name === f.material) : undefined
      return { name, density: mat?.density ?? a.density ?? 1.24 }
    })
    const props = (await ctx.kernel.massProps(items)) as { name: string; mass?: number; center_of_mass?: V3 }[]
    // Each body rides on the outermost joint among its ancestors (-1: the base, loads nothing).
    const masses: { name: string; kg: number; at: V3; on: number }[] = []
    for (const p of props) {
      if (!p.center_of_mass || p.mass === undefined) continue
      const anc = ancestors(doc, p.name)
      let on = -1
      a.joints.forEach((j, i) => {
        if (anc.includes(j)) on = Math.max(on, i)
      })
      if (on < 0) continue
      const g = catalogueMass(doc, p.name)?.mass ?? p.mass
      masses.push({ name: p.name, kg: g / 1000, at: p.center_of_mass, on })
    }
    let tcp = a.tcp?.map(Number) as V3 | undefined
    if (!tcp) {
      const last = build.features.find((f) => f.name === a.joints[a.joints.length - 1])
      const o = chain[chain.length - 1].origin
      if (last?.bbox) {
        const corners: V3[] = []
        for (let k = 0; k < 8; k++) corners.push([last.bbox[k & 1][0], last.bbox[(k >> 1) & 1][1], last.bbox[(k >> 2) & 1][2]])
        tcp = corners.sort((x, y) => Math.hypot(y[0] - o[0], y[1] - o[1], y[2] - o[2]) - Math.hypot(x[0] - o[0], x[1] - o[1], x[2] - o[2]))[0]
      } else tcp = o
    }
    if (a.payload_kg) masses.push({ name: 'payload', kg: a.payload_kg, at: tcp, on: chain.length - 1 })

    const torquesAt = (angles: number[]): number[] => {
      const fr = jointFrames(chain, angles)
      return chain.map((_, i) => {
        const ms = masses.filter((m) => m.on >= i).map((m) => ({ kg: m.kg, at: forward(chain.slice(0, m.on + 1), angles.slice(0, m.on + 1), m.at) as [number, number, number] }))
        return gravityTorque(fr[i].origin as [number, number, number], fr[i].axis as [number, number, number], ms)
      })
    }
    const built = chain.map((j) => j.angle0)
    const now = torquesAt(built)
    const steps = a.steps ?? 5
    const ranges = chain.map((j) => j.limits ?? ([j.angle0 - 90, j.angle0 + 90] as [number, number]))
    let total = Math.pow(steps, chain.length)
    const stepsUsed = total > 20000 ? Math.max(2, Math.floor(Math.pow(20000, 1 / chain.length))) : steps
    total = Math.pow(stepsUsed, chain.length)
    const worst = chain.map(() => ({ nm: 0, pose: built }))
    const raw = chain.map(() => 0)
    const cb = (a.counterbalance ?? {}) as Record<string, number>
    const drives = (a.drives ?? {}) as Record<string, { actuator: string; reduction?: number; efficiency?: number }>
    for (const n of [...Object.keys(cb), ...Object.keys(drives)]) if (!a.joints.includes(n)) throw new Error(`arm_torques: "${n}" in counterbalance / drives is not one of the joints (${a.joints.join(', ')})`)
    const bal = (i: number) => 1 - (cb[chain[i].name] ?? 0)
    const idx = chain.map(() => 0)
    for (let n = 0; n < total; n++) {
      let rem = n
      for (let i = 0; i < chain.length; i++) {
        idx[i] = rem % stepsUsed
        rem = Math.floor(rem / stepsUsed)
      }
      const ang = idx.map((k, i) => ranges[i][0] + ((ranges[i][1] - ranges[i][0]) * k) / (stepsUsed - 1))
      torquesAt(ang).forEach((t, i) => {
        if (Math.abs(t) * bal(i) > worst[i].nm) worst[i] = { nm: Math.abs(t) * bal(i), pose: ang }
        if (Math.abs(t) > raw[i]) raw[i] = Math.abs(t)
      })
    }
    const factor = a.factor ?? 1.3
    const out = chain.map((j, i) => {
      const drive = drives[j.name]
      const key = drive ? (stdActuator(doc, drive.actuator) ?? actuatorKey(drive.actuator)) : ((a.actuators as Record<string, string> | undefined)?.[j.name] ?? actuatorOf(doc, j.name))
      if (drive && !key) throw new Error(`arm_torques: drives.${j.name}.actuator "${drive.actuator}" is neither an actuator std_part in the design nor a catalogue actuator (find_std_parts kind "actuator")`)
      const act = key ? staged(actuatorData(key), drive?.reduction ?? 1, drive?.efficiency ?? 0.9) : undefined
      const need = worst[i].nm * factor
      return {
        joint: j.name,
        load_kg: round(masses.filter((m) => m.on >= i).reduce((s, m) => s + m.kg, 0), 3),
        as_built_nm: round(now[i], 3),
        worst_nm: round(worst[i].nm, 3),
        ...(cb[j.name] ? { counterbalance: cb[j.name], unbalanced_worst_nm: round(raw[i], 3) } : {}),
        worst_pose: Object.fromEntries(chain.map((c, k) => [c.name, round(worst[i].pose[k], 1)])),
        range: ranges[i],
        ...(act
          ? {
              actuator: actuatorKey(key!),
              ...(drive ? { driven_by: drive.actuator, reduction: drive.reduction ?? 1 } : {}),
              rated_nm: round(act.rated_nm, 3),
              peak_nm: round(act.peak_nm, 3),
              utilisation_rated: round(worst[i].nm / act.rated_nm, 3),
              hold_current_a: round(worst[i].nm / ktOut(act), 2),
              ok: act.rated_nm >= need - 1e-9,
            }
          : {}),
        needed_rated_nm: round(need, 3),
      }
    })
    const weak = out.filter((x) => x.ok === false)
    const none = out.filter((x) => x.ok === undefined).map((x) => x.joint)
    return {
      joints: out,
      ok: !weak.length && !none.length,
      ...(weak.length ? { too_weak: weak.map((x) => `${x.joint}: ${x.actuator} rated ${x.rated_nm} N·m < ${x.needed_rated_nm} N·m (worst ${x.worst_nm} × ${factor}); a bigger actuator (arm_plan, find_std_parts kind "actuator" min_rated), a counterbalance spring, or lighter outboard parts`) } : {}),
      ...(none.length ? { no_actuator: `${none.join(', ')}: no actuator std_part found on the joint; give actuators` } : {}),
      tcp: tcp.map((v) => round(v, 2)),
      samples: total,
      bodies: masses.map((m) => ({ body: m.name, kg: round(m.kg, 4), on: chain[m.on].name })),
      note: 'static gravity torque only (no acceleration); sweep over the joint limits with steps per joint; actuators and batteries at catalogue mass',
    }
  },
})

define({
  name: 'counterbalance_plan',
  group: 'query',
  kind: 'query',
  description:
    'Size a spring that carries the gravity torque of an arm link (shoulder, elbow) so the actuator only accelerates it. Give the gravity torque with the link horizontal (torque_nm) or mass_kg + com_mm (+ payload_kg at payload_mm), the joint range (degrees from horizontal, + up) and optionally the mount: anchor [x, y] mm on the fixed part from the pivot (x along the link at 0°, y up) and attach_mm on the link. zero_length: a spring whose force is k × its length (extension spring behind a cable and pulley): anchor above the pivot, k · a · b = m · g · r balances it at every angle; returns k, forces, lengths and how to build it. gas_spring: picks a stock compression gas strut (series 6/15, 8/18, 10/22, 14/28; stroke; F1 fitted by least squares with its progression) whose installed lengths stay within its stroke, searching anchor and attach point within max_radius when they are not given; returns the std_part size, anchor, attach point, installed length range, stroke use, residual torque over the range (what the actuator still holds), dead points. Planar and static: no friction, tolerances or inertia. Place the result with std_part kind "gas_spring" and re-check with arm_torques.',
  args: z.object({
    kind: z.enum(['gas_spring', 'zero_length', 'both']).optional().describe('Default both'),
    torque_nm: z.number().positive().optional().describe('Gravity torque about the pivot with the link horizontal, N·m (arm_torques worst_nm, or m·g·r)'),
    mass_kg: z.number().positive().optional().describe('Link and everything on it, kg (with com_mm)'),
    com_mm: z.number().positive().optional().describe('Its centre of mass from the pivot, mm'),
    payload_kg: z.number().nonnegative().optional(),
    payload_mm: z.number().nonnegative().optional().describe('Payload distance from the pivot, mm'),
    com_offset_deg: z.number().min(-180).max(180).optional().describe('Centre of mass above the link line, degrees (default 0)'),
    range: z.tuple([z.number(), z.number()]).optional().describe('Joint range, degrees from horizontal (+ up), default [-90, 90]'),
    share: z.number().min(0.1).max(1).optional().describe('Share of the gravity torque to carry (default 1; 0.5-0.8 keeps some load on the actuator so it does not flop at the top)'),
    anchor: z.tuple([z.number(), z.number()]).optional().describe('Fixed spring point [x, y] mm from the pivot (omit to search one)'),
    attach_mm: z.number().positive().optional().describe('Spring point on the link, mm from the pivot'),
    attach_angle: z.number().min(-180).max(180).optional().describe('Spring point angle off the link line, degrees (a lug sticking out of the link)'),
    max_radius: z.number().positive().optional().describe('Largest anchor / attach distance from the pivot the search may use, mm (default 200)'),
    springs: z.number().int().min(1).max(4).optional().describe('Parallel gas springs (default: as few as carry it)'),
    steps: z.number().int().min(5).max(181).optional().describe('Samples over the range (default 37)'),
  }),
  examples: [{ mass_kg: 3, com_mm: 200, payload_kg: 1, payload_mm: 450, range: [-30, 120] }, { torque_nm: 12, kind: 'gas_spring', anchor: [-40, 120], attach_mm: 90, range: [0, 90] }],
  run(_ctx, a) {
    return counterbalancePlan(a)
  },
})
