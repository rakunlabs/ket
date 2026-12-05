// fea: a linear-static finite element check of a modelled body (voxel
// bricks), for load-path feedback on brackets and printed parts. Also a
// check kind, "fea", in set_checks.

import { z } from 'zod'

import type { FeaSpec } from './kernel/fea'
import { requireHealthyHistory } from './operations'
import { define } from './registry'
import { expr, feaFields } from './schema'


define({
  name: 'fea',
  group: 'query',
  kind: 'query',
  description:
    'Linear-static finite element analysis of one body (coarse voxel bricks, solved in the browser in seconds): hold faces (fixed: selectors), apply loads (force in N over a face, pressure in MPa, gravity), and get the max von Mises stress and where, max displacement and where, the safety factor against yield (printed plastics at half strength across layers), the top hot spots, the reaction force (should balance the load), mesh size and warnings. Use it for brackets, arms, hooks, mounts and printed parts whose load path is not a straight beam (beam_check is for those). Read hot_spots to see where to add material; compare max_von_mises_away_from_supports_and_loads, since sharp clamp edges and inside corners give mesh-dependent peaks: re-run with a smaller resolution to see if a peak converges. Needs a B-rep target (faces). Keep the same fields as a check of kind fea in set_checks. Several load cases (cases: [{ name, loads, fixed? }]) are solved on one mesh and the governing one (lowest safety factor) sets the top-level results; combinations add cases with factors (1.35·dead + 1.5·live). modal: true adds the first natural frequency (lumped mass) for legs, arms and drone frames. Returns a picture: a von Mises colour map on a section through the hottest spot, colour bar in MPa, the max marked, optionally the deformed outline (view.deformed). Linear elastic only: no contact, buckling, plasticity or fatigue; a person checks critical parts.',
  args: z.object({
    ...feaFields,
    image: z.boolean().optional().describe('Return a stress picture (default true): von Mises colour map on a section plane, colour bar in MPa, max marked'),
    view: z
      .object({
        axis: z.enum(['X', 'Y', 'Z']).optional().describe('Normal of the picture plane (default: the one that shows the bending: across the long direction and the main displacement)'),
        at: expr.optional().describe('Plane position along axis, mm (default: through the max von Mises)'),
        deformed: z.union([z.boolean(), expr]).optional().describe('Draw the deformed shape: true scales the max displacement to about 8% of the part, a number is the scale factor; the unloaded outline is dashed'),
        case: z.string().optional().describe('Case or combination to draw (default: the governing one)'),
      })
      .optional()
      .describe('Picture options'),
  }),
  examples: [
    { target: 'bracket', material: 'petg', fixed: [{ where: '<X' }], loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -50] }], max_displacement: 1 },
    {
      target: 'shelf_bracket',
      material: 'petg',
      fixed: [{ where: '<X' }],
      cases: [
        { name: 'dead', loads: [{ type: 'gravity' }] },
        { name: 'live', loads: [{ type: 'force', face: { where: '>Z' }, force: [0, 0, -40] }] },
      ],
      combinations: [{ name: 'uls', factors: { dead: 1.35, live: 1.5 } }],
      modal: true,
      view: { deformed: true },
    },
    { target: 'shelf_arm', material: 'aluminium_6061', fixed: [{ type: 'cylinder', inBox: [[-5, -50, -50], [5, 50, 50]] }], loads: [{ type: 'pressure', face: { where: '>Z' }, pressure: 0.01 }, { type: 'gravity' }], resolution: 1.5 },
  ],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const { image, ...r } = (await ctx.kernel.fea(a as FeaSpec)) as Record<string, unknown> & { image?: string }
    return { ...r, ...(image ? { images: [{ mime: 'image/png', data: image }] } : {}) }
  },
})
