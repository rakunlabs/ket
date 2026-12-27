// What changed between two sets of fabrication files (compare_fab).

import type { P } from '../doc'
import { round } from '../vec3'
import { type Leftover, leftover } from './fab-check'
import { FAB_LAYERS, type FabLayer, type FabPackage } from './fab-package'
import { type DrillHit, boxOf } from './gerber-read'
import { polygons } from './poly'

export interface LayerChange {
  layer: FabLayer
  /** Only in one of the packages. */
  only?: 'old' | 'new'
  removed: Leftover[]
  added: Leftover[]
}

export interface FabDiff {
  /** Added to the old files' coordinates to lie on the new ones, mm. */
  offset: [number, number]
  layers: LayerChange[]
  holes: string[]
  parts: string[]
}

/** Differences narrower than this are rounding between two exports, mm. */
const TOLERANCE = 0.02

const move = (p: P, o: P): P => ({ x: p.x + o.x, y: p.y + o.y })
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)
const at = (p: P) => `[${round(p.x)}, ${round(p.y)}]`

/** The shift most features agree on, for exports with another origin. */
function findOffset(a: FabPackage, b: FabPackage): P {
  const holes = (f: FabPackage) => f.drills.map((h) => ({ at: h.from, key: h.d.toFixed(2) }))
  const pieces = (f: FabPackage) => ['F.Mask', 'B.Mask', 'Edge'].flatMap((l) => polygons(f.layers.get(l as FabLayer)?.image ?? []).map(([r]) => {
    const x = boxOf([r])
    return { at: { x: (x.x0 + x.x1) / 2, y: (x.y0 + x.y1) / 2 }, key: `${l}${(x.x1 - x.x0).toFixed(1)}x${(x.y1 - x.y0).toFixed(1)}` }
  }))
  const few = (list: { at: P; key: string }[]) => list.filter((_, i) => i % Math.ceil(list.length / 400) === 0)
  const votes = new Map<string, { n: number; o: P }>()
  const target = [...holes(b), ...pieces(b)]
  for (const p of few([...holes(a), ...pieces(a)])) {
    for (const q of target) {
      if (p.key !== q.key) continue
      const o = { x: q.at.x - p.at.x, y: q.at.y - p.at.y }
      const k = `${Math.round(o.x * 50)},${Math.round(o.y * 50)}`
      const v = votes.get(k)
      if (v) v.n++
      else votes.set(k, { n: 1, o })
    }
  }
  let best = { n: votes.get('0,0')?.n ?? 0, o: { x: 0, y: 0 } }
  // The same origin wins unless clearly more features fit another one.
  for (const v of votes.values()) if (v.n > Math.max(2, best.n * 1.2)) best = v
  return Math.hypot(best.o.x, best.o.y) < TOLERANCE ? { x: 0, y: 0 } : best.o
}

function compareHoles(a: DrillHit[], b: DrillHit[]): string[] {
  const out: string[] = []
  const left = new Set(b)
  const kind = (h: DrillHit) => `${round(h.d)} mm ${h.plated ? 'plated' : 'unplated'}`
  const take = (h: DrillHit, reach: number, same: boolean) => {
    let best: DrillHit | undefined
    for (const q of left) {
      if (same && (Math.abs(q.d - h.d) > 0.002 || q.plated !== h.plated)) continue
      const d = Math.max(dist(q.from, h.from), dist(q.to, h.to))
      if (d <= reach && (!best || d < dist(best.from, h.from))) best = q
    }
    if (best) left.delete(best)
    return best
  }
  // Unchanged holes first, so a moved one is not paired with its neighbour's place.
  const rest = a.filter((h) => !take(h, TOLERANCE, true))
  const gone = rest.filter((h) => {
    const q = take(h, TOLERANCE, false)
    if (q) out.push(`changed at ${at(q.from)}: ${kind(h)} → ${kind(q)}`)
    return !q
  })
  for (const h of gone) {
    const q = take(h, 1, true)
    out.push(q ? `moved ${round(dist(h.from, q.from))} mm: ${kind(h)} ${at(h.from)} → ${at(q.from)}` : `removed: ${kind(h)} at ${at(h.from)}`)
  }
  for (const h of left) out.push(`added: ${kind(h)} at ${at(h.from)}`)
  return out
}

export interface PlacedPart {
  at: P
  side: string
  rotation: number
}

function csvRow(line: string): string[] {
  return [...line.matchAll(/("(?:[^"]|"")*"|[^,;\t]*)(?:[,;\t]|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"').trim())
}

/** Part positions of a package's CPL / pick-and-place CSV (JLCPCB columns, as Ket writes), if it has one. */
export function readPlacement(files: Record<string, string>): Map<string, PlacedPart> | undefined {
  for (const [name, text] of Object.entries(files)) {
    if (!/\.csv$/i.test(name)) continue
    const lines = text.split(/\r?\n/).filter((l) => l.trim())
    const head = csvRow(lines[0] ?? '').map((h) => h.toLowerCase())
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h))
    const [ref, x, y, side, rot] = [col('designator', 'ref', 'refdes'), col('mid x', 'posx', 'x'), col('mid y', 'posy', 'y'), col('layer', 'side'), col('rotation', 'rot')]
    if ([ref, x, y, side, rot].some((i) => i < 0)) continue
    const mm = (s: string) => parseFloat(s) * (/mil/i.test(s) ? 0.0254 : 1)
    return new Map(lines.slice(1).map(csvRow).map((r) => [r[ref], { at: { x: mm(r[x]), y: mm(r[y]) }, side: /^b/i.test(r[side]) ? 'bottom' : 'top', rotation: ((parseFloat(r[rot]) % 360) + 360) % 360 }]))
  }
  return undefined
}

function compareParts(a: Map<string, PlacedPart>, b: Map<string, PlacedPart>, o: P): string[] {
  const out: string[] = []
  for (const [ref, p] of a) {
    const q = b.get(ref)
    if (!q) {
      out.push(`${ref} removed`)
      continue
    }
    const from = move(p.at, o)
    const what: string[] = []
    if (dist(from, q.at) > TOLERANCE) what.push(`moved ${round(dist(from, q.at))} mm to ${at(q.at)}`)
    if (Math.abs(((q.rotation - p.rotation + 540) % 360) - 180) > 0.1) what.push(`rotated ${p.rotation}° → ${q.rotation}°`)
    if (p.side !== q.side) what.push(`${p.side} → ${q.side}`)
    if (what.length) out.push(`${ref} ${what.join(', ')}`)
  }
  for (const ref of b.keys()) if (!a.has(ref)) out.push(`${ref} added`)
  return out
}

export function compareFab(a: FabPackage, b: FabPackage, parts?: [Map<string, PlacedPart>, Map<string, PlacedPart>]): FabDiff {
  const o = findOffset(a, b)
  const layers: LayerChange[] = []
  for (const layer of FAB_LAYERS) {
    const [old, now] = [a.layers.get(layer), b.layers.get(layer)]
    if (!old && !now) continue
    const was = (old?.image ?? []).map((r) => r.map((p) => move(p, o)))
    const is = now?.image ?? []
    const change: LayerChange = { layer, removed: leftover(was, is, TOLERANCE), added: leftover(is, was, TOLERANCE) }
    if (!old || !now) change.only = old ? 'old' : 'new'
    if (change.removed.length || change.added.length) layers.push(change)
  }
  const shifted = a.drills.map((h) => ({ ...h, from: move(h.from, o), to: move(h.to, o) }))
  return { offset: [round(o.x), round(o.y)], layers, holes: compareHoles(shifted, b.drills), parts: parts ? compareParts(...parts, o) : [] }
}
