// The fit check: a modelled shaft in a modelled bore, each diameter within
// its ISO 286 tolerance class at the shared nominal size, axes in line.

import type { Check } from '../doc'
import { limits } from '../fits'
import type { Kernel } from '../kernel'
import { pickCylinder } from './cylinders'
import type { CheckResult } from './types'

type FitCheck = Extract<Check, { kind: 'fit' }>

export function fitCheck(k: Kernel, c: FitCheck, base: Pick<CheckResult, 'name' | 'kind' | 'note'>): CheckResult {
  const m = /^\s*([A-Z]{1,2}\d{1,2})\s*\/\s*([a-z]{1,2}\d{1,2})\s*$/.exec(c.fit)
  if (!m) throw new Error(`fit "${c.fit}" must be hole/shaft classes like "H7/g6"`)
  const cyl = (body: string, sel: FitCheck['hole_face'], what: string) => {
    const s = k.shape(body)
    try {
      return pickCylinder(s, sel, k.parameters, `check ${c.name}.${what}`, body).cyl
    } finally {
      s.delete()
    }
  }
  const h = cyl(c.hole, c.hole_face, 'hole_face')
  const s = cyl(c.shaft, c.shaft_face, 'shaft_face')
  if (!h.hole) throw new Error(`hole_face picks a shaft (material inside) on ${c.hole}; pick the bore`)
  if (s.hole) throw new Error(`shaft_face picks a bore on ${c.shaft}; pick the outside of the shaft`)
  const dh = 2 * h.radius
  const ds = 2 * s.radius
  // The nominal size is the round number both are near: the shaft rounded to 0.5 mm unless the bore is closer to a whole number.
  const nominal = Math.round(((dh + ds) / 2) * 2) / 2
  const lh = limits(m[1], nominal)
  const ls = limits(m[2], nominal)
  const problems: string[] = []
  const eps = 1e-4
  if (dh < lh.min - eps || dh > lh.max + eps) problems.push(`bore Ø${round(dh)} is outside ${m[1]} (${lh.min}..${lh.max}); model it at ${lh.mid}`)
  if (ds < ls.min - eps || ds > ls.max + eps) problems.push(`shaft Ø${round(ds)} is outside ${m[2]} (${ls.min}..${ls.max}); model it at ${ls.mid}`)
  const cos = Math.abs(h.dir[0] * s.dir[0] + h.dir[1] * s.dir[1] + h.dir[2] * s.dir[2])
  const d: number[] = [0, 1, 2].map((i) => s.start[i] - h.start[i])
  const along = d[0] * h.dir[0] + d[1] * h.dir[1] + d[2] * h.dir[2]
  const off = Math.hypot(d[0] - along * h.dir[0], d[1] - along * h.dir[1], d[2] - along * h.dir[2])
  if (cos < 0.9999) problems.push(`the axes are ${round((Math.acos(Math.min(1, cos)) * 180) / Math.PI)}° apart`)
  else if (off > 0.01) problems.push(`the shaft axis is ${round(off)} mm off the bore axis`)
  const clear = `clearance ${round(lh.min - ls.max)}..${round(lh.max - ls.min)} mm`
  return {
    ...base,
    ok: !problems.length,
    detail: problems.length
      ? `${c.fit} at Ø${nominal}: ${problems.join('; ')}`
      : `${c.fit} at Ø${nominal}: bore Ø${round(dh)}, shaft Ø${round(ds)}, coaxial; ${clear} when made to the classes`,
  }
}

const round = (v: number) => Math.round(v * 1e4) / 1e4
