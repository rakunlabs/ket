// Evaluating one check of the document: expr, min_distance, no_overlap,
// inside, volume, the printability checks overhang and min_wall, and the
// geometry checks section (loops of a cut) and grounded (stands on a plane).

import type { Check } from '../doc'
import { num } from '../expr'
import type { Kernel } from '../kernel'
import { overhangs, thinWalls } from './printability'
import { fitCheck } from './fit-check'
import { massProps } from './mass'
import { beamCheck } from './strength'
import { feaCheck } from './fea'
import { assemblyCheck } from './assembly-check'
import { bodyBox, bodyVolume, kernelMessage } from './shapes'
import type { CheckResult } from './types'

function ringArea(r: [number, number][]): number {
  let a = 0
  for (let i = 0; i < r.length; i++) {
    const [x0, y0] = r[i]
    const [x1, y1] = r[(i + 1) % r.length]
    a += x0 * y1 - x1 * y0
  }
  return a / 2
}

/** Convex hull, counter-clockwise (monotone chain). */
function convexHull(pts: [number, number][]): [number, number][] {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (s.length < 3) return s
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = []
  for (const q of s) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: [number, number][] = []
  for (let i = s.length - 1; i >= 0; i--) {
    const q = s[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

function insideConvex(q: [number, number], hull: [number, number][]): boolean {
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) < -1e-9) return false
  }
  return true
}

const box = (b: [number[], number[]]) => `[${b[0].join(', ')}]..[${b[1].join(', ')}]`

export function runCheck(k: Kernel, c: Check): CheckResult {
  const p = k.parameters
  const base = { name: c.name, kind: c.kind, note: c.note }
  try {
    switch (c.kind) {
      case 'expr': {
        const v = num(c.expr, p, `check ${c.name}`)
        return { ...base, ok: v !== 0, detail: v !== 0 ? `${c.expr} holds` : `${c.expr} is false` }
      }
      case 'min_distance': {
        const min = num(c.min, p, `check ${c.name}.min`)
        const d = k.pair('distance', c.a, c.b, () => k.distanceOf(c.a, c.b), min)
        const exact = !k.boxApart(c.a, c.b, min)
        return { ...base, ok: d >= min - 1e-6, detail: `distance ${c.a}↔${c.b} ${exact ? '=' : '≥'} ${d.toFixed(3)} mm (min ${min})` }
      }
      case 'no_overlap': {
        const v = k.pair('overlap', c.a, c.b, () => k.overlapOf(c.a, c.b).volume)
        const allow = c.allow ?? 0
        if (v < 1e-6) return { ...base, ok: true, detail: `${c.a} and ${c.b} do not overlap` }
        return { ...base, ok: v <= allow + 1e-6, detail: `${c.a} and ${c.b} overlap by ${v.toFixed(3)} mm³${allow ? ` (allowed ${allow})` : ''}` }
      }
      case 'inside': {
        // inner must lie fully within outer (a body that stands for the
        // free space, e.g. a cavity), keeping margin to every side of
        // outer's bounding box.
        const margin = num(c.margin, p, `check ${c.name}.margin`, 0)
        const [si, so] = [k.body(c.inner), k.body(c.outer)]
        const [ilo, ihi] = bodyBox(si)
        const [olo, ohi] = bodyBox(so)
        const vi = bodyVolume(si)
        si.delete()
        so.delete()
        const within = k.overlapOf(c.inner, c.outer).volume
        // Mesh volumes carry float rounding: allow a tiny fraction of the inner volume.
        const tol = Math.max(1e-6, vi * 1e-6)
        const outside = Math.max(0, vi - within)
        const gaps = [0, 1, 2].flatMap((i) => [ilo[i] - olo[i], ohi[i] - ihi[i]])
        const minGap = Math.min(...gaps)
        const ok = minGap >= margin - 1e-6 && outside < tol
        const axis = ['-X', '+X', '-Y', '+Y', '-Z', '+Z'][gaps.indexOf(minGap)]
        return {
          ...base,
          ok,
          detail:
            (outside >= tol ? `${outside.toFixed(3)} mm³ of ${c.inner} is outside ${c.outer}; ` : '') +
            `smallest gap ${minGap.toFixed(3)} mm on ${axis} (margin ${margin})`,
        }
      }
      case 'volume': {
        const s = k.body(c.target)
        const v = bodyVolume(s)
        s.delete()
        const min = c.min !== undefined ? num(c.min, p, `check ${c.name}.min`) : -Infinity
        const max = c.max !== undefined ? num(c.max, p, `check ${c.name}.max`) : Infinity
        return { ...base, ok: v >= min && v <= max, detail: `volume ${v.toFixed(2)} mm³` }
      }
      case 'overhang': {
        const angle = num(c.angle, p, `check ${c.name}.angle`, 45)
        if (!(angle > 0 && angle < 90)) throw new Error(`angle must be between 0 and 90 degrees from vertical (got ${angle})`)
        const allow = num(c.max_area, p, `check ${c.name}.max_area`, 0)
        const axis = c.axis ?? '+Z'
        const m = k.meshOf(c.target)
        let r: ReturnType<typeof overhangs>
        try {
          r = overhangs(m.triMesh(), angle, axis)
        } finally {
          m.delete()
        }
        const ok = r.area <= allow + 1e-6
        if (r.area < 1e-6) return { ...base, ok, detail: `no overhang steeper than ${angle}° printing ${axis}` }
        const where = r.regions.slice(0, 3).map((g) => `${g.value} mm² in ${box(g.box)}`).join('; ')
        return {
          ...base,
          ok,
          detail:
            `${r.area.toFixed(2)} mm² overhangs more than ${angle}° printing ${axis}${allow ? ` (allowed ${allow})` : ''}, ${r.regions.length} region${r.regions.length === 1 ? '' : 's'}: ${where}` +
            (ok ? '' : '. Chamfer it to 45°, turn the part (axis), plan support, or allow the area with max_area'),
        }
      }
      case 'mass': {
        const f = k.doc?.features.find((x) => x.name === c.target)
        const mat = f?.material ? k.doc?.materials?.find((m) => m.name === f.material) : undefined
        const density = c.density !== undefined ? num(c.density, p, `check ${c.name}.density`) : mat?.density
        if (density === undefined)
          throw new Error(`no density for ${c.target}: give density (g/cm³) in the check, or set_material with density and assign_material it to the body`)
        const m = massProps(k, c.target, density, undefined).mass!
        const min = c.min !== undefined ? num(c.min, p, `check ${c.name}.min`) : -Infinity
        const max = c.max !== undefined ? num(c.max, p, `check ${c.name}.max`) : Infinity
        return { ...base, ok: m >= min && m <= max, detail: `mass ${m.toFixed(1)} g at ${density} g/cm³${max < Infinity ? ` (max ${max})` : ''}${min > -Infinity ? ` (min ${min})` : ''}` }
      }
      case 'fit':
        return fitCheck(k, c, base)
      case 'beam':
        return { ...base, ...beamCheck(k, c) }
      case 'fea':
        return { ...base, ...feaCheck(k, c) }
      case 'assembly': {
        if (!k.doc) throw new Error('nothing is built yet')
        const r = assemblyCheck(k, k.doc, { ignore: c.ignore, ground: c.ground, tol: c.tol })
        const bad = r.problems.filter((x) => x.severity === 'error' || (c.strict && x.severity === 'warning'))
        if (!bad.length) return { ...base, ok: true, detail: `every part is held (${r.bodies} bodies, ${r.holes.checked} hole axes${r.counts.warnings ? `; ${r.counts.warnings} warning(s): check_assembly lists them` : ''})` }
        return { ...base, ok: false, detail: `${bad.slice(0, 3).map((x) => x.message).join('; ')}${bad.length > 3 ? ` and ${bad.length - 3} more` : ''}. check_assembly lists each with its fix` }
      }
      case 'section': {
        const at = num(c.at, p, `check ${c.name}.at`)
        const m = k.meshOf(c.target)
        let cut: ReturnType<typeof m.section>
        let box: ReturnType<typeof m.bbox>
        try {
          box = m.bbox()
          cut = m.section(c.axis, at)
        } finally {
          m.delete()
        }
        const ax = { X: 0, Y: 1, Z: 2 }[c.axis]
        const signed = cut.outlines.map(ringArea)
        const holes = signed.filter((a) => a < 0).length
        const n = signed.length
        const area = cut.area
        const bad: string[] = []
        if (c.loops !== undefined && n !== c.loops) bad.push(`expected ${c.loops} loops`)
        if (c.min_loops !== undefined && n < c.min_loops) bad.push(`expected at least ${c.min_loops} loops`)
        if (c.max_loops !== undefined && n > c.max_loops) bad.push(`expected at most ${c.max_loops} loops`)
        if (c.holes !== undefined && holes !== c.holes) bad.push(`expected ${c.holes} holes`)
        const minA = c.min_area !== undefined ? num(c.min_area, p, `check ${c.name}.min_area`) : undefined
        const maxA = c.max_area !== undefined ? num(c.max_area, p, `check ${c.name}.max_area`) : undefined
        if (minA !== undefined && area < minA - 1e-6) bad.push(`expected area ≥ ${minA} mm²`)
        if (maxA !== undefined && area > maxA + 1e-6) bad.push(`expected area ≤ ${maxA} mm²`)
        const miss = at < box[0][ax] || at > box[1][ax] ? ` (the plane misses ${c.target}: it spans ${c.axis} ${box[0][ax].toFixed(2)}..${box[1][ax].toFixed(2)})` : ''
        const sizes = signed.map((a) => Math.abs(a)).sort((x, y) => y - x).slice(0, 4).map((a) => a.toFixed(1))
        const detail = `${c.axis} = ${at}: ${n} loop${n === 1 ? '' : 's'} (${n - holes} material, ${holes} hole${holes === 1 ? '' : 's'}), area ${area.toFixed(2)} mm²${sizes.length ? `; loop areas ${sizes.join(', ')}${n > 4 ? '…' : ''} mm²` : ''}${miss}`
        return { ...base, ok: !bad.length, detail: bad.length ? `${detail}; ${bad.join(', ')}. section shows the cut with a picture` : detail }
      }
      case 'grounded': {
        const z0 = num(c.at, p, `check ${c.name}.at`, 0)
        const tol = c.tol ?? 0.01
        const m = k.meshOf(c.target)
        try {
          const [lo, hi] = m.bbox()
          const gap = lo[2] - z0
          if (Math.abs(gap) > tol) {
            return { ...base, ok: false, detail: `the lowest point of ${c.target} is at z = ${lo[2].toFixed(3)}, ${Math.abs(gap).toFixed(3)} mm ${gap > 0 ? 'above' : 'below'} z = ${z0}. Move it by ${(-gap).toFixed(3)} mm along Z (transform with align to: [x, y, ${z0}] puts its bottom there)` }
          }
          // Contact: the material a hair above the plane.
          const h = Math.min(lo[2] + 0.05, (lo[2] + hi[2]) / 2)
          const cut = m.section('Z', h)
          const area = cut.area
          const pts = cut.outlines.flat()
          const com = m.centerOfMass()
          const hull = convexHull(pts)
          const over = hull.length >= 3 && insideConvex([com[0], com[1]], hull)
          const minA = c.min_area !== undefined ? num(c.min_area, p, `check ${c.name}.min_area`) : 0
          const bad: string[] = []
          if (area < minA - 1e-6) bad.push(`contact area ${area.toFixed(2)} mm² is below ${minA} mm²: add a flat base, a brim or turn it to a larger face`)
          if (!over) bad.push(`its center of mass (${com[0].toFixed(2)}, ${com[1].toFixed(2)}) is outside the footprint: it tips over; widen the base or move the mass`)
          const detail = `lowest point z = ${lo[2].toFixed(3)} (plane ${z0}), contact area ${area.toFixed(2)} mm² in ${cut.outlines.filter((r) => ringArea(r) > 0).length} patch(es), center of mass (${com[0].toFixed(2)}, ${com[1].toFixed(2)}) ${over ? 'over' : 'outside'} the footprint`
          return { ...base, ok: !bad.length, detail: bad.length ? `${detail}. ${bad.join('; ')}` : detail }
        } finally {
          m.delete()
        }
      }
      case 'min_wall': {
        const min = num(c.min, p, `check ${c.name}.min`)
        if (!(min > 0)) throw new Error('min must be > 0')
        const m = k.meshOf(c.target)
        let r: ReturnType<typeof thinWalls>
        try {
          r = thinWalls(m.triMesh(), min)
        } finally {
          m.delete()
        }
        const how = `sampled ${r.samples} points ${r.spacing} mm apart; approximate`
        if (!r.regions.length) return { ...base, ok: true, detail: `no wall thinner than ${min} mm found${r.thinnest !== undefined ? ` (thinnest ${r.thinnest} mm)` : ''} (${how})` }
        const where = r.regions.slice(0, 3).map((g) => `${g.value} mm in ${box(g.box)}`).join('; ')
        return {
          ...base,
          ok: false,
          detail: `walls thinner than ${min} mm: ${where}${r.regions.length > 3 ? ` and ${r.regions.length - 3} more` : ''} (${how}). Thicken them, or extend an opening to the edge instead of leaving a thin strip`,
        }
      }
    }
  } catch (e) {
    return { ...base, ok: false, detail: `cannot evaluate: ${kernelMessage(e)}` }
  }
  return { ...base, ok: false, detail: 'unknown check kind' }
}
