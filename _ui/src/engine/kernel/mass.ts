// Mass properties of bodies: volume, mass from a density, center of mass
// and moments of inertia about axes through it (B-rep), for sizing motors,
// checking balance and weight budgets.

import * as R from 'replicad'

import type { Kernel } from '../kernel'
import { bodyVolume, r3, round } from './shapes'
import type { V3 } from './types'

export interface MassProps {
  name: string
  volume: number
  /** g/cm³ used, and where it came from. */
  density?: number
  density_from?: string
  /** g */
  mass?: number
  center_of_mass?: V3
  /** kg·mm² about axes through the center of mass parallel to X, Y, Z. */
  inertia?: V3
}

/** Volume (mm³) and, for B-rep bodies, center of mass and the volume moments about X, Y, Z through it (mm⁵). */
export function volumeProps(k: Kernel, name: string): { volume: number; com?: V3; moments?: V3 } {
  if (k.isMeshBody(name)) {
    const m = k.meshOf(name)
    try {
      return { volume: m.volume(), com: m.centerOfMass() }
    } finally {
      m.delete()
    }
  }
  const s = k.shape(name)
  const oc = R.getOC()
  const props = new oc.GProp_GProps()
  try {
    oc.BRepGProp.VolumeProperties(s.wrapped, props, false, false, false)
    const v = props.Mass()
    if (!(Math.abs(v) > 1e-9)) return { volume: bodyVolume(s) }
    const c = props.CentreOfMass()
    const com: V3 = [c.X(), c.Y(), c.Z()]
    const moments = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map((d) => {
      const p = new oc.gp_Pnt(com[0], com[1], com[2])
      const dir = new oc.gp_Dir(d[0], d[1], d[2])
      const ax = new oc.gp_Ax1(p, dir)
      const I = props.MomentOfInertia(ax)
      ax.delete()
      dir.delete()
      p.delete()
      return I
    }) as V3
    c.delete()
    return { volume: Math.abs(v), com, moments: moments.map(Math.abs) as V3 }
  } finally {
    props.delete()
    s.delete()
  }
}

/** Mass properties with a density in g/cm³ (1 g/cm³ = 1e-3 g/mm³). */
export function massProps(k: Kernel, name: string, density: number | undefined, from: string | undefined): MassProps {
  const { volume, com, moments } = volumeProps(k, name)
  const out: MassProps = { name, volume: round(volume, 3) }
  if (com) out.center_of_mass = r3(com)
  if (density !== undefined) {
    out.density = density
    if (from) out.density_from = from
    out.mass = round(volume * density * 1e-3, 3)
    // mm⁵ × g/mm³ = g·mm² → kg·mm²
    if (moments) out.inertia = moments.map((I) => round(I * density * 1e-6, 4)) as V3
  }
  return out
}
