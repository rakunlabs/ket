// Sheet metal and strength commands: the sheet_metal feature, its flat
// pattern (export_flat, DXF with CUT and BEND layers), and beam_check, a
// beam-theory strength query (also a check kind, "beam", in set_checks).

import { z } from 'zod'

import { featureCommand } from './commands'
import { writeDXF } from './drawing'
import { requireHealthyHistory } from './operations'
import { define } from './registry'
import { beamFields, expr, featureRef, placement, vec2 } from './schema'
import type { BeamSpec } from './strength'

const side = z.union([z.enum(['+X', '-X', '+Y', '-Y']), z.number().int().min(0)])
const bend = {
  length: expr.describe('Outside length of the leg, mm: from the outside of the part before it (virtual sharp) to the tip; for 90° the outside height'),
  angle: expr.optional().describe('Bend angle, degrees (default 90; 0 < angle < 180)'),
  direction: z.enum(['up', 'down']).optional().describe('up: toward +Z of the base, the side the base thickness grows to (default); down: below it'),
  bend_radius: expr.optional().describe('Inside radius of this bend (default the part\'s bend_radius)'),
  hem: z
    .union([z.enum(['closed', 'open', 'teardrop']), z.object({ kind: z.enum(['closed', 'open', 'teardrop']), gap: expr.optional(), radius: expr.optional() })])
    .optional()
    .describe('Fold this leg back (a hem: safe edge, stiffer lip) instead of angle. closed: 180°, modelled with inside radius 0.5·T (radius to change), flattened shut by the shop; open: 180° with gap between the legs (default T); teardrop: a round end (radius, default T) bent past 180° so the leg comes back to the sheet, gap = tip clearance (default T/10); the angle (about 200-250°) follows from length, so leave angle out; it must be the last bend. length runs to the outside of the fold (a closed/open leg is length − (R + T) long)'),
}

featureCommand(
  'sheet_metal',
  'sheet_metal',
  'A sheet metal part (brackets, chassis, enclosures cut by laser and bent on a press brake): a base plate from a rect (sharp corners) or polygon outline on XY, from z = 0 up by thickness, with flanges bent along its straight edges. Sizes are outside dimensions: the base outline is the outside of the part from above and a flange length runs to its outside (a 50 mm base with two 20 mm up flanges is a 50 × 20 U outside). Pick edges by side ("+X": the edge facing +X) or index (edge i from point i to i+1); then adds further bends at the end of a flange (Z, U, return lips). Bends get the inside bend_radius (default T) and corner gaps (corner_gap) with relief slots where a flange ends inside an edge. k_factor (default 0.44: air bending steel and aluminium; 0.33 tight bends, 0.5 large radii) sets the flat length. Cut holes and windows afterwards with hole or boolean; export_flat unfolds the result into the DXF the shop cuts, with a bend table. Warns about short flanges (< 2.5·T + R) and radii under T.',
  {
    profile: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('rect'), w: expr, h: expr, center: vec2.optional() }),
        z.object({ kind: z.literal('polygon'), points: z.array(vec2).min(3).describe('Outside outline of the base, in order') }),
      ])
      .describe('Base outline on XY (outside mould line)'),
    thickness: expr.describe('Sheet thickness T, mm (0.5..3 typical: 1, 1.5, 2 for steel and aluminium)'),
    bend_radius: expr.optional().describe('Inside bend radius, mm (default T; 6061-T6 wants 2-3·T)'),
    k_factor: expr.optional().describe('Neutral axis position / T, 0..0.5 (default 0.44)'),
    corner_gap: expr.optional().describe('Gap where two flanges meet at a corner, mm (default T/2)'),
    corner: z.enum(['open', 'closed']).optional().describe('Where two flanges meet: open (default: each stops corner_gap short of the corner, a notch at the corner) or closed (a box: both legs run on to a 45° mitre with corner_gap between them, for welding or a tight tray; 90° first bends)'),
    corner_relief: z
      .union([z.enum(['square', 'round']), z.object({ kind: z.enum(['square', 'round']), radius: expr.optional() })])
      .optional()
      .describe('Relief where two bends meet at a corner: square (default, the notch the corner gaps leave) or round (a drilled/lasered hole at the inside corner, radius default T, stops tearing)'),
    flanges: z
      .array(
        z.object({
          edge: side.describe('"+X", "-X", "+Y", "-Y" (the base edge whose outward normal faces that way), or an edge index'),
          ...bend,
          inset: expr.optional().describe('Shorten the flange at both ends along the edge, mm (a tab narrower than the edge)'),
          relief: z.union([z.literal(false), z.object({ width: expr.optional(), depth: expr.optional() })]).optional().describe('Relief slots into the base where the flange ends inside its edge (default T wide, R + T deep); false for none'),
          then: z.array(z.object(bend)).max(6).optional().describe('Further bends at the end of this leg, in order (a Z: down then up; a return lip)'),
        }),
      )
      .max(32)
      .optional(),
    ...placement,
  },
  [
    { name: 'bracket', profile: { kind: 'rect', w: 50, h: 30 }, thickness: 2, flanges: [{ edge: '+X', length: 20 }, { edge: '-X', length: 20 }] },
    { name: 'tray', profile: { kind: 'rect', w: 120, h: 80 }, thickness: 1.5, bend_radius: 1.5, flanges: [{ edge: '+X', length: 25 }, { edge: '-X', length: 25 }, { edge: '+Y', length: 25, then: [{ length: 8, angle: 90 }] }, { edge: '-Y', length: 25 }] },
  ],
)

define({
  name: 'export_flat',
  group: 'query',
  kind: 'query',
  description:
    'Unfold a sheet metal body into its flat pattern for laser cutting and a press brake: the outline with its holes (cut-outs in the base and flanges made by boolean or hole come along), bend lines on a BEND layer with their direction, angle and radius, and the bend table (bend allowance BA = angle × (R + K·T), setbacks, where each bend zone lies). Returns the size, area and loop count to check, warnings for holes too near a bend (< 2·T + R) and short flanges, and downloads a DXF (CUT and BEND layers, mm) in the browser. body: the sheet_metal feature or a body made from it by boolean, hole, fillet, chamfer, transform, mirror or pattern (with several copies, pick one with instance). Cuts across bend zones are unrolled at the neutral radius.',
  args: z.object({
    body: featureRef.describe('The sheet_metal feature, or a body made from it by cuts, holes, fillets, transform, mirror or pattern'),
    instance: z.number().int().min(0).optional().describe('Which copy to unfold when body holds several (a pattern or a kept mirror): 0 is the original, then in pattern order; mirror 1 is the image'),
    filename: z.string().optional(),
    bend_labels: z.boolean().optional().describe('Write each bend\'s direction, angle and radius next to its line in the DXF (default true)'),
  }),
  examples: [{ body: 'bracket_holes' }],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const build = await ctx.kernel.build()
    const st = build.features.find((f) => f.name === a.body)
    if (st && !st.ok) throw new Error(`"${a.body}" did not build: ${st.error}; fix it first`)
    const r = await ctx.kernel.flat(a.body, a.instance)
    const { loops, bends, ...out } = r
    const closed = loops.map((l) => [...l, l[0]])
    const result: Record<string, unknown> = {
      ...out,
      bend_lines: bends.map((b) => ({ label: b.label, from: b.line[0].map(round2), to: b.line[1].map(round2) })),
      ...(loops.reduce((s, l) => s + l.length, 0) <= 600 ? { loops: loops.map((l) => l.map((p) => p.map(round2))) } : { loops_note: 'many points: the loops are in the DXF' }),
    }
    if (ctx.download) {
      const file = a.filename ?? `${a.body}${a.instance !== undefined ? `-${a.instance}` : ''}-flat.dxf`
      const texts =
        a.bend_labels === false
          ? []
          : bends.map((b) => {
              const [p, q] = b.line
              const ang = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI
              const up = ang > 90 || ang <= -90 ? ang + 180 : ang
              return { at: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as [number, number], size: 2.5, text: b.label, anchor: 'middle' as const, angle: up, layer: 'BEND' }
            })
      const blob = new Blob([writeDXF({ CUT: closed, BEND: bends.map((b) => b.line) }, texts)], { type: 'application/dxf' })
      await ctx.download(file, blob)
      result.file = file
      result.bytes = blob.size
    }
    return result
  },
})

const round2 = (v: number) => Math.round(v * 100) / 100

define({
  name: 'beam_check',
  group: 'query',
  kind: 'query',
  description:
    'Quick strength check of a straight member by beam theory (Euler–Bernoulli, not FEA): a cantilever, simply supported or fixed-fixed span with a point or distributed load. The section is a standard shape (rect, round, tube, rect_tube, 2020/2040/4040 extrusion, custom I) or read from a modelled body: target + axis cuts it across the axis (mid-length or at) and computes area and second moment of area from the cut, holes included. Material by name (pla, petg, abs, nylon_pa12, aluminium_6061, steel_s235, stainless_304, carbon_tube, pine) or E/yield. Returns max bending stress, deflection, safety factor against yield (printed plastics: half strength across layers unless layers: "along"), Euler buckling for an axial load, and pass/fail against min_safety (default 2) and max_deflection. To keep checking as parameters change, add the same fields as a check of kind beam in set_checks. Stress concentrations at holes and corners, joints and fatigue are not covered: a person should check critical parts.',
  args: z.object(beamFields),
  examples: [
    { support: 'cantilever', length: 80, load: 20, section: { shape: 'rect', w: 20, h: 4 }, material: 'petg', max_deflection: 1 },
    { support: 'simply_supported', length: 600, load: 200, load_type: 'distributed', section: { shape: 'extrusion', size: '2040' }, material: 'aluminium_6061', self_weight: true },
    { support: 'cantilever', load: 15, target: 'arm', axis: 'X', load_dir: 'Z', material: 'pla' },
  ],
  async run(ctx, a) {
    if (a.target) requireHealthyHistory(ctx)
    return ctx.kernel.beam(a as BeamSpec)
  },
})
