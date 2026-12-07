// Catalogue masses of standard parts (batteries, holders, servos): bought
// parts are not solid plastic, so mass_properties weighs them by the
// catalogue instead of volume × density.

import { type Doc, type Feature, effectiveParameters } from './doc'
import { num, resolveParameters } from './expr'
import { stdSpec } from './stdparts'

function stdFeature(doc: Doc, name: string, depth = 0): Extract<Feature, { type: 'std_part' }> | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  if (f.type === 'std_part') return f
  if (f.type === 'transform') return stdFeature(doc, f.target, depth + 1)
  if (f.type === 'instance') return stdFeature(doc, f.of, depth + 1)
  return undefined
}

/** The catalogue mass (g) of a body that is a battery, holder, servo, actuator, module, tube (numeric length), gas spring or crossed roller bearing std_part (through transforms and instances). */
export function catalogueMass(doc: Doc, name: string): { mass: number; what: string } | undefined {
  const f = stdFeature(doc, name)
  if (!f || !['battery', 'battery_holder', 'servo', 'sbc', 'camera_module', 'imu', 'actuator', 'tube', 'gas_spring', 'bearing'].includes(f.kind)) return undefined
  try {
    // Tube mass grows with its length; a gas spring's does not (its length is the installed length).
    const len = f.kind === 'tube' && f.length !== undefined ? num(f.length, resolveParameters(effectiveParameters(doc)), `${name}.length`) : undefined
    const s = stdSpec(f.kind, f.size, len)
    const m = s.mass_g ?? (f.kind === 'servo' ? s.dims.mass : undefined)
    return m ? { mass: m, what: `catalogue ${s.size}` } : undefined
  } catch {
    return undefined
  }
}
