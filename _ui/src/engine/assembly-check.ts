// check_assembly: what holds each part (kernel/assembly-check.ts does the geometry).
import { z } from 'zod'

import { define } from './registry'

define({
  name: 'check_assembly',
  group: 'query',
  kind: 'query',
  description:
    'Check that every visible part is held by something you can name, before calling a design done. Reports, with stable ids, objects, a location and a fix: floating (a body or a group of touching bodies that does not reach the ground body, the largest by default; a PCB with its parts floats as one group), open_hole (a hole axis that runs into another part where that part has no hole: add hole from + fasteners), unfastened_hole (a hole stack with nothing through it), no_thread (a screw through clearance holes only, no tapped/insert hole or nut), hole_unused (info: a hole facing nothing), unfastened_contact (two parts touching with no screw, mate or shared fastener; warning), board_no_mounting_holes and board_holes_unused (no standoff, boss or screw at a mounting hole). Contacts are box-prefiltered and measured exactly (tol); hole axes are probed 2·d + 5 mm past each end. ok is false when there are errors. Keep it as a requirement with set_checks kind "assembly".',
  args: z.object({
    ignore: z.array(z.string()).optional().describe('Bodies held by something not modelled (cable, glue, the user\'s hand): left out of every rule'),
    ground: z.array(z.string()).optional().describe('Bodies that hold the rest (a base plate, the chassis); default the largest body by volume'),
    tol: z.number().positive().default(0.05).describe('Contact tolerance, mm'),
    contacts: z.boolean().default(true).describe('Report parts that rest on each other with nothing holding them'),
    severity: z.enum(['error', 'warning', 'info']).optional().describe('Only problems of this severity'),
  }),
  async run(ctx, a) {
    const r = await ctx.kernel.assembly({ ignore: a.ignore, ground: a.ground, tol: a.tol, contacts: a.contacts })
    const problems = a.severity ? r.problems.filter((p) => p.severity === a.severity) : r.problems
    return { ...r, problems, hint: r.problems.length ? 'Fix errors first (floating, open_hole), then re-run. focus_problem works on the same ids through get_problems.' : 'Every part is held. Keep it: set_checks kind "assembly".' }
  },
})
