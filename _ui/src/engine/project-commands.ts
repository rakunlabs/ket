// arrange (bodies flat on a print plate, as transform features) and batch
// (several changes as one op). Registered after the other CAD commands.

import { z } from 'zod'

import type { Feature } from './doc'
import { num } from './expr'
import { compact, upsert } from './commands'
import { applyOp, define } from './registry'
import { featureRef, vec3 } from './schema'

define({
  name: 'arrange',
  group: 'cad',
  kind: 'mutate',
  description:
    'Lay bodies out on a print plate: each one is placed flat on z = 0 inside the plate (width × depth, default 256 × 256 mm, Bambu A1/X1/P1), left to right in rows with gap mm between them, as new transform features named <body>_placed (the originals are consumed, like transform). rotate (optional, per body) turns a part first, e.g. [180, 0, 0] to print a cover face down. When a body does not fit, nothing is placed and the error lists what does not fit, so you can rotate it, pick a bigger plate or arrange it on a second plate (origin). Positions are worked out once from the current boxes and stored as numbers, so the result is a normal transform you can change.',
  args: z.object({
    names: z.array(featureRef).min(1).describe('Bodies to place'),
    plate: z.tuple([z.number().positive(), z.number().positive()]).optional().describe('Plate width and depth in mm (default [256, 256])'),
    gap: z.number().min(0).optional().describe('Space between parts in mm (default 5)'),
    margin: z.number().min(0).optional().describe('Keep this far from the plate edge (default 5)'),
    origin: z.tuple([z.number(), z.number()]).optional().describe('Plate corner in model X/Y (default [0, 0]); several plates side by side: [300, 0], ...'),
    rotate: z.record(z.string(), vec3).optional().describe('Per body, a rotation [rx, ry, rz] (degrees) applied before placing'),
    placements: z.record(z.string(), z.object({ rotate: z.array(z.unknown()).optional(), align: z.object({ to: z.array(z.unknown()) }) })).optional(),
  }),
  internal: ['placements'],
  examples: [{ names: ['cover_spares', 'spare_pieces'], gap: 8 }],
  async prepare(ctx, a) {
    if (a.placements) return a
    const build = await ctx.kernel.build()
    const [pw, pd] = a.plate ?? [256, 256]
    const gap = a.gap ?? 5
    const margin = a.margin ?? 5
    const [ox, oy] = a.origin ?? [0, 0]
    const placements: Record<string, { rotate?: unknown[]; align: { to: unknown[] } }> = {}
    const tooBig: string[] = []
    let x = margin
    let y = margin
    let rowDepth = 0
    for (const name of a.names) {
      const st = build.features.find((f) => f.name === name)
      if (!st?.ok || !st.bbox) throw new Error(`"${name}" is not built (${st?.error ?? 'no such feature'}); fix it before arranging`)
      const rot = a.rotate?.[name]
      // Size after the rotation: rotate the box corners (exact for 90° turns, a bound otherwise).
      const params = new Map(Object.entries(build.parameters))
      const r = (rot ?? [0, 0, 0]).map((v, i) => num(v, params, `rotate.${name}[${i}]`)) as [number, number, number]
      const [lo, hi] = st.bbox
      const corners: [number, number, number][] = []
      for (const cx of [lo[0], hi[0]]) for (const cy of [lo[1], hi[1]]) for (const cz of [lo[2], hi[2]]) corners.push(rotXYZ([cx, cy, cz], r))
      const w = Math.max(...corners.map((c) => c[0])) - Math.min(...corners.map((c) => c[0]))
      const d = Math.max(...corners.map((c) => c[1])) - Math.min(...corners.map((c) => c[1]))
      if (w > pw - 2 * margin + 1e-6 || d > pd - 2 * margin + 1e-6) {
        tooBig.push(`${name} (${w.toFixed(1)} × ${d.toFixed(1)} mm)`)
        continue
      }
      if (x + w > pw - margin + 1e-6) {
        x = margin
        y += rowDepth + gap
        rowDepth = 0
      }
      if (y + d > pd - margin + 1e-6) {
        tooBig.push(`${name} (no room left on the plate)`)
        continue
      }
      placements[name] = { ...(rot ? { rotate: rot } : {}), align: { to: [round2(ox + x + w / 2), round2(oy + y + d / 2), 0] } }
      x += w + gap
      rowDepth = Math.max(rowDepth, d)
    }
    if (tooBig.length) throw new Error(`these do not fit a ${pw} × ${pd} mm plate (margin ${margin}): ${tooBig.join(', ')}; rotate them, use a bigger plate, or arrange the rest on another plate with origin`)
    return { ...a, placements }
  },
  apply(doc, a) {
    let next = doc
    const added: string[] = []
    for (const name of a.names) {
      const p = a.placements?.[name]
      if (!p) throw new Error(`no placement for "${name}"; run arrange again`)
      const out = upsert(next, compact({ name: `${name}_placed`, type: 'transform', target: name, rotate: p.rotate, align: { to: p.align.to, anchor: ['center', 'center', 'min'] }, note: 'placed on the plate by arrange' }) as unknown as Feature, true)
      next = out.doc
      added.push(`${name}_placed`)
    }
    return { doc: next, summary: `arranged ${added.join(', ')}` }
  },
})

const round2 = (v: number) => Math.round(v * 100) / 100

/** A point rotated about X, then Y, then Z (degrees), as transform rotates. */
function rotXYZ(p: [number, number, number], r: [number, number, number]): [number, number, number] {
  let [x, y, z] = p
  const [ax, ay, az] = r.map((d) => (d * Math.PI) / 180)
  ;[y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)]
  ;[x, z] = [x * Math.cos(ay) + z * Math.sin(ay), -x * Math.sin(ay) + z * Math.cos(ay)]
  ;[x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)]
  return [x, y, z]
}

// batch is recorded as one op holding its steps; replay applies them in
// order. The session validates and runs it (see Session.execBatch).
define({
  name: 'batch',
  group: 'project',
  kind: 'mutate',
  description:
    'Apply up to 256 changes atomically as one undo step. Each step is prepared against the previous step\'s document, so later steps can use earlier parts, nets and parameters. If any step fails, nothing is committed and the error names the step. Change commands only (no queries or nested batches).',
  args: z.object({
    steps: z
      .array(
        z.object({
          cmd: z.string().describe('A change command, e.g. "box", "boolean", "set_parameters"'),
          args: z.record(z.string(), z.unknown()).describe('Its arguments, as when calling it directly'),
        }),
      )
      .min(1).max(256),
  }),
  examples: [
    {
      steps: [
        { cmd: 'set_parameters', args: { parameters: [{ name: 'w', expr: 40 }] } },
        { cmd: 'box', args: { name: 'body', size: ['w', 20, 10] } },
        { cmd: 'fillet', args: { name: 'body_round', target: 'body', r: 2, edges: { where: '|Z' } } },
      ],
    },
  ],
  apply(doc, a) {
    let next = doc
    const summaries: string[] = []
    a.steps.forEach((s, i) => {
      if (s.cmd === 'batch') throw new Error(`step ${i + 1}: batches cannot be nested`)
      try {
        const out = applyOp(next, { cmd: s.cmd, args: s.args })
        next = out.doc
        summaries.push(out.summary)
      } catch (e) {
        throw new Error(`step ${i + 1} (${s.cmd}) failed, nothing was changed: ${(e as Error).message}`)
      }
    })
    return { doc: next, summary: summaries.join('; ') }
  },
})
