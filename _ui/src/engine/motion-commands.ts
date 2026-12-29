// Motion commands: set what moves (the driven parameter, joints for bodies
// that are not gears, loose bodies under physics), read the plan back, and
// simulate physics headless so a model can check where things land.

import { z } from 'zod'

import { type Motion, cloneDoc } from './doc'
import { define } from './registry'
import { softPlan } from './soft'
import { expr, featureRef, ident, vec3 } from './schema'


const v3n = z.tuple([z.number(), z.number(), z.number()])

define({
  name: 'set_motion',
  group: 'motion',
  kind: 'mutate',
  description:
    "Say how the model moves when the user presses Play (display only; the document stays as it is). drive: the parameter Play advances and its speed per second (a gear train drives itself from its first gear's rotation parameter, so drive is only needed to change speed or mode). joints: bodies that are not gears turn or slide with the parameter (rotate about axis through origin, rate degrees per unit; slide along axis, rate mm per unit; or position: an expression of the parameter for nonlinear motion; follow copies another body, e.g. a crank handle on the worm; cam: a follower riding a cam feature). Gears, planets (they also orbit), geneva wheels, cams and belt pulleys move by themselves. physics: loose bodies (balls, blocks, a load on a rack) that fall under gravity and collide with everything; driven bodies push them. Give only the parts you change; null clears one. Check with get_motion and simulate.",
  args: z.object({
    drive: z
      .object({
        param: ident.describe('Parameter to advance'),
        speed: z.number().describe('Units per second (degrees/s for a crank)'),
        mode: z.enum(['forever', 'loop', 'bounce']).optional().describe('forever counts up; loop and bounce stay within range'),
        range: z.tuple([z.number(), z.number()]).optional(),
      })
      .nullable()
      .optional(),
    joints: z
      .array(
        z.object({
          body: featureRef,
          kind: z.enum(['rotate', 'slide', 'follow', 'cam']),
          axis: vec3.optional(),
          origin: vec3.optional().describe('A point on the rotation axis'),
          rate: expr.optional().describe('Degrees (rotate) or mm (slide) per unit of the parameter; default 1'),
          lead: expr.optional().describe('Rotate only: screw travel along the axis in mm per revolution. Use pitch for a single-start right-hand screw, negative for left-hand.'),
          position: z.string().optional().describe('Instead of rate: the angle (rotate) or travel (slide) from where it is built, as an expression of the drive parameter, e.g. "10*sin(crank)" for a rocker; evaluated minus its value at the start'),
          follow: featureRef.optional().describe('follow: the body whose motion to copy'),
          cam: featureRef.optional().describe('cam: the cam feature this body follows (it slides along the follower direction by the lift)'),
        }),
      )
      .nullable()
      .optional(),
    physics: z
      .object({
        bodies: z.array(
          z.object({
            name: featureRef,
            density: z.number().positive().optional().describe('g/cm³ (PLA 1.25, steel 7.8, wood 0.6)'),
            friction: z.number().min(0).max(2).optional(),
            restitution: z.number().min(0).max(1).optional().describe('Bounciness 0..1'),
            velocity: v3n.optional().describe('Start velocity mm/s'),
            spin: v3n.optional().describe('Start spin degrees/s about x, y, z'),
            soft: z
              .object({
                material: z.enum(['tpu_95a', 'tpu_85a', 'rubber', 'silicone', 'foam', 'jelly']).optional().describe('Default rubber. tpu_95a 26 MPa, tpu_85a 12, rubber 3, silicone 0.6, foam 0.05, jelly 0.03'),
                E: z.number().positive().optional().describe("Young's modulus, MPa (instead of material)"),
                nu: z.number().gt(-0.9).lt(0.495).optional().describe("Poisson's ratio, -0.9..0.495 (rubber 0.47, TPU 0.45, foam 0.25)"),
                resolution: z.number().positive().optional().describe('Cage cell size, mm (default: about 400 cells in the body); smaller is finer and slower'),
                iterations: z.number().int().min(1).max(30).optional().describe('Solver iterations per 1/300 s step (default 10); more for stiff or fast bodies'),
                damping: z.number().min(0).optional().describe('Wobble damping, s (default 0.01)'),
                pin: featureRef.optional().describe('Fasten it to this still or driven body: its nodes touching that body move with it (a TPU foot on a leg, a pad on a gripper finger)'),
              })
              .optional()
              .describe('Deformable instead of rigid (a TPU foot, a rubber bumper, a silicone gripper pad, foam): it squashes and springs back, simulated with the NeDO neural solver (WebGPU in Play). Soft bodies touch the floor, still and driven bodies and each other, not rigid loose bodies. For a deformation picture, not for strength: use fea for stress'),
          }),
        ),
        gravity: z.number().optional().describe('mm/s² (default 9810, down −Z)'),
        floor: z.boolean().optional().describe('A floor under the lowest point (default true)'),
      })
      .nullable()
      .optional(),
  }),
  examples: [
    { drive: { param: 'crank', speed: 360 } },
    { joints: [{ body: 'handle', kind: 'follow', follow: 'worm' }] },
    { physics: { bodies: [{ name: 'ball', density: 7.8, restitution: 0.4 }] } },
    { physics: { bodies: [{ name: 'foot_pad', soft: { material: 'tpu_95a', pin: 'leg' } }, { name: 'bumper', soft: { material: 'rubber' } }] } },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const m: Motion = { ...(next.motion ?? {}) }
    for (const key of ['drive', 'joints', 'physics'] as const) {
      const v = a[key]
      if (v === null) delete m[key]
      else if (v !== undefined) (m as Record<string, unknown>)[key] = v
    }
    const names = new Set(next.features.map((f) => f.name))
    for (const j of m.joints ?? []) {
      if (j.lead !== undefined && j.kind !== 'rotate') throw new Error(`joint on "${j.body}": lead needs kind rotate; remove lead for a simple slide`)
      if (!names.has(j.body)) throw new Error(`joint: no feature "${j.body}"`)
      if (j.kind === 'follow' && !j.follow) throw new Error(`joint on "${j.body}": follow needs follow: "<body>"`)
      if (j.kind === 'cam') {
        const c = next.features.find((f) => f.name === j.cam)
        if (!c || c.type !== 'cam') throw new Error(`joint on "${j.body}": kind cam needs cam: "<a cam feature>"`)
      } else if (j.kind !== 'follow' && !j.axis) throw new Error(`joint on "${j.body}": ${j.kind} needs an axis`)
    }
    for (const b of m.physics?.bodies ?? []) {
      if (!names.has(b.name)) throw new Error(`physics: no feature "${b.name}"`)
      if (b.soft?.pin && !names.has(b.soft.pin)) throw new Error(`physics body "${b.name}" soft.pin: no feature "${b.soft.pin}"`)
      if (b.soft?.pin === b.name) throw new Error(`physics body "${b.name}" soft.pin: pin it to another body (the one it is fastened to)`)
      // Pure: the material, E and nu are checked now, not when the body would silently stay rigid.
      if (b.soft) softPlan(b.soft, b.density, `physics body "${b.name}" soft`)
    }
    if (m.drive && !next.parameters.some((p) => p.name === m.drive!.param)) throw new Error(`drive: no parameter "${m.drive.param}"; add it with set_parameters`)
    if (Object.keys(m).length) next.motion = m
    else delete next.motion
    const parts = [m.drive && `drive ${m.drive.param} ${m.drive.speed}/s`, m.joints?.length && `${m.joints.length} joint(s)`, m.physics?.bodies.length && `${m.physics.bodies.length} loose body(ies)`].filter(Boolean)
    return { doc: next, summary: `motion: ${parts.join(', ') || 'none'}` }
  },
})

define({
  name: 'get_motion',
  group: 'query',
  kind: 'query',
  description: 'Read what Play will move: the driven parameter and speed, every moving body with its axis, origin and rate (gears and joint mates included; then = the motion of the body it rides on), the loose physics bodies, mates (as get_mates), joint_range (parameter values that keep every joint mate within its limits) and problems (values outside limits included).',
  args: z.object({}),
  async run(ctx) {
    // The closed-loop model is for solve_linkage.
    const { links: _links, ...plan } = await ctx.kernel.motion()
    return plan
  },
})

define({
  name: 'try_it',
  group: 'query',
  kind: 'query',
  description:
    'Push and pull the design as a real object and read what it does (the Try button lets the user do the same with the mouse). The parts that do not move against each other stand on the floor as one object, or are held in place with held: true (screwed to a wall, clamped to a desk). push applies forces in newtons at points of bodies for a time: a toy pushed at its back, a coat (10 N ≈ 1 kg) on a hook, a finger on the rim of a lamp. Joints of the motion (gears, cams, linkages, wheels) turn with whatever part is pushed and keep their ratios, other joint mates swing within their limits, wheels roll by friction, loose bodies (set_motion physics) fall. Returns how far it moved and tilted, whether it tipped over, the driven parameter and every joint, at sample times. Without push: does it stand by itself. Weights come from materials (set_material density; else plastic). An estimate: parts are rigid, joints have no play, a body of several unjoined parts moves as one; strength is fea.',
  args: z.object({
    held: z.boolean().optional().describe('Hold the still parts in place (default false: standing on the floor)'),
    push: z
      .array(
        z.object({
          body: featureRef,
          force: v3n.describe('Newtons [x, y, z]; [0, 0, -10] hangs about 1 kg'),
          at: v3n.optional().describe('Point on the body, mm as built (default its middle)'),
          from: z.number().min(0).optional().describe('Start, s (default 0)'),
          to: z.number().positive().optional().describe('End, s (default the whole run)'),
        }),
      )
      .max(12)
      .optional(),
    seconds: z.number().positive().max(20).optional().describe('Default 3'),
    samples: z.number().int().min(1).max(20).optional().describe('Snapshots (default 4)'),
  }),
  examples: [{ push: [{ body: 'chassis', force: [2, 0, 0], to: 1 }] }, { held: true, push: [{ body: 'hook', force: [0, 0, -20] }] }, {}],
  async run(ctx, a) {
    return ctx.kernel.tryIt({ ...a, seconds: a.seconds ?? 3, samples: a.samples ?? 4 })
  },
})

define({
  name: 'simulate',
  group: 'query',
  kind: 'query',
  description:
    'Run the motion for some seconds without showing it: the driven parameter advances at its speed, driven bodies move, loose bodies fall and collide. Returns where each loose body ends up (center, how far it moved, whether it came to rest, which bodies it touches) at the sample times, and escaped when a loose body ended up inside a still solid (it passed through a wall). Soft bodies (physics soft) also report size (box of the deformed body), squash_pct per axis (shorter than at rest is positive) and contact_N; soft lists their cages and solver (webgpu, or the slow CPU solver, which takes small cages only). Use it to check that a ball rolls off a ramp, a load rides a rack, a part settles where it should, or a soft pad squashes as expected; touching tells what pushed it.',
  args: z.object({
    seconds: z.number().positive().max(30).optional().describe('Default 3'),
    samples: z.number().int().min(1).max(20).optional().describe('How many snapshots (default 4)'),
    trials: z
      .object({
        count: z.number().int().min(2).max(50).default(12),
        goals: z
          .array(
            z.object({
              body: featureRef.describe('A loose body'),
              touches: z.string().optional().describe('It must touch this body (or "floor")'),
              in_box: z.tuple([v3n, v3n]).optional().describe('Its center must be in the box [min, max], mm'),
              at_end: z.boolean().optional().describe('Only the end of the run counts (it stays there)'),
            }),
          )
          .min(1)
          .max(20),
        position: z.number().min(0).max(20).default(0.3).describe('Start position varies by up to this, mm'),
        speed: z.number().min(0).max(1000).default(5).describe('Start speed varies by up to this, mm/s'),
        friction: z.number().min(0).max(0.9).default(0.1).describe('Friction varies by up to this share'),
        seed: z.number().int().default(1).describe('The same seed gives the same runs, to compare two versions of a design'),
      })
      .optional()
      .describe('Run it many times with slightly different starts and count how often every goal is reached (samples is not used). For chains and mechanisms with loose parts: one good run proves little. One goal per hand-over shows where the chain breaks'),
  }),
  async run(ctx, a) {
    return ctx.kernel.simulate(a.seconds ?? 3, a.samples ?? 4, a.trials)
  },
})
