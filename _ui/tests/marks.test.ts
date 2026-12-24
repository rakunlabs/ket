import { describe, expect, it } from 'vitest'

import { command, emptyDoc, parseArgs, type Ctx } from '../src/engine'
import type { Mark } from '../src/engine/marks'
import { insideOutline, samplesIn } from '../src/lib/lasso'
import './setup'

const mark = (id: number, text: string): Mark => ({
  id, kind: 'area', text, direction: [0, 1, 0], revision: 3, at: '2026-12-24T10:00:00Z', image: 'data:image/jpeg;base64,AAAA',
  hits: [{ name: 'case_body', face: 2, point: [1, 2, 3], share: 0.75, facts: { made_by: 'case_shell', type: 'PLANE' } }],
})
const get = (marks: Mark[] | undefined, args: unknown = {}, revision = 3) => {
  const def = command('get_marks')!
  return def.run!({ doc: emptyDoc(), marks, revision } as unknown as Ctx, parseArgs(def, args) as never) as any
}

describe('marks', () => {
  it('answers the newest mark with its place and picture', () => {
    const r = get([mark(1, 'round this'), mark(2, 'make it thicker')])
    expect(r.marks).toHaveLength(1)
    expect(r.marks[0].wants).toBe('make it thicker')
    expect(r.marks[0].place).toMatch(/case_body face 2 at \[1, 2, 3\].*made_by case_shell.*75% of the marked area/)
    expect(r.marks[0].stale).toBeUndefined()
    expect(r.images).toEqual([{ mime: 'image/jpeg', data: 'AAAA' }])
    expect(get([mark(1, 'a')], { images: false }).images).toBeUndefined()
  })

  it('warns when the design moved on, and says so when nothing is marked', () => {
    expect(get([mark(1, 'a')], {}, 5).marks[0].stale).toMatch(/revision 3, now 5/)
    expect(get([]).hint).toMatch(/Nothing is marked/)
    expect(() => get(undefined)).toThrow(/open Ket project tab/)
  })

  it('samples only the inside of a drawn outline', () => {
    const l = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 100 }, { x: 0, y: 100 }]
    const pts = samplesIn(l)
    expect(pts.length).toBeGreaterThan(40)
    expect(pts.every((p) => insideOutline(p, l) && !(p.x > 40 && p.y > 40))).toBe(true)
    expect(samplesIn([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 0 }])).toHaveLength(1)
  })
})
