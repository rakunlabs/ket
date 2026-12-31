// Marks: places the user pointed at or circled in the 3D view, with what they
// want there. Kept by the tab (never in the document); agents
// read them with get_marks.
import { z } from 'zod'

import { define } from './registry'

type V3 = [number, number, number]

export interface MarkHit {
  name: string
  face?: number
  edge?: number
  /** Surface point as built (mm), also when the view was exploded or playing. */
  point: V3
  normal?: V3
  /** Share of the marked area, 0..1 (areas only). */
  share?: number
  /** measure_element of the face or edge: sizes and made_by. */
  facts?: Record<string, unknown>
}

export interface Mark {
  id: number
  kind: 'point' | 'area' | 'drawing'
  text: string
  hits: MarkHit[]
  /** drawing: what the pen drew, model mm. */
  strokes?: { points: V3[]; closed: boolean; on: string }[]
  /** Where the camera looks (unit vector). */
  direction: V3
  revision: number
  at: string
  /** The view with the mark drawn on it, as a data URL. */
  image?: string
}

const at = (p: V3) => `[${p.map((v) => Math.round(v * 100) / 100).join(', ')}]`

/** One place in words: what it is, the feature that made it and where. */
function hitText(h: MarkHit): string {
  const what = h.edge !== undefined ? ` edge ${h.edge}` : h.face !== undefined ? ` face ${h.face}` : ''
  const facts = h.facts ? Object.entries(h.facts).filter(([k, v]) => !['name', 'face', 'edge', 'index', 'kind', 'center', 'normal', 'note'].includes(k) && (typeof v === 'number' || typeof v === 'string')).slice(0, 6).map(([k, v]) => `${k} ${v}`) : []
  return [`${h.name}${what} at ${at(h.point)}`, h.normal ? `normal ${at(h.normal)}` : '', ...facts, h.share !== undefined ? `${Math.max(1, Math.round(h.share * 100))}% of the marked area` : ''].filter(Boolean).join(', ')
}

/** What a model needs to act on a mark without guessing the place from the picture. */
export function markText(m: Mark): string {
  const head = m.kind === 'drawing' ? 'The user drew by hand' : m.kind === 'area' ? 'The user circled an area' : 'The user pointed at a place'
  const places = m.hits.length ? m.hits.map((h) => `- ${hitText(h)}`).join('\n') : '- no body there: empty space beside the model'
  const drawn = (m.strokes ?? []).map((s, i) => `\n- stroke ${i + 1}, ${s.closed ? 'a closed outline' : 'an open line, start to end'}, ${s.on}: ${s.points.map(at).join(' ')}`).join('')
  return `[${head} in the 3D view at revision ${m.revision}, looking along ${at(m.direction)}${m.image ? '; the picture shows it in red' : ''}. Face and edge numbers are of that revision (list_faces, measure_element); points are model mm.${drawn ? ' A stroke shows shape and place, drawn freehand on a plane: take clean sizes near it (round numbers, symmetry, faces it meets), and sweep smooth: true for a curved bar.' : ''}]\n${places}${drawn}`
}

define({
  name: 'get_marks',
  group: 'query',
  kind: 'query',
  description:
    'Places the user marked in the 3D view for you (Change tool: a clicked point or a circled area; pen: strokes drawn on the model, with their 3D points) with what they want there: the words, the bodies, faces and edges under the mark with their sizes and the feature that made them, model coordinates, and the picture with the mark in red. Call it when the user says "here", "this", "the part I marked". Newest first; marks live in the open tab, not in the design.',
  args: z.object({
    limit: z.number().int().min(1).max(5).default(1).describe('How many, newest first (default 1)'),
    images: z.boolean().default(true).describe('Include the pictures'),
  }),
  run(ctx, a) {
    if (!ctx.marks) throw new Error('get_marks needs an open Ket project tab')
    const marks = [...ctx.marks].reverse().slice(0, a.limit)
    if (!marks.length) return { marks: [], hint: 'Nothing is marked. The user marks a place with Change (A), or draws with the pen (P), in the 3D view.' }
    const pictures = a.images ? marks.flatMap((m) => (m.image ? [m.image] : [])) : []
    return {
      marks: marks.map((m) => ({ id: m.id, wants: m.text, at: m.at, ...(ctx.revision !== undefined && ctx.revision !== m.revision ? { stale: `marked at revision ${m.revision}, now ${ctx.revision}: face and edge numbers may have moved, use the points` } : {}), place: markText(m) })),
      ...(pictures.length ? { images: pictures.map((u) => ({ mime: u.slice(5, u.indexOf(';')), data: u.slice(u.indexOf(',') + 1) })) } : {}),
    }
  },
})
