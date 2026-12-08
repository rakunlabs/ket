// What the viewport says about picked faces and edges, as plain functions of
// the query answers (measure_element, get_dimensions), so it can be tested
// without a browser: the chip text on the model, the dimensions that set a
// picked size, and the line between two picks.

import type { Dimension } from '../engine/dimensions'
import { fmtValue } from './dim-draw'

type V3 = [number, number, number]
export type Facts = Record<string, unknown>

/** The main number of a picked face or edge, for the chip on the model. */
export function elementText(f: Facts | undefined, fmt: (v: number | undefined, unit?: string) => string = fmtValue): string {
  if (!f) return '…'
  const n = (k: string) => f[k] as number
  if (f.kind === 'edge') {
    if (f.radius !== undefined) return `R${fmt(n('radius'))} · Ø${fmt(n('diameter'))}${n('arc_angle') < 359.99 ? ` · ${fmt(n('arc_angle'), '°')}` : ''}`
    return fmt(n('length'))
  }
  if (f.type === 'cylinder') return `Ø${fmt(n('diameter'))} ${f.hole ? 'hole' : 'shaft'} · L ${fmt(n('length'))}`
  if (f.type === 'sphere') return `Ø${fmt(n('diameter'))} sphere`
  if (f.type === 'plane') {
    const size = (f.size as number[]).filter((v) => v > 1e-6).map((v) => fmt(v))
    const opp = f.opposite as { distance: number } | undefined
    // A mesh face: the wall behind the point is the thickness.
    const wall = typeof f.wall === 'number' ? (f.wall as number) : opp?.distance
    return `${size.join(' × ')}${wall !== undefined ? ` · ↔ ${fmt(wall)}` : ''}`
  }
  return `${fmt(n('area'), 'mm²')}`
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a))
/** Positions and offsets match numbers too often to mean anything. */
const PLACEMENT = /^(translate|rotate|mate|offset|profile\.center)\b/
const isSize = (d: Dimension) => d.unit === 'mm' && d.value !== undefined && d.value > 0 && !PLACEMENT.test(d.field)

/** The sizes a picked element shows (radius, diameter, length, wall, face size): what a dimension that sets it would be. */
function sizesOf(f: Facts): number[] {
  const want: number[] = []
  for (const k of ['radius', 'diameter', 'length']) if (typeof f[k] === 'number') want.push(f[k] as number)
  const opp = f.opposite as { distance: number } | undefined
  if (opp) want.push(opp.distance)
  if (typeof f.wall === 'number') want.push(f.wall as number)
  if (f.type === 'plane') for (const v of f.size as number[]) if (v > 1e-6) want.push(v)
  for (const k of ['distance', 'plane_gap', 'axis_distance', 'axis_to_plane']) if (typeof f[k] === 'number') want.push(f[k] as number)
  return want
}

/**
 * The dimensions that set a picked size: the feature that made the face first
 * (its matching sizes, else all its sizes), then other features whose size
 * matches what was measured.
 */
export function elementSources(f: Facts | undefined, dims: Dimension[] | undefined, max = 5): Dimension[] {
  if (!f || !dims) return []
  const want = sizesOf(f)
  const by = f.made_by as string | undefined
  const own = by ? dims.filter((d) => d.feature === by && isSize(d)) : []
  const ownMatch = own.filter((d) => want.some((w) => close(w, d.value!)))
  const first = ownMatch.length ? ownMatch : own
  // With the maker known, others match on the face's own round size only (a hole's length is the wall it goes through, not a size of it).
  const otherWant = by && (f.radius !== undefined || f.diameter !== undefined) ? [f.radius, f.diameter].filter((v): v is number => typeof v === 'number') : want
  const rest = dims.filter((d) => d.feature !== by && isSize(d) && otherWant.some((w) => close(w, d.value!)))
  return [...first, ...rest].slice(0, max)
}

/** The line and text for the measure between two picks (measure_element with other). */
export function pairLine(r: Facts | undefined, fmt: (v: number | undefined, unit?: string) => string = fmtValue): { a: V3; b: V3; text: string } | undefined {
  if (!r || !Array.isArray(r.from) || !Array.isArray(r.to)) return undefined
  const parts: string[] = []
  // The size that means most: center to center, axis to face, the gap between planes, else the shortest distance.
  if (typeof r.axis_distance === 'number') parts.push(`⌀↔⌀ ${fmt(r.axis_distance as number)}`)
  else if (typeof r.axis_to_plane === 'number') parts.push(`axis ↔ ${fmt(r.axis_to_plane as number)}`)
  else if (typeof r.plane_gap === 'number') parts.push(`↔ ${fmt(r.plane_gap as number)}`)
  if (typeof r.distance === 'number' && !(typeof r.plane_gap === 'number' && close(r.plane_gap as number, r.distance as number))) parts.push(`min ${fmt(r.distance as number)}`)
  if (typeof r.angle === 'number' && (r.angle as number) > 0.01) parts.push(fmt(r.angle as number, '°'))
  return { a: r.from as V3, b: r.to as V3, text: parts.join(' · ') || fmt(0) }
}
