// What the viewport shows for picked faces and edges, without a browser:
// the chip text, the dimensions that set a picked size and the line between
// two picks.
import { describe, expect, it } from 'vitest'

import type { Dimension } from '../src/engine/dimensions'
import { elementSources, elementText, pairLine } from '../src/lib/element-info'

const dim = (id: string, value: number, over: Partial<Dimension> = {}): Dimension => ({ id, feature: id.split('.')[0], field: id.split('.').slice(1).join('.'), label: id, expr: value, value, unit: 'mm', ...over })

describe('element info', () => {
  it('says the main size of a picked face or edge', () => {
    expect(elementText(undefined)).toBe('…')
    expect(elementText({ kind: 'face', type: 'cylinder', diameter: 4.8, length: 10, hole: true })).toBe('Ø4.8 hole · L 10')
    expect(elementText({ kind: 'face', type: 'plane', size: [20, 10, 0], opposite: { distance: 2 } })).toBe('20 × 10 · ↔ 2')
    expect(elementText({ kind: 'edge', type: 'circle', radius: 1.5, diameter: 3, arc_angle: 90 })).toBe('R1.5 · Ø3 · 90°')
    expect(elementText({ kind: 'edge', type: 'circle', radius: 2, diameter: 4, arc_angle: 360 })).toBe('R2 · Ø4')
    expect(elementText({ kind: 'edge', type: 'line', length: 12.5 })).toBe('12.5')
  })

  it('finds the dimensions that set a picked size: the feature that made it first', () => {
    const dims = [dim('body.size.0', 40), dim('body.size.2', 10), dim('bore.r', 3), dim('bore.h', 25), dim('bore.translate.0', 3), dim('other.r', 3), dim('turn.rotate.2', 90, { unit: '°' })]
    // A bore face: its own radius first, then another feature with the same size; never a position that happens to match.
    const hole = { kind: 'face', type: 'cylinder', radius: 3, diameter: 6, length: 10, made_by: 'bore' }
    expect(elementSources(hole, dims).map((d) => d.id)).toEqual(['bore.r', 'other.r'])
    // Made by a feature with no matching size: all of its sizes (the cut cylinder's length is not the hole's).
    expect(elementSources({ ...hole, radius: 7, diameter: 14, length: 1 }, dims).map((d) => d.id)).toEqual(['bore.r', 'bore.h'])
    // A plane: its sizes and the wall.
    const top = { kind: 'face', type: 'plane', size: [40, 20, 0], opposite: { distance: 10 } }
    expect(elementSources(top, dims).map((d) => d.id)).toEqual(['body.size.0', 'body.size.2'])
    expect(elementSources(undefined, dims)).toEqual([])
  })

  it('draws the measure between two picks with the size that means most', () => {
    const at = { from: [0, 0, 0], to: [30, 0, 0] }
    expect(pairLine({ ...at, axis_distance: 35, distance: 30, angle: 0, parallel: true })).toEqual({ a: [0, 0, 0], b: [30, 0, 0], text: '⌀↔⌀ 35 · min 30' })
    expect(pairLine({ ...at, plane_gap: 4, distance: 4, angle: 0 })!.text).toBe('↔ 4')
    expect(pairLine({ ...at, plane_gap: 4, distance: 6, angle: 0 })!.text).toBe('↔ 4 · min 6')
    expect(pairLine({ ...at, axis_to_plane: 10, distance: 8, angle: 90 })!.text).toBe('axis ↔ 10 · min 8 · 90°')
    expect(pairLine({ distance: 3 })).toBeUndefined()
    // The second pick measures between, so a matching dimension is offered.
    expect(elementSources({ axis_distance: 35 }, [dim('holes.step.0', 35, { field: 'step.0' })]).map((d) => d.id)).toEqual(['holes.step.0'])
  })
})
