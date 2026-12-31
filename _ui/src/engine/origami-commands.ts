// Origami commands: a sheet of paper folded step by step (the origami
// command makes the sheet, its rigid pieces, the progress parameter that
// folds it and, when asked, the tour), and get_origami to read it back.

import { z } from 'zod'

import { compact } from './commands'
import { type Doc, type Feature, type OrigamiFold, type TourStep, cloneDoc, dependsOn, effectiveParameters } from './doc'
import { num, resolveParameters } from './expr'
import { type OrigamiFeature, type OrigamiState, paperOutline, solveOrigami } from './origami'
import { TOUR_HOLD, readTime } from './presentation'
import { define } from './registry'
import { expr, featureName, featureRef, ident, vec2 } from './schema'
import { round } from './vec3'

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color must be #rrggbb')

const fold = z.object({
  caption: z.string().max(120).optional().describe('What the folder does, e.g. "Fold both corners to the middle"; the tour shows it'),
  line: z.tuple([vec2, vec2]).optional().describe('Fold along the line through these two points (it goes on past them); needs flap'),
  flap: vec2.optional().describe('With line: a point on the paper that moves; the side of the line it is on folds over'),
  bring: z.tuple([vec2, vec2]).optional().describe('Instead of line: fold the first point (a corner) onto the second'),
  unfold: z.number().int().min(1).optional().describe('Open the fold made in this step (1-based) again, to angle (default 0, flat): a pre-crease, or wings opened to 90'),
  turn: z.object({ axis: z.enum(['X', 'Y', 'Z']), angle: expr.optional().describe('Degrees, default 180') }).optional().describe('Turn the whole paper: over (X or Y, 180), around (Z), or upright (90)'),
  angle: expr.optional().describe('How far it folds, degrees: 180 flat (default), 90 stands up'),
  direction: z.enum(['valley', 'mountain']).optional().describe('valley: the flap comes up and over (default); mountain: down and behind'),
  layers: z.enum(['all', 'top', 'bottom']).optional().describe('Which layers under flap move: all (default), or only the top or bottom one, with the paper that hangs on it (one wing of a plane)'),
  with_previous: z.boolean().optional().describe('At the same time as the step before (left and right together)'),
})

/** The solved sheet with the document's parameters. */
function solve(doc: Doc, f: OrigamiFeature): { state: OrigamiState; params: Map<string, number> } {
  const params = resolveParameters(effectiveParameters(doc))
  return { state: solveOrigami(f, params), params }
}

/** One tour step per folding step (steps at the same time share one), then a look around. */
function foldTour(state: OrigamiState, inverse: (at: number) => number): TourStep[] {
  const out: TourStep[] = []
  for (let t = 0; t < state.total; t++) {
    const caption = state.steps.filter((s) => s.from === t).map((s) => s.caption).find(Boolean)
    out.push(compact({ caption, view: 'iso', drive: [inverse(t), inverse(t + 1)], callouts: [], hold: Math.max(2, readTime(caption)) }) as TourStep)
  }
  out.push({ caption: 'Finished', view: 'iso', drive: [inverse(state.total), inverse(state.total)], hold: TOUR_HOLD + 2, orbit: 180 })
  return out
}

define({
  name: 'origami',
  group: 'cad',
  kind: 'mutate',
  description:
    'Fold a sheet of paper (origami, a paper plane, a letter fold, a carton blank): a flat convex sheet on XY, front up, centered on the origin, and folds in order. Each step is one of line + flap, bring (a corner onto a point), unfold or turn. Points are world mm where the paper lies at that step, seen from above: get_origami lists the corners after every step, so add folds in small groups and read them. Layers are stacked by their thickness, and a fold that would tear the paper or is blocked by a layer is refused with what to do. The paper becomes rigid pieces <name>_1, <name>_2, ...; the parameter at (default "<name>_fold", made when missing) is the progress: 0 flat, 1 after the first step, and so on. Play, review_sheet of: "motion", record_video and export_viewer fold it; tour: true writes a tour with one step per fold. Only straight folds of whole layers: no squash, petal, reverse or sink folds (a crane needs them) and no curved paper.',
  args: z.object({
    name: featureName.describe('Name of the sheet; its pieces are <name>_1, <name>_2, ...'),
    note: z.string().optional(),
    paper: z.union([z.object({ w: expr.describe('Along X'), h: expr.describe('Along Y') }), z.object({ points: z.array(vec2).min(3).max(24) })]).describe('The flat sheet: a rectangle (A4: 210 × 297, origami paper 150 × 150) or a convex outline'),
    thickness: expr.optional().describe('mm, default 0.2 (real paper is 0.1; thicker looks better on big sheets)'),
    color: hex.optional().describe('Front of the paper'),
    back: hex.optional().describe('Back of the paper; a different color shows the folds'),
    folds: z.array(fold).min(1).max(60),
    at: expr.optional().describe('Progress: a parameter (made when missing, set to the finished model) or an expression. Default "<name>_fold"'),
    tour: z.boolean().optional().describe('Also write the tour: one step per fold with its caption, then a look around. Replaces the tour there is'),
    replace: z.boolean().optional().describe('Replace the sheet with this name and its pieces (default false: fail if the name exists)'),
  }),
  examples: [
    {
      name: 'letter',
      paper: { w: 210, h: 297 },
      back: '#d8d2c4',
      folds: [
        { caption: 'Fold the bottom third up', line: [[-105, -49.5], [105, -49.5]], flap: [0, -100] },
        { caption: 'Fold the top third over it', line: [[-105, 49.5], [105, 49.5]], flap: [0, 100] },
      ],
      tour: true,
    },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const old = next.features.find((f) => f.name === a.name)
    if (old && !a.replace) throw new Error(`a feature named "${a.name}" exists (${old.type}); pick another name, or pass replace: true to fold it anew`)
    if (old && old.type !== 'origami') throw new Error(`"${a.name}" is a ${old.type}, not an origami; pick another name`)
    const at = a.at ?? `${a.name}_fold`
    const param = typeof at === 'string' && ident.safeParse(at.trim()).success ? at.trim() : undefined
    const made = !!param && !next.parameters.some((p) => p.name === param)
    if (made) next.parameters.push({ name: param, expr: 0, description: `folding progress of ${a.name}: 0 flat, then one per step` })
    const f = compact({ name: a.name, note: a.note, hidden: true, color: a.color ?? '#e8503a', type: 'origami', paper: a.paper, thickness: a.thickness, back: a.back ?? '#f4f1ea', folds: a.folds.map((s) => compact(s) as OrigamiFold), at }) as OrigamiFeature
    const { state, params } = solve(next, f)
    if (made) next.parameters.find((p) => p.name === param)!.expr = state.total

    const pieces = state.facets.map((_, i): Feature => {
      const name = `${a.name}_${i + 1}`
      const have = next.features.find((x) => x.name === name)
      if (have && !(have.type === 'origami_facet' && have.of === a.name)) throw new Error(`a feature named "${name}" exists, which the folded paper needs for a piece; rename it or the origami`)
      return have ?? { name, type: 'origami_facet', of: a.name, facet: i + 1 }
    })
    const keep = new Set(pieces.map((p) => p.name))
    const gone = next.features.filter((x) => x.type === 'origami_facet' && x.of === a.name && !keep.has(x.name)).map((x) => x.name)
    for (const x of next.features) {
      const used = gone.includes(x.name) ? [] : dependsOn(x, next).filter((n) => gone.includes(n))
      if (used.length) throw new Error(`the new folds make only ${pieces.length} pieces, but ${x.name} uses ${used.join(', ')}; delete or change it first`)
    }
    const drop = new Set([a.name, ...keep, ...gone])
    const i = old ? next.features.indexOf(old) : next.features.length
    next.features = [...next.features.slice(0, i).filter((x) => !drop.has(x.name)), f, ...pieces, ...next.features.slice(i).filter((x) => !drop.has(x.name))]

    // Play folds and unfolds it at a pace the eye can follow.
    const drive = next.motion?.drive
    if (param && (!drive || drive.param === param)) next.motion = { ...next.motion, drive: { mode: 'bounce', speed: 0.6, ...drive, param, range: [0, state.total] } }
    if (a.tour) {
      const driven = next.motion?.drive?.param
      const progress = (v: number) => num(at, new Map([...params, [driven ?? '', v]]), 'at')
      const rate = driven ? progress(1) - progress(0) : 0
      if (Math.abs(rate) < 1e-9) throw new Error(`tour: the tour folds the paper with the driven parameter (${driven ?? 'none'}), which at = ${at} does not follow; make at that parameter, or leave at out`)
      next.presentation = { ...next.presentation, tour: foldTour(state, (v) => round((v - progress(0)) / rate, 6)) }
    }
    return {
      doc: next,
      summary: `folded ${a.name}: ${a.folds.length} steps, ${pieces.length} pieces ${a.name}_1..${a.name}_${pieces.length}, finished size ${state.steps[state.steps.length - 1].size.join(' × ')} mm${param ? `; ${param} 0..${state.total} folds it` : ''}${a.tour ? `; tour of ${state.total + 1} steps` : ''}`,
    }
  },
})

/** The crease pattern on the flat sheet at 1:1: valley dashed blue, mountain dash-dot red. */
function patternSvg(outline: [number, number][], creases: OrigamiState['creases']): string {
  const xs = outline.map((p) => p[0])
  const ys = outline.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs) - 5, Math.max(...xs) + 5, Math.min(...ys) - 5, Math.max(...ys) + 5]
  const pt = (p: [number, number]) => [round(p[0] - x0), round(y1 - p[1])]
  const lines = creases.map((c) => {
    const [a, b] = [pt(c.a), pt(c.b)]
    const style = c.kind === 'valley' ? 'stroke="#1f6fd0" stroke-dasharray="4 2"' : 'stroke="#d0342c" stroke-dasharray="6 2 1 2"'
    return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" ${style}/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${round(x1 - x0)}mm" height="${round(y1 - y0)}mm" viewBox="0 0 ${round(x1 - x0)} ${round(y1 - y0)}" fill="none" stroke-width="0.3"><polygon points="${outline.map((p) => pt(p).join(',')).join(' ')}" stroke="#222"/>${lines.join('')}</svg>`
}

define({
  name: 'get_origami',
  group: 'query',
  kind: 'query',
  description:
    'Read a folded sheet back: per step what it did, the progress it runs over, how many pieces moved, the size of the paper and its corners seen from above when the step is done (where the next fold can go), and the crease pattern on the flat sheet (valley or mountain, seen from the front). Use it after every few folds. pattern: true also downloads the crease pattern as an SVG at 1:1 to print and fold. Look at the folding with review_sheet of: "motion", or the tour.',
  args: z.object({ name: featureRef.describe('The origami'), pattern: z.boolean().optional().describe('Download the crease pattern (SVG, 1:1)') }),
  examples: [{ name: 'letter' }],
  async run(ctx, a) {
    const f = ctx.doc.features.find((x) => x.name === a.name)
    if (!f || f.type !== 'origami') throw new Error(`"${a.name}" is not an origami; origamis are: ${ctx.doc.features.filter((x) => x.type === 'origami').map((x) => x.name).join(', ') || '(none; make one with origami)'}`)
    const { state, params } = solve(ctx.doc, f)
    let file: string | undefined
    if (a.pattern) {
      if (!ctx.download) throw new Error('pattern: true needs the browser; the creases are in the answer without it')
      file = `${a.name}-creases.svg`
      await ctx.download(file, new Blob([patternSvg(paperOutline(f, params), state.creases)], { type: 'image/svg+xml' }))
    }
    return { name: a.name, at: round(state.at), finished_at: state.total, thickness: state.thickness, pieces: state.facets.length, steps: state.steps, creases: state.creases, ...(file ? { file } : {}) }
  },
})
