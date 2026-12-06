// Legged robot commands: solve_ik and leg_workspace (queries on serial
// chains of revolute joint mates), set_gait (joint mates follow table()
// curves over a gait parameter, so Play walks), joint_torques (static
// servo sizing in a pose, over the gait, and standing up from a crouch)
// and repeat_assembly (copies of a group of features, e.g. a leg, with
// their joint parameters, around the body). Math is in robot.ts.

import { z } from 'zod'

import { type Doc, type Feature, bodies, cloneDoc, inputsOf } from './doc'
import { namesIn } from './expr'
import type { MateRow } from './motion'
import { type Ctx, define } from './registry'
import { catalogueMass } from './std-mass'
import {
  type ChainJoint,
  type GaitLegInput,
  type GaitType,
  type P2,
  DUTY,
  RULE_SHARE,
  forward,
  gaitPhases,
  jointTorques,
  loadShare,
  planGait,
  round,
  sampleWorkspace,
  solveIk,
  stabilityMargin,
  tableExpr,
} from './robot'
import { featureRef, ident, vec3 } from './schema'
import { SERVOS, servoData, servoKey, servoTorque } from './servos'
import type { V3 } from './vec3'

const G = 9.81

// ── Reading chains from the built model ──────────────────────────────

const footSchema = z
  .union([
    vec3.describe('A point on the last link, world coordinates as built'),
    z.object({
      body: featureRef.describe('The foot body (or the last link)'),
      connector: z.string().optional().describe('A named std_part connector of it ("tip", "end")'),
      point: z.tuple([z.number(), z.number(), z.number()]).optional().describe('A point in the body\'s own coordinates before its mate moved it (e.g. the tip of a link drawn along +X: [length, 0, 0]); default: the middle of the bottom of its bounding box as built'),
    }),
  ])
  .describe('The foot point: [x, y, z] as built, { body, point } (a point of the link in its own coordinates), { body, connector } (a std_part connector) or { body } (bottom middle of its box: a foot pad)')

type FootArg = z.infer<typeof footSchema>

const legSchema = z.object({
  name: z.string().optional().describe('Leg label (default leg_<n>)'),
  joints: z.array(featureRef).min(1).describe('Bodies with revolute mates, from the body outward: e.g. ["coxa", "femur", "tibia"]'),
  foot: footSchema,
  phase: z.number().min(0).max(1).optional().describe('set_gait: when this leg starts its swing, 0..1 of the cycle (default from the gait type)'),
  neutral: z.tuple([z.number(), z.number()]).optional().describe('set_gait: where the foot stands mid-stance, world [x, y] (default: where it is as built)'),
  copies: z.array(z.string()).optional().describe('The same leg repeated by repeat_assembly: suffixes ("_2", "_3", ...) added to every joint and the foot body; with polar copies list them all, e.g. ["", "_2", "_3"]'),
})

type LegArg = z.infer<typeof legSchema>

interface Leg {
  name: string
  chain: ChainJoint[]
  foot: V3
  phase?: number
  neutral?: P2
  joints: string[]
}

function expandLegs(legs: LegArg[]): LegArg[] {
  const out: LegArg[] = []
  legs.forEach((l, i) => {
    if (!l.copies?.length) return out.push({ ...l, name: l.name ?? `leg_${i + 1}` })
    for (const s of l.copies) {
      const foot = Array.isArray(l.foot) ? l.foot : { ...l.foot, body: l.foot.body + s }
      if (Array.isArray(l.foot) && s) throw new Error(`leg ${l.name ?? i + 1}: copies need foot: { body } (a world point cannot follow the copy "${s}")`)
      out.push({ ...l, copies: undefined, name: `${l.name ?? 'leg'}${s || (l.name ? '' : `_${i + 1}`)}`, joints: l.joints.map((j) => j + s), foot })
    }
  })
  return out
}

async function mateRows(ctx: Ctx): Promise<MateRow[]> {
  const plan = await ctx.kernel.motion()
  return plan.mates ?? []
}

/** What a body is mated / transformed from, or changed in place from (one step toward the base). */
function parentOf(doc: Doc, name: string): string | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f) return undefined
  if ('mate' in f && f.mate) return f.mate.to
  if (f.type === 'transform') return f.target
  if (f.type === 'boolean') return f.target
  if (f.type === 'instance') return f.of
  if (f.type === 'fasteners') return f.holes
  // Holes, fillets, chamfers, shaft features: the same part, changed in place.
  if ('target' in f && typeof f.target === 'string') return f.target
  return undefined
}

/** A joint's body and every body that is the same part changed in place later (holes drilled into a bracket). */
function sameParts(doc: Doc, name: string): Set<string> {
  const out = new Set([name])
  for (const f of doc.features) {
    if (f.type === 'transform' || f.type === 'instance' || ('mate' in f && f.mate)) continue
    const input = f.type === 'boolean' ? f.target : 'target' in f && typeof f.target === 'string' ? f.target : undefined
    if (input && out.has(input)) out.add(f.name)
  }
  return out
}

function chainOf(doc: Doc, rows: MateRow[], joints: string[], what: string): ChainJoint[] {
  const out: ChainJoint[] = []
  for (const j of joints) {
    const r = rows.find((m) => m.body === j)
    if (!r) {
      const f = doc.features.find((x) => x.name === j)
      throw new Error(`${what}: "${j}" has no mate${f ? '' : ' (no such feature)'}; joints are bodies placed by a revolute mate (std_part / transform / instance with mate kind "revolute"); get_mates lists them`)
    }
    if (r.kind !== 'revolute' && r.kind !== 'cylindrical') throw new Error(`${what}: "${j}" is mated ${r.kind}, not revolute; a joint must turn (mate kind "revolute" with angle a parameter and limits)`)
    const f = doc.features.find((x) => x.name === j)
    const tc = f && 'mate' in f ? f.mate?.to_connector : undefined
    if (out.length && tc?.point !== undefined) throw new Error(`${what}: "${j}" is hinged on "${r.to}" by a point connector, which stays where it is in the world when "${r.to}" turns, so the leg does not hold together in other poses; hinge it on a face of "${r.to}" (a pin: to_connector { face: { type: "cylinder", near: [...] } }) or a std_part connector (a servo's "output", a bracket's "end")`)
    out.push({ name: j, origin: r.origin, axis: r.axis, angle0: r.angle, ...(r.limits?.angle ? { limits: r.limits.angle } : {}) })
  }
  // Each joint must ride on the one before it, or turning it would not move the rest.
  for (let i = 1; i < joints.length; i++) {
    let p: string | undefined = joints[i]
    let ok = false
    const prev = sameParts(doc, joints[i - 1])
    for (let k = 0; k < 200 && p; k++) {
      p = parentOf(doc, p)
      if (p !== undefined && prev.has(p)) {
        ok = true
        break
      }
    }
    if (!ok) throw new Error(`${what}: "${joints[i]}" is not mated (directly or through fastened parts) onto "${joints[i - 1]}"; list joints from the body outward, each riding on the one before`)
  }
  return out
}

async function footPoint(ctx: Ctx, foot: FootArg, last: string, what: string): Promise<V3> {
  if (Array.isArray(foot)) return foot.map(Number) as V3
  let p: string | undefined = foot.body
  const lastParts = sameParts(ctx.doc, last)
  let rides = lastParts.has(p)
  for (let k = 0; k < 200 && p && !rides; k++) {
    p = parentOf(ctx.doc, p)
    if (p !== undefined && lastParts.has(p)) rides = true
  }
  if (!rides) throw new Error(`${what}: foot body "${foot.body}" does not ride on the last joint "${last}"; mate (fasten) the foot to it, or give the foot as a point`)
  if (foot.point) {
    const c = (await ctx.kernel.connectors(foot.body, undefined, 1)) as { pose?: { r: number[]; t: V3 } }
    const p = foot.point
    if (!c.pose) return p
    const r = c.pose.r
    return [r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + c.pose.t[0], r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + c.pose.t[1], r[6] * p[0] + r[7] * p[1] + r[8] * p[2] + c.pose.t[2]]
  }
  if (foot.connector) {
    const c = (await ctx.kernel.connectors(foot.body, undefined, 1)) as { std_part?: { connectors: { name: string; origin: V3 }[] } }
    const hit = c.std_part?.connectors.find((x) => x.name === foot.connector)
    if (!hit) throw new Error(`${what}: "${foot.body}" has no named connector "${foot.connector}"${c.std_part ? `; it has ${c.std_part.connectors.map((x) => x.name).join(', ')}` : ' (it is not a std_part); leave connector out to use its lowest point'}`)
    return hit.origin
  }
  const b = await ctx.kernel.build()
  const st = b.features.find((f) => f.name === foot.body)
  if (!st?.bbox) throw new Error(`${what}: foot body "${foot.body}" is not built${st?.error ? `: ${st.error}` : ''}`)
  return [(st.bbox[0][0] + st.bbox[1][0]) / 2, (st.bbox[0][1] + st.bbox[1][1]) / 2, st.bbox[0][2]]
}

async function readLegs(ctx: Ctx, legs: LegArg[]): Promise<Leg[]> {
  const rows = await mateRows(ctx)
  const out: Leg[] = []
  for (const l of expandLegs(legs)) {
    const what = `leg ${l.name}`
    const chain = chainOf(ctx.doc, rows, l.joints, what)
    out.push({ name: l.name!, chain, joints: l.joints, foot: await footPoint(ctx, l.foot, l.joints[l.joints.length - 1], what), ...(l.phase !== undefined ? { phase: l.phase } : {}), ...(l.neutral ? { neutral: l.neutral } : {}) })
  }
  const names = new Set<string>()
  for (const l of out) {
    if (names.has(l.name)) throw new Error(`two legs are named "${l.name}"; give each a name`)
    names.add(l.name)
  }
  return out
}

/** A plain parameter that drives a joint's angle, for "set this parameter" answers. */
function angleParam(doc: Doc, joint: string): string | undefined {
  const f = doc.features.find((x) => x.name === joint)
  const a = f && 'mate' in f ? f.mate?.angle : undefined
  return typeof a === 'string' && /^[A-Za-z_]\w*$/.test(a.trim()) ? a.trim() : undefined
}

// ── Mass ─────────────────────────────────────────────────────────────

/** The std_part a body is through transforms and instances. */
function stdOf(doc: Doc, name: string, depth = 0): Extract<Feature, { type: 'std_part' }> | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  if (f.type === 'std_part') return f
  if (f.type === 'transform') return stdOf(doc, f.target, depth + 1)
  if (f.type === 'instance') return stdOf(doc, f.of, depth + 1)
  return undefined
}

const massArgs = {
  mass: z.number().positive().optional().describe('Total robot mass, g (default: mass_properties of the visible bodies, servos at their datasheet mass)'),
  density: z.number().positive().max(25).optional().describe('g/cm³ for bodies without a material density (default 1.24, PLA)'),
  com: vec3.optional().describe('Center of mass [x, y, z] (default from the bodies)'),
}

async function robotMass(ctx: Ctx, a: { mass?: number; density?: number; com?: (string | number)[] }): Promise<{ mass: number; com: V3; from: string; servos_g: number }> {
  const build = await ctx.kernel.build()
  const names = bodies(ctx.doc).map((f) => f.name).filter((n) => build.bodies.includes(n) && !n.startsWith('part_') && n !== 'board')
  const items = names.map((name) => {
    const f = ctx.doc.features.find((x) => x.name === name)
    const mat = f?.material ? ctx.doc.materials?.find((m) => m.name === f.material) : undefined
    return { name, density: mat?.density ?? a.density ?? 1.24 }
  })
  const list = (await ctx.kernel.massProps(items)) as { name: string; mass?: number; center_of_mass?: V3 }[]
  let m = 0
  let servos = 0
  const c: V3 = [0, 0, 0]
  for (const x of list) {
    if (!x.center_of_mass || x.mass === undefined) continue
    const sp = stdOf(ctx.doc, x.name)
    let w = x.mass
    if (sp?.kind === 'servo') {
      try {
        w = servoData(sp.size).mass
        servos += w
      } catch {
        // Unknown size: keep the solid's mass.
      }
    } else {
      w = catalogueMass(ctx.doc, x.name)?.mass ?? w
    }
    m += w
    for (let i = 0; i < 3; i++) c[i] += w * x.center_of_mass[i]
  }
  const com: V3 = a.com ? (a.com.map(Number) as V3) : m > 0 ? (c.map((v) => v / m) as V3) : [0, 0, 0]
  return { mass: a.mass ?? m, com, from: a.mass ? 'argument' : `${list.length} bodies (density ${a.density ?? 1.24} g/cm³ where no material; servos, batteries and holders at catalogue mass)`, servos_g: round(servos, 1) }
}

// ── solve_ik ─────────────────────────────────────────────────────────

define({
  name: 'solve_ik',
  group: 'query',
  kind: 'query',
  description:
    'Inverse kinematics of a serial chain of revolute joint mates (a leg: coxa, femur, tibia; an arm): the joint angles that put the foot point at target [x, y, z] (world), by damped least squares within each mate\'s limits, with restarts from other knee branches. Answers reachable (residual error ≤ tolerance, default 0.1 mm), error, the reached point, angles per joint (absolute mate angles, degrees), joints at a limit, and set_parameters: the parameter values that pose the model there (for joints whose angle is a plain parameter). Joints are listed from the body outward; the chain is read as built (get_mates), so build first. Use leg_workspace to see where a foot can go.',
  args: z.object({
    joints: legSchema.shape.joints,
    foot: footSchema,
    target: vec3.describe('Where the foot should go, world [x, y, z] mm'),
    tolerance: z.number().positive().optional().describe('Reachable within this distance, mm (default 0.1)'),
    seed: z.array(z.number()).optional().describe('Start angles per joint, degrees (default as built)'),
  }),
  examples: [{ joints: ['coxa', 'femur', 'tibia'], foot: { body: 'foot' }, target: [120, 40, 0] }],
  async run(ctx, a) {
    const chain = chainOf(ctx.doc, await mateRows(ctx), a.joints, 'solve_ik')
    const foot = await footPoint(ctx, a.foot, a.joints[a.joints.length - 1], 'solve_ik')
    const target = a.target.map(Number) as V3
    if (a.seed && a.seed.length !== chain.length) throw new Error(`seed has ${a.seed.length} angles for ${chain.length} joints`)
    const r = solveIk(chain, foot, target, { tolerance: a.tolerance, seed: a.seed })
    const params: Record<string, number> = {}
    const indirect: string[] = []
    chain.forEach((j, i) => {
      const p = angleParam(ctx.doc, j.name)
      if (p) params[p] = round(r.angles[i], 3)
      else indirect.push(j.name)
    })
    return {
      reachable: r.reachable,
      error: round(r.error, 4),
      target,
      reached: r.reached.map((v) => round(v, 3)),
      foot_as_built: foot.map((v) => round(v, 3)),
      joints: chain.map((j, i) => ({ joint: j.name, angle: round(r.angles[i], 3), built: round(j.angle0, 3), ...(j.limits ? { limits: j.limits } : {}) })),
      ...(r.at_limit.length ? { at_limit: r.at_limit } : {}),
      set_parameters: params,
      ...(indirect.length ? { note: `${indirect.join(', ')}: the mate angle is not a plain parameter, so set it by hand` } : {}),
      ...(!r.reachable ? { hint: 'the target is out of reach within the joint limits (closest point in reached); leg_workspace shows where the foot can go' } : {}),
    }
  },
})

// ── leg_workspace ────────────────────────────────────────────────────

define({
  name: 'leg_workspace',
  group: 'query',
  kind: 'query',
  description:
    'Where a leg\'s foot can go: samples every joint over its mate limits (±90° from as built where a joint has none) and reports the box of reachable foot points, the reach (horizontal distance from the first joint\'s axis) and height range, horizontal slices (reach range at each height) and the ground envelope: at the ground height (default the foot as built) the reach band and the turn range around the first joint where the foot can touch, with the neutral point in its middle and the longest straight stride through it along heading. Plan stride and neutral foot positions inside it, then set_gait.',
  args: z.object({
    joints: legSchema.shape.joints,
    foot: footSchema,
    steps: z.number().int().min(3).max(60).optional().describe('Samples per joint (default 19 for 3 joints)'),
    ground: z.number().optional().describe('Ground height z, mm (default: the foot as built)'),
    band: z.number().positive().optional().describe('Foot points within this height of the ground count as touching (default 3 mm)'),
    slices: z.number().int().min(1).max(20).optional().describe('Height slices (default 6)'),
    heading: z.number().optional().describe('Walking direction, degrees from +X (default 0)'),
  }),
  examples: [{ joints: ['coxa', 'femur', 'tibia'], foot: { body: 'foot' } }],
  async run(ctx, a) {
    const chain = chainOf(ctx.doc, await mateRows(ctx), a.joints, 'leg_workspace')
    const foot = await footPoint(ctx, a.foot, a.joints[a.joints.length - 1], 'leg_workspace')
    const steps = a.steps ?? Math.max(5, Math.min(41, Math.round(Math.pow(8000, 1 / chain.length))))
    const { points, ws } = sampleWorkspace(chain, foot, steps)
    const o = chain[0].origin
    const rad = (q: V3) => Math.hypot(q[0] - o[0], q[1] - o[1])
    const ground = a.ground ?? foot[2]
    const band = a.band ?? 3
    const nS = a.slices ?? 6
    const slices = []
    for (let i = 0; i < nS; i++) {
      const z0 = ws.z[0] + ((ws.z[1] - ws.z[0]) * i) / nS
      const z1 = ws.z[0] + ((ws.z[1] - ws.z[0]) * (i + 1)) / nS
      const pts = points.filter((q) => q[2] >= z0 && q[2] <= z1)
      if (pts.length) slices.push({ z: [round(z0, 1), round(z1, 1)], reach: [round(Math.min(...pts.map(rad)), 1), round(Math.max(...pts.map(rad)), 1)], samples: pts.length })
    }
    const touch = points.filter((q) => Math.abs(q[2] - ground) <= band)
    let envelope: Record<string, unknown> = { ground, touching: 0, note: `no sampled foot point within ${band} mm of z = ${ground}; raise steps or band, or change the ground height` }
    if (touch.length) {
      const angs = touch.map((q) => (Math.atan2(q[1] - o[1], q[0] - o[0]) * 180) / Math.PI)
      const rs = touch.map(rad)
      const mid = (Math.min(...rs) + Math.max(...rs)) / 2
      // Turn range: the widest arc covered (angles may wrap).
      const sorted = [...angs].sort((x, y) => x - y)
      let gap = 0
      let at = 0
      for (let i = 0; i < sorted.length; i++) {
        const g = (i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360) - sorted[i]
        if (g > gap) {
          gap = g
          at = i
        }
      }
      const from = sorted[(at + 1) % sorted.length]
      const to = sorted[at]
      const span = (((to - from) % 360) + 360) % 360
      const midA = from + span / 2
      const neutral: P2 = [o[0] + mid * Math.cos((midA * Math.PI) / 180), o[1] + mid * Math.sin((midA * Math.PI) / 180)]
      // Longest stride along heading through neutral, by IK along the line (exact, unlike the sampled band).
      const h: V3 = [Math.cos(((a.heading ?? 0) * Math.PI) / 180), Math.sin(((a.heading ?? 0) * Math.PI) / 180), 0]
      const base: V3 = [neutral[0], neutral[1], ground]
      const reachAt = (s: number, seed?: number[]) => solveIk(chain, foot, [base[0] + h[0] * s, base[1] + h[1] * s, ground], { tolerance: 0.5, ...(seed ? { seed } : {}) })
      const c0 = reachAt(0)
      let half = 0
      if (c0.reachable) {
        const span = Math.max(...rs) * 2
        const one = (dir: number) => {
          let seed = c0.angles
          let last = 0
          for (let s = 2; s <= span; s += 2) {
            const r = reachAt(dir * s, seed)
            if (!r.reachable) break
            seed = r.angles
            last = s
          }
          return last
        }
        half = Math.min(one(1), one(-1))
      }
      envelope = {
        ground,
        touching: touch.length,
        reach: [round(Math.min(...rs), 1), round(Math.max(...rs), 1)],
        turn: [round(from, 1), round(from + span, 1)],
        neutral: neutral.map((v) => round(v, 1)),
        stride_max: round(2 * half, 1),
        note: 'ground reach band about the first joint axis (sampled); neutral = middle of the band and turn range; stride_max = the longest straight foot path along heading centred on neutral, by IK in 2 mm steps; keep the real stride 10-20 % shorter',
      }
    }
    return {
      samples: ws.samples,
      steps,
      joints: chain.map((j) => ({ joint: j.name, range: j.limits ?? [round(j.angle0 - 90, 1), round(j.angle0 + 90, 1)], ...(j.limits ? {} : { note: 'no limits on the mate: ±90° from as built assumed' }) })),
      bbox: ws.bbox.map((p) => p.map((v) => round(v, 1))),
      reach: ws.reach.map((v) => round(v, 1)),
      z: ws.z.map((v) => round(v, 1)),
      slices,
      ground_envelope: envelope,
    }
  },
})

// ── set_gait ─────────────────────────────────────────────────────────

export interface GaitDoc {
  param: string
  period: number
  type: GaitType
  duty: number
  stride: number
  step_height: number
  ground: number
  heading: number
  samples: number
  legs: { name: string; joints: string[]; foot: V3; phase: number; neutral: P2 }[]
  /** Absolute angles per leg, per joint, per sample. */
  tables: number[][][]
  com?: V3
  mass?: number
  report: Record<string, unknown>
}

const gaitArgs = z.object({
  legs: z.array(legSchema).min(1).describe('Each leg: its joints (body outward) and foot; copies expands a leg repeated by repeat_assembly'),
  gait: z.enum(['tripod', 'wave', 'ripple', 'trot', 'crawl', 'custom']).describe('tripod (hexapod, 3 legs up, duty 0.5), ripple (≈ 2/3), wave (one leg at a time, 1 − 1/n), trot (quadruped diagonal pairs, 0.5), crawl (quadruped one leg at a time, 0.75), custom (give phase per leg and duty)'),
  stride: z.number().positive().describe('Foot travel per step along the heading, mm (≤ 40 % of the leg length; leg_workspace stride_max is the limit)'),
  step_height: z.number().positive().describe('Foot lift in swing, mm (15-35 % of the leg length)'),
  ground: z.number().optional().describe('Ground height z, mm (default: the lowest foot as built); body_height sets it from the body instead'),
  body_height: z.number().positive().optional().describe('Height of the first joint of the legs above the ground, mm (ground = their mean height − body_height)'),
  cycle: z.number().positive().optional().describe('Seconds per gait cycle in Play (default 1.2)'),
  duty: z.number().gt(0).lt(1).optional().describe('Stance fraction (default by gait)'),
  heading: z.number().optional().describe('Walking direction, degrees from +X (default 0); the body stays put and the feet move back under it, like a treadmill'),
  samples: z.number().int().min(8).max(96).optional().describe('IK samples per cycle (default 24); joint tables are linear between them'),
  param: ident.optional().describe('Time parameter Play advances, seconds (default "gait_t"; created at 0)'),
  ...massArgs,
  plan: z.any().optional(),
})

define({
  name: 'set_gait',
  group: 'cad',
  kind: 'mutate',
  description:
    'Make a legged robot walk: for each leg (revolute joint mates from the body outward and a foot point), plan the foot path of a gait (tripod, wave, ripple for hexapods; trot, crawl for quadrupeds; or custom phases), solve IK at samples over the cycle and set each joint mate\'s angle to table(<param>, cycle, a0, a1, ...) of the time parameter (gait_t, seconds), with a Play drive that loops it. Stance feet move straight back along the heading on the ground, swing feet lift step_height on a smooth arc (the body itself stays put). The report: duty factor, fewest feet down, the support polygon and static stability margin (center of mass from mass_properties, servos at their datasheet mass) at each sample and its minimum, foot slip (stance feet off their line, IK residual and between samples), unreachable samples and joints at limits. Fix every unreachable sample (shorter stride, other neutral or ground) and keep the margin ≥ 15-25 mm. Then joint_torques gait: true and sweep_motion over gait_t for leg collisions. Run again to change it (it replaces the gait).',
  args: gaitArgs,
  internal: ['plan'],
  examples: [{ legs: [{ name: 'L', joints: ['coxa', 'femur', 'tibia'], foot: { body: 'foot' }, copies: ['', '_2', '_3', '_4', '_5', '_6'] }], gait: 'tripod', stride: 40, step_height: 25 }],
  async prepare(ctx, a) {
    if (a.plan) return a
    const legs = await readLegs(ctx, a.legs)
    const m = await robotMass(ctx, a).catch(() => undefined)
    const feet = legs.map((l) => l.foot)
    let ground = a.ground ?? Math.min(...feet.map((f) => f[2]))
    if (a.body_height !== undefined) {
      if (a.ground !== undefined) throw new Error('give ground or body_height, not both')
      ground = legs.reduce((s, l) => s + l.chain[0].origin[2], 0) / legs.length - a.body_height
    }
    const neutral = legs.map((l) => l.neutral ?? ([l.foot[0], l.foot[1]] as P2))
    const center: P2 = m ? [m.com[0], m.com[1]] : [neutral.reduce((s, p) => s + p[0], 0) / legs.length, neutral.reduce((s, p) => s + p[1], 0) / legs.length]
    const heading = a.heading ?? 0
    if (a.gait === 'custom' && (legs.some((l) => l.phase === undefined) || a.duty === undefined)) throw new Error('a custom gait needs phase on every leg and duty')
    const auto = a.gait === 'custom' ? legs.map(() => 0) : gaitPhases(a.gait, neutral, center, heading)
    const phases = legs.map((l, i) => l.phase ?? auto[i])
    const duty = a.duty ?? (a.gait === 'custom' ? 0.5 : DUTY[a.gait](legs.length))
    const samples = a.samples ?? 24
    const inputs: GaitLegInput[] = legs.map((l, i) => ({ name: l.name, chain: l.chain, foot: l.foot, neutral: neutral[i], phase: phases[i] }))
    const g = { duty, stride: a.stride, step_height: a.step_height, ground, heading, samples, ...(m ? { com: m.com } : {}), tolerance: 0.5 }
    const p = planGait(inputs, g)
    const period = a.cycle ?? 1.2
    const atLimit = p.at_limit.map((x) => `${x.leg} ${x.joint} at ${x.u.length} sample(s)`)
    const problems: string[] = []
    if (p.unreachable.length) problems.push(`${p.unreachable.length} foot sample(s) out of reach (worst ${Math.max(...p.unreachable.map((x) => x.error))} mm, legs ${[...new Set(p.unreachable.map((x) => x.leg))].join(', ')}): shorten stride or step_height, move neutral feet or the ground`)
    if (p.min_margin !== undefined && p.min_margin <= 0) problems.push(`the center of mass leaves the support polygon (margin ${p.min_margin} mm): the robot tips; use a gait with more feet down (ripple, wave, crawl), widen the stance or shift the body`)
    else if (p.min_margin !== undefined && p.min_margin < 15) problems.push(`stability margin ${p.min_margin} mm is thin (aim ≥ 15-25 mm on a 1-2 kg robot)`)
    if (p.min_feet < 3 && a.gait !== 'trot') problems.push(`only ${p.min_feet} feet down at some samples: not statically stable`)
    if (p.foot_slip > 1) problems.push(`stance feet slip up to ${p.foot_slip} mm: raise samples, or the leg is near the edge of its reach`)
    const report = {
      gait: a.gait,
      legs: legs.length,
      duty_factor: round(duty, 4),
      phases: Object.fromEntries(legs.map((l, i) => [l.name, round(phases[i], 4)])),
      min_feet_down: p.min_feet,
      ...(p.min_margin !== undefined ? { min_stability_margin: p.min_margin } : { note: 'no center of mass: margins not computed (give mass and com, or densities)' }),
      ...(m ? { center_of_mass: m.com.map((v) => round(v, 2)), mass_g: round(m.mass, 1) } : {}),
      foot_slip: p.foot_slip,
      speed_mm_s: round(a.stride / (duty * period), 1),
      ground: round(ground, 3),
      samples: p.samples,
      ...(p.unreachable.length ? { unreachable: p.unreachable } : {}),
      ...(atLimit.length ? { at_limit: atLimit } : {}),
      problems,
    }
    const plan: GaitDoc = {
      param: a.param ?? 'gait_t',
      period,
      type: a.gait,
      duty,
      stride: a.stride,
      step_height: a.step_height,
      ground,
      heading,
      samples,
      legs: legs.map((l, i) => ({ name: l.name, joints: l.joints, foot: l.foot.map((v) => round(v, 4)) as V3, phase: phases[i], neutral: neutral[i] })),
      tables: p.tables.map((leg) => leg.map((t) => t.map((v) => round(v, 3)))),
      ...(m ? { com: m.com, mass: m.mass } : {}),
      report,
    }
    return { ...a, plan }
  },
  apply(doc, a) {
    const plan = a.plan as GaitDoc | undefined
    if (!plan) throw new Error('set_gait solves IK on the built model before it applies; run it through a project session (MCP or the UI), not as a bare op')
    const next = cloneDoc(doc)
    const P = plan.param
    if (!next.parameters.some((p) => p.name === P)) next.parameters.push({ name: P, expr: 0, unit: 's', description: 'gait time (set_gait); Play advances it' })
    plan.legs.forEach((l, li) => {
      l.joints.forEach((j, ji) => {
        const f = next.features.find((x) => x.name === j)
        if (!f || !('mate' in f) || !f.mate) throw new Error(`joint "${j}" has no mate any more; run set_gait again`)
        f.mate.angle = tableExpr(P, plan.period, plan.tables[li][ji])
      })
    })
    next.motion = { ...(next.motion ?? {}), drive: { param: P, speed: 1, mode: 'loop', range: [0, plan.period] } }
    next.robot = { ...(next.robot ?? {}), gait: plan }
    const r = plan.report as { duty_factor: number; min_stability_margin?: number; problems: string[] }
    return {
      doc: next,
      summary: `gait ${plan.type} on ${plan.legs.length} legs (duty ${r.duty_factor}${r.min_stability_margin !== undefined ? `, min margin ${r.min_stability_margin} mm` : ''}); ${plan.legs.reduce((s, l) => s + l.joints.length, 0)} joints follow ${P}${r.problems.length ? `; problems: ${r.problems.join('; ')}` : ''}`,
    }
  },
})

define({
  name: 'get_gait',
  group: 'query',
  kind: 'query',
  description: 'The gait set_gait wrote: type, duty factor, phases, stride, step height, ground, cycle, support polygon and stability margin at each sample, foot slip, unreachable samples, joints at limits and problems.',
  args: z.object({ tables: z.boolean().optional().describe('Also the joint angle tables (default false)') }),
  run(ctx, a) {
    const g = ctx.doc.robot?.gait
    if (!g) return { gait: null, hint: 'no gait yet: set_gait' }
    const { tables, ...rest } = g
    return { ...rest, ...(a.tables ? { tables: Object.fromEntries(g.legs.map((l, i) => [l.name, Object.fromEntries(l.joints.map((j, k) => [j, tables[i][k]]))])) } : {}) }
  },
})

// ── joint_torques ────────────────────────────────────────────────────

/** The servo that drives a joint: the servo std_part the joint body is mated onto (through fastened parts), or the joint body itself. */
function servoOf(doc: Doc, joint: string): string | undefined {
  let p: string | undefined = joint
  for (let k = 0; k < 50 && p; k++) {
    const sp = stdOf(doc, p)
    if (sp?.kind === 'servo') return servoKey(sp.size)
    p = parentOf(doc, p)
  }
  return undefined
}

define({
  name: 'joint_torques',
  group: 'query',
  kind: 'query',
  description:
    'Static servo sizing for a legged robot. For each leg joint: the gravity torque (N·m and kg·cm) = r × F with the foot pushing up with its share of the weight (robot mass from mass_properties, servos at datasheet mass, plus payload), in the worst of: the pose as built (weight split over the feet on the ground by statics), the gait (each sample of set_gait, stance feet only, and at least the handbook worst leg: hexapod tripod m·g/2, quadruped trot/crawl m·g/2, wave m·g/5) and standing up from a crouch (all feet down, body crouch mm lower, m·g/n per foot at the longer lever). Needed stall = torque × dynamic (default 1.5) / max_utilisation (default 0.5, i.e. the servo runs at ≤ 50 % of stall): ok, utilisation, the servo found on the joint (the servo std_part it is mated onto, or servo / servos) at volts, and the lightest servo in the library that is enough. Static only: no acceleration, impacts or slopes beyond the factor; verify on the real robot.',
  args: z.object({
    legs: z.array(legSchema).optional().describe('Legs as in set_gait (default: the legs of the gait)'),
    gait: z.boolean().optional().describe('Worst over the set_gait samples (default true when there is a gait)'),
    crouch: z.union([z.number().nonnegative(), z.literal(false)]).optional().describe('Stand-up check: how far the body is lowered, mm (default a third of the height from the first joints to the ground; false: skip)'),
    payload: z.number().nonnegative().optional().describe('Extra load carried, g (default 0)'),
    servo: z.string().optional().describe('Servo for joints without a servo std_part, e.g. "MG996R"'),
    servos: z.record(z.string(), z.string()).optional().describe('Servo per joint body name, overriding what is found'),
    volts: z.number().positive().optional().describe('Supply voltage the stall torque is read at (default each servo\'s best datasheet point)'),
    dynamic: z.number().min(1).max(4).optional().describe('Dynamic factor on the static torque (default 1.5; 2 for fast gaits)'),
    max_utilisation: z.number().gt(0).max(1).optional().describe('Largest fraction of stall a servo may run at (default 0.5; 0.3 for long life)'),
    ...massArgs,
  }),
  examples: [{ payload: 200, volts: 6 }, { legs: [{ joints: ['coxa', 'femur', 'tibia'], foot: { body: 'foot' }, copies: ['', '_2', '_3', '_4'] }], servo: 'MG996R', crouch: 40 }],
  async run(ctx, a) {
    const gait = ctx.doc.robot?.gait
    const legArgs: LegArg[] | undefined = a.legs ?? gait?.legs.map((l) => ({ name: l.name, joints: l.joints, foot: l.foot }))
    if (!legArgs?.length) throw new Error('give legs (joints and foot per leg), or set_gait first')
    const legs = await readLegs(ctx, legArgs)
    const m = await robotMass(ctx, a)
    const payload = a.payload ?? 0
    const W = ((m.mass + payload) / 1000) * G
    const dyn = a.dynamic ?? 1.5
    const util = a.max_utilisation ?? 0.5
    const com: P2 = [m.com[0], m.com[1]]
    // Worst torque per joint and where it came from.
    const worst = legs.map((l) => l.chain.map(() => ({ nm: 0, case: '', force: 0 })))
    const note = (li: number, angles: number[], foot: V3, F: number, what: string) => {
      const t = jointTorques(legs[li].chain, angles, foot, F)
      t.forEach((v, j) => {
        if (Math.abs(v) > worst[li][j].nm) worst[li][j] = { nm: Math.abs(v), case: what, force: F }
      })
    }
    const cases: string[] = []
    // 1. As built: feet within 2 mm of the lowest carry the weight by statics.
    const built = legs.map((l) => l.chain.map((j) => j.angle0))
    const lowest = Math.min(...legs.map((l) => l.foot[2]))
    const down = legs.map((l, i) => i).filter((i) => legs[i].foot[2] <= lowest + 2)
    const share = loadShare(down.map((i) => [legs[i].foot[0], legs[i].foot[1]] as P2), com)
    down.forEach((i, k) => note(i, built[i], legs[i].foot, share[k] * W, 'as built'))
    const sm = stabilityMargin(down.map((i) => [legs[i].foot[0], legs[i].foot[1]] as P2), com)
    cases.push(`as built: ${down.length} feet down, stability margin ${round(sm.margin, 1)} mm`)
    // 2. Over the gait.
    const useGait = a.gait ?? !!gait
    if (useGait) {
      if (!gait) throw new Error('gait: true needs a gait; set_gait first')
      const rule = gait.type === 'custom' ? 0 : RULE_SHARE[gait.type]
      let n = 0
      for (let s = 0; s < gait.samples; s++) {
        const st = gait.report.samples as { stance: string[] }[] | undefined
        const stance = st?.[s]?.stance ?? []
        const idx = legs.map((l, i) => (stance.includes(l.name) ? i : -1)).filter((i) => i >= 0)
        if (!idx.length) continue
        const angles = idx.map((i) => {
          const gi = gait.legs.findIndex((g) => g.name === legs[i].name)
          return gi >= 0 ? gait.tables[gi].map((t) => t[s]) : built[i]
        })
        const pts = idx.map((i, k) => forward(legs[i].chain, angles[k], legs[i].foot))
        const sh = loadShare(pts.map((p) => [p[0], p[1]] as P2), com)
        idx.forEach((i, k) => note(i, angles[k], pts[k], Math.max(sh[k], rule) * W, `gait sample ${s} (${round(s / gait.samples, 3)} of the cycle)`))
        n++
      }
      cases.push(`gait ${gait.type}: ${n} samples, each stance foot at least ${rule ? `m·g·${round(rule, 3)}` : 'its static share'} (handbook worst leg)`)
    }
    // 3. Stand up from a crouch: feet where they stand, body lowered.
    if (a.crouch !== false) {
      const hips = legs.reduce((s, l) => s + l.chain[0].origin[2], 0) / legs.length
      const drop = typeof a.crouch === 'number' ? a.crouch : (hips - lowest) / 3
      const bad: string[] = []
      legs.forEach((l, i) => {
        const target: V3 = [l.foot[0], l.foot[1], lowest + drop]
        const r = solveIk(l.chain, l.foot, target, { tolerance: 0.5 })
        if (!r.reachable) bad.push(l.name)
        note(i, r.angles, r.reached, W / legs.length, `standing up from a ${round(drop, 1)} mm crouch`)
      })
      cases.push(`crouch: body ${round(drop, 1)} mm lower, m·g/${legs.length} per foot${bad.length ? `; legs ${bad.join(', ')} cannot reach the crouch pose (closest used)` : ''}`)
    }
    const KG = 0.0980665
    const rows = legs.flatMap((l, li) =>
      l.chain.map((j, ji) => {
        const w = worst[li][ji]
        const need = (w.nm * dyn) / util
        const sv: string | undefined = (a.servos as Record<string, string> | undefined)?.[j.name] ?? servoOf(ctx.doc, j.name) ?? a.servo
        let servo: Record<string, unknown> | undefined
        let ok: boolean | undefined
        if (sv) {
          const t = servoTorque(sv, a.volts)
          ok = t.stall_nm >= need - 1e-9
          servo = { name: servoKey(sv), stall_nm: t.stall_nm, stall_kgcm: t.stall_kgcm, volts: t.volts, utilisation: round((w.nm * dyn) / t.stall_nm, 3), ...(t.note ? { note: t.note } : {}) }
        }
        const enough = Object.keys(SERVOS)
          .filter((k) => a.volts === undefined || (a.volts >= servoData(k).volts[0] && a.volts <= servoData(k).volts[1]))
          .filter((k) => servoTorque(k, a.volts).stall_nm >= need - 1e-9)
          .sort((x, y) => servoData(x).mass - servoData(y).mass)[0]
        return {
          leg: l.name,
          joint: j.name,
          static_nm: round(w.nm, 4),
          static_kgcm: round(w.nm / KG, 2),
          worst_case: w.case,
          foot_force_n: round(w.force, 2),
          needed_stall_nm: round(need, 3),
          needed_stall_kgcm: round(need / KG, 2),
          ...(servo ? { servo, ok } : {}),
          enough: enough ?? `none in the library at ${a.volts ?? 'their best'} V: lighten the robot, shorten the levers or add gearing`,
        }
      }),
    )
    const failing = rows.filter((r) => r.ok === false)
    const unknown = rows.filter((r) => r.ok === undefined).map((r) => r.joint)
    return {
      mass_g: round(m.mass, 1),
      payload_g: payload,
      weight_n: round(W, 2),
      mass_from: m.from,
      servos_mass_g: m.servos_g,
      center_of_mass: m.com.map((v) => round(v, 2)),
      dynamic: dyn,
      max_utilisation: util,
      cases,
      joints: rows,
      ok: failing.length === 0 && unknown.length === 0,
      ...(failing.length ? { too_weak: failing.map((r) => `${r.joint}: ${r.servo?.name} at ${r.servo?.utilisation} of stall, needs ${r.needed_stall_kgcm} kg·cm (${r.enough})`) } : {}),
      ...(unknown.length ? { no_servo: `${unknown.join(', ')}: no servo std_part found on the joint; give servo or servos` } : {}),
      note: 'static model: vertical foot forces, no inertia (covered by dynamic), level ground; the coxa (yaw) joints carry little gravity torque but take turning and slip loads',
    }
  },
})

// ── repeat_assembly ──────────────────────────────────────────────────

const REF_KEYS = new Set(['target', 'of', 'tools', 'to', 'source', 'with', 'hook', 'drive', 'follow', 'body', 'feature', 'from', 'holes'])
const NOT_EXPR = new Set(['name', 'type', 'kind', 'size', 'where', 'url', 'material', 'font', 'text', 'sketch', 'note', 'description'])

function renameExpr(e: string, map: Map<string, string>): string {
  if (![...map.keys()].some((k) => e.includes(k))) return e
  let names: string[]
  try {
    names = namesIn(e)
  } catch {
    return e
  }
  if (!names.some((n) => map.has(n))) return e
  return e.replace(/\b[A-Za-z_][A-Za-z0-9_.]*\b(?!\s*\()/g, (w) => map.get(w) ?? w)
}

function rewrite(v: unknown, key: string, feats: Map<string, string>, params: Map<string, string>): unknown {
  if (typeof v === 'string') {
    if (REF_KEYS.has(key)) return feats.get(v) ?? v
    if (NOT_EXPR.has(key)) return v
    return renameExpr(v, params)
  }
  if (Array.isArray(v)) return v.map((x) => rewrite(x, key, feats, params))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x, k, feats, params)]))
  return v
}

/** a·cos − b·sin as an expression (numbers stay numbers). */
function lin(a: string | number, ca: number, b: string | number, cb: number, add: number): string | number {
  const r6 = (v: number) => round(v, 9)
  if (typeof a === 'number' && typeof b === 'number') return r6(a * ca + b * cb + add)
  const parts: string[] = []
  const term = (x: string | number, c: number) => {
    if (Math.abs(c) < 1e-12) return
    if (typeof x === 'number') {
      if (Math.abs(x * c) > 1e-12) parts.push(String(r6(x * c)))
    } else parts.push(Math.abs(c - 1) < 1e-12 ? `(${x})` : `(${x}) * ${r6(c)}`)
  }
  term(a, ca)
  term(b, cb)
  if (Math.abs(add) > 1e-12) parts.push(String(r6(add)))
  return parts.length ? parts.join(' + ') : 0
}

type E = string | number

/** p → Rz(θ)·(p − c) + c + t, componentwise as expressions. */
function movePoint(p: E[], th: number, c: V3, t: V3): E[] {
  const cs = Math.cos((th * Math.PI) / 180)
  const sn = Math.sin((th * Math.PI) / 180)
  const shift = (v: E, d: number): E => (typeof v === 'number' ? v - d : d ? `(${v}) - ${d}` : v)
  const x = shift(p[0], c[0])
  const y = shift(p[1], c[1])
  return [lin(x, cs, y, -sn, c[0] + t[0]), lin(x, sn, y, cs, c[1] + t[1]), typeof p[2] === 'number' ? round(p[2] + t[2], 9) : t[2] ? `(${p[2]}) + ${t[2]}` : p[2]]
}

function moveDir(p: E[], th: number): E[] {
  return movePoint(p, th, [0, 0, 0], [0, 0, 0])
}

/** Turns a mate's fixed connector (given in the world as built) with the copy: point + axis, a face by near / inBox; where only if it is ±Z. */
function moveMateTo(g: Feature, th: number, c: V3, t: V3): void {
  const m = (g as { mate?: { to: string; to_connector: Record<string, unknown> } }).mate
  if (!m) return
  const tc = m.to_connector
  // Angle 0 turns with the copy, so the copied joint angles mean the same.
  if (th % 360 !== 0) tc.turn_z = round(((tc.turn_z as number | undefined) ?? 0) + th, 9)
  if (tc.point) {
    tc.point = movePoint(tc.point as E[], th, c, t)
    if (tc.axis) tc.axis = moveDir(tc.axis as E[], th)
  } else if (tc.face && typeof tc.face === 'object') {
    const sel = tc.face as { where?: string; near?: E[]; inBox?: E[][] }
    if (sel.where && /[XY]/i.test(sel.where) && th % 360 !== 0 && !sel.near && !sel.inBox) throw new Error(`repeat_assembly: "${g.name}" is mated to a face picked by where "${sel.where}", which does not turn with the copy; pick that face with near (a point on it) or give point + axis`)
    if (sel.near) sel.near = movePoint(sel.near, th, c, t)
    if (sel.inBox) {
      const b = sel.inBox
      const pts = [0, 1, 2, 3].map((k) => movePoint([b[k & 1][0], b[(k >> 1) & 1][1], b[k & 1][2]], th, c, t).map(Number))
      if (pts.some((p) => p.some((v) => !Number.isFinite(v)))) throw new Error(`repeat_assembly: "${g.name}": an inBox with expressions cannot be turned; use near`)
      sel.inBox = [[0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]), Number(b[0][i]) + t[i])), [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]), Number(b[1][i]) + t[i]))]
    }
  }
}

/** Moves a free-standing root of the group (translate / rotate) by Rz(θ) about c, then t. */
function movePlacement(g: Feature, th: number, c: V3, t: V3): void {
  const h = g as Feature & { translate?: E[]; rotate?: E[] }
  const tr = h.translate ?? [0, 0, 0]
  const rot = h.rotate ?? [0, 0, 0]
  h.translate = movePoint(tr, th, c, t) as never
  h.rotate = [rot[0], rot[1], typeof rot[2] === 'number' ? round(rot[2] + th, 9) : `(${rot[2]}) + ${th}`] as never
}

define({
  name: 'repeat_assembly',
  group: 'cad',
  kind: 'mutate',
  description:
    'Copy a group of features (a whole leg: servos, horns, brackets, foot, with their mates) as more assemblies, each turned about Z and/or moved, so six legs are one call. Each copy gets the suffix on every feature name (references inside the group follow), and the parameters listed in params are copied with the suffix too (each leg gets its own joint angles: coxa_a → coxa_a_2). The group\'s root features (placed against something outside the group: translate/rotate, or a mate to the body by point + axis or a face picked by near) are turned and moved; everything mated to them follows by its mates. polar: count copies evenly around center (the original is the first); copies: explicit [{ suffix, rotate_z, translate }]. Mirror (left/right legs) is not done: model a left and a right leg and repeat each. Check with get_mates and render.',
  args: z.object({
    features: z.array(featureRef).min(1).describe('The features of one assembly in build order (e.g. the leg: coxa_servo, coxa_horn, coxa_bracket, femur_servo, ...)'),
    params: z.array(ident).optional().describe('Parameters to copy per assembly (joint angles), renamed with the suffix in the copies'),
    polar: z.object({ count: z.number().int().min(2).max(64), center: vec3.optional(), start: z.number().optional().describe('Angle step override, degrees (default 360/count)') }).optional(),
    copies: z.array(z.object({ suffix: z.string().regex(/^[A-Za-z0-9_]+$/), rotate_z: z.number().optional(), translate: z.tuple([z.number(), z.number(), z.number()]).optional() })).optional(),
  }),
  examples: [{ features: ['coxa', 'femur', 'tibia', 'foot'], params: ['coxa_a', 'femur_a', 'tibia_a'], polar: { count: 6 } }],
  apply(doc, a) {
    if (!!a.polar === !!a.copies) throw new Error('give polar or copies (one of them)')
    const next = cloneDoc(doc)
    const group = new Set(a.features)
    for (const n of a.features) if (!next.features.some((f) => f.name === n)) throw new Error(`"${n}" does not exist; features are: ${next.features.map((f) => f.name).join(', ')}`)
    for (const p of a.params ?? []) if (!next.parameters.some((x) => x.name === p)) throw new Error(`parameter "${p}" does not exist`)
    const center = (a.polar?.center ?? [0, 0, 0]).map(Number) as V3
    const copies = a.copies ?? Array.from({ length: a.polar!.count - 1 }, (_, i) => ({ suffix: `_${i + 2}`, rotate_z: (a.polar!.start ?? 360 / a.polar!.count) * (i + 1), translate: undefined as [number, number, number] | undefined }))
    const ordered = next.features.filter((f) => group.has(f.name))
    // Features upstream of a mated group feature are placed by that mate (their own coordinates are the connector frame): they stay.
    const upstream = new Set<string>()
    const walk = (n: string) => {
      const f = next.features.find((x) => x.name === n)
      if (!f || upstream.has(n) || !group.has(n)) return
      upstream.add(n)
      for (const i of inputsOf(f)) walk(i)
      if (f.type === 'instance') walk(f.of)
    }
    for (const f of ordered) {
      if (!('mate' in f) || !f.mate) continue
      if (f.type === 'transform') walk(f.target)
      if (f.type === 'instance') walk(f.of)
    }
    const added: string[] = []
    for (const c of copies) {
      const fm = new Map(a.features.map((n) => [n, n + c.suffix]))
      const pm = new Map((a.params ?? []).map((n) => [n, n + c.suffix]))
      for (const [n, m] of pm) {
        if (next.parameters.some((x) => x.name === m)) throw new Error(`parameter "${m}" exists; pick another suffix`)
        const src = next.parameters.find((x) => x.name === n)!
        next.parameters.push({ ...src, name: m, expr: typeof src.expr === 'string' ? renameExpr(src.expr, pm) : src.expr })
      }
      for (const f of ordered) {
        const name = f.name + c.suffix
        if (next.features.some((x) => x.name === name)) throw new Error(`a feature "${name}" exists; pick another suffix`)
        const g = rewrite(f, '', fm, pm) as Feature
        g.name = name
        const th = c.rotate_z ?? 0
        const tr = (c.translate ?? [0, 0, 0]) as V3
        if ('mate' in f && f.mate) {
          // The fixed connector is in world coordinates as built: on a body outside the group (the robot body) or on a copied body that moved.
          const tc = f.mate.to_connector
          if (tc.name !== undefined && !group.has(f.mate.to)) throw new Error(`repeat_assembly: "${f.name}" is mated to the named connector "${tc.name}" of "${f.mate.to}", which is the same for every copy; mate it to point + axis (or a face by near) on that body instead`)
          if (!upstream.has(f.mate.to)) moveMateTo(g, th, center, tr)
        } else {
          // A free-standing root (placed against nothing in the group) turns and moves; the rest follows its inputs.
          const refs = [...inputsOf(f), ...(f.type === 'instance' ? [f.of] : [])]
          if (!refs.some((r) => group.has(r)) && !upstream.has(f.name)) movePlacement(g, th, center, tr)
        }
        next.features.push(g)
        added.push(name)
      }
    }
    return { doc: next, summary: `repeated ${a.features.length} features ${copies.length} time(s) (${copies.map((c) => c.suffix).join(', ')}): added ${added.length} features${a.params?.length ? ` and ${a.params.length * copies.length} parameters` : ''}` }
  },
})
