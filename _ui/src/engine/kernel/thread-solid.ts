// Thread solids. At some lengths OpenCascade's fuse drops the ridge without
// an error, so every piece is checked against the volume the profile must
// have and tried again with the core's seam elsewhere. The time grows faster
// than the length: of a long thread only a few turns are fused, one turn is
// cut out of their middle and repeated, and the ends are trimmed on their
// own. Short ones stay in one piece: fewer faces make later cuts faster.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { cone } from './mechanical'
import { bboxOf, volumeOf } from './shapes'

export interface ThreadSpec {
  rMajor: number
  rMinor: number
  pitch: number
  length: number
  internal: boolean
  lead: number
}

const cyl = (r: number, z0: number, z1: number) => R.makeCylinder(r, z1 - z0, [0, 0, z0], [0, 0, 1]) as Shape3D

/** Volume per mm of an endless thread: the profile's r² averaged over a pitch. */
function perMm({ rMajor, rMinor, pitch }: ThreadSpec): number {
  const core = rMinor + 0.01
  const a = rMinor - 0.01
  const half = (pitch * 7) / 16
  const top = pitch / 16
  const slope = (rMajor - a) / (half - top)
  // The flank from where it leaves the core to the crest.
  const flank = (rMajor ** 3 - core ** 3) / (3 * slope)
  const flankWidth = (rMajor - core) / slope
  return (Math.PI / pitch) * (2 * flank + 2 * top * rMajor ** 2 + (pitch - 2 * top - 2 * flankWidth) * core ** 2)
}

/** Some turns starting at z = 0, as OpenCascade fuses them; complete one turn from either end. */
function fused(s: ThreadSpec, turns: number, seam: number): Shape3D {
  const { rMajor, rMinor, pitch } = s
  const length = turns * pitch
  const half = (pitch * 7) / 16
  const core = R.makeCylinder(rMinor + 0.01, length, [0, 0, 0], [0, 0, 1]).rotate(seam, [0, 0, 0], [0, 0, 1])
  const prof = R.draw([rMinor - 0.01, -half])
    .lineTo([rMajor, -pitch / 16])
    .lineTo([rMajor, pitch / 16])
    .lineTo([rMinor - 0.01, half])
    .close()
    .sketchOnPlane('XZ') as R.Sketch
  const ridge = R.genericSweep(prof.wire, R.makeHelix(pitch, length, rMinor, [0, 0, 0], [0, 0, 1]), { frenet: true }) as Shape3D
  return core.fuse(ridge) as Shape3D
}

function isValid(s: Shape3D): boolean {
  const check = new (R.getOC().BRepCheck_Analyzer)(s.wrapped, true, false)
  try {
    return check.IsValid()
  } finally {
    check.delete()
  }
}

/** One solid of faces that meet. replicad's makeSolid sews at 1e-6 mm, finer than the edges of a boolean cut. */
function sewn(faces: R.Face[]): Shape3D {
  const oc = R.getOC()
  const sew = new oc.BRepBuilderAPI_Sewing(1e-3, true, true, true, false)
  const fix = new oc.ShapeFix_Solid()
  const progress = new oc.Message_ProgressRange()
  try {
    for (const f of faces) sew.Add(f.wrapped)
    sew.Perform(progress)
    const shell = R.cast(R.downcast(sew.SewedShape()))
    if (!(shell instanceof R.Shell)) throw new Error('the turns did not join')
    return R.cast(fix.SolidFromShell(shell.wrapped)) as Shape3D
  } finally {
    progress.delete()
    fix.delete()
    sew.delete()
  }
}

/** Fused pieces by profile, newest last: a design's threads mostly share a few profiles, and every length is cut from one piece. */
const pieces = new Map<string, Shape3D>()

function fusedPiece(s: ThreadSpec, turns: number, seam: number): Shape3D {
  // A few sizes only, so that threads of different length share a piece.
  const size = [6, 12, 18].find((n) => n >= turns) ?? Math.ceil(turns)
  const key = [s.rMajor, s.rMinor, s.pitch, size, seam].join()
  const piece = pieces.get(key) ?? fused(s, size + 0.4, seam)
  pieces.delete(key)
  pieces.set(key, piece)
  for (const [k, old] of pieces) {
    if (pieces.size <= 8) break
    pieces.delete(k)
    old.delete()
  }
  return piece
}

/** Turns from which repeating one beats fusing them all. */
const LONG = 16

/** Turns lost at each end of the fused piece (the ridge starts and stops there). */
const RUN_IN = 1
/** Where the core's seam goes: the fuse fails at some angles, never at all of these so far. */
const SEAMS = [0, 37, 180, 95, 251]

export function threadSolid(s: ThreadSpec): Shape3D {
  const { rMajor, rMinor, pitch, length, internal, lead } = s
  const rate = perMm(s)
  const wide = rMajor + pitch
  // How far an end's chamfer or countersink reaches, in turns.
  const reach = (internal ? (lead > 0 ? rMajor + lead - rMinor : 0) : lead) / pitch
  const end = Math.ceil(reach + 0.1 - 0.5) + 0.5
  const total = length / pitch
  const whole = total <= Math.max(LONG, 2 * end + 1)
  // The top end is up to one turn longer than the bottom one.
  const turns = Math.ceil(2 * RUN_IN + (whole ? total : end + 1.5))
  let why = ''
  for (const seam of SEAMS) {
    let base: Shape3D
    try {
      base = fusedPiece(s, turns, seam)
    } catch {
      why = 'the sweep failed'
      continue
    }
    /** The endless thread from z0 to z1 (mm); the piece repeats every pitch. */
    const piece = (z0: number, z1: number): Shape3D => {
      const down = (Math.floor(z0 / pitch + 1e-9) - RUN_IN) * pitch
      const cut = base.clone().intersect(cyl(wide, z0 - down, z1 - down)) as Shape3D
      const off = Math.abs(volumeOf(cut) / (rate * (z1 - z0)) - 1)
      if (off > 0.01) throw new Error(`a piece has ${(off * 100).toFixed(1)}% wrong volume`)
      return cut.translate(0, 0, down) as Shape3D
    }
    const finish = (p: Shape3D, bottom: boolean, top: boolean): Shape3D => {
      if (!(lead > 0)) return p
      const before = volumeOf(p)
      let out = p
      if (internal) {
        const h = rMajor + lead - rMinor
        if (bottom) out = out.fuse(cone([0, 0, 0], [0, 0, 1], rMajor + lead, rMinor - 0.01, h)) as Shape3D
        if (top) out = out.fuse(cone([0, 0, length], [0, 0, -1], rMajor + lead, rMinor - 0.01, h)) as Shape3D
      } else {
        const rEnd = rMajor - lead
        const [lo, hi] = bboxOf(p)
        const z0 = bottom ? 0 : lo[2] - 1
        const z1 = top ? length : hi[2] + 1
        const run = wide - rEnd
        let d = R.draw([0, z0]).lineTo([bottom ? rEnd : wide, z0])
        if (bottom) d = d.lineTo([wide, run])
        if (top) d = d.lineTo([wide, length - run]).lineTo([rEnd, length])
        else d = d.lineTo([wide, z1])
        out = out.intersect(d.lineTo([0, z1]).close().sketchOnPlane('XZ').revolve([0, 0, 1], { origin: [0, 0, 0] }) as Shape3D) as Shape3D
      }
      const after = volumeOf(out)
      const most = ((bottom ? 1 : 0) + (top ? 1 : 0)) * Math.PI * (rMajor + lead) ** 2 * (reach * pitch + 0.01)
      if (internal ? after < before - 1e-6 || after > before + most : after > before + 1e-6 || after < before - most) throw new Error('an end has the wrong volume')
      return out
    }
    try {
      if (whole) return finish(piece(0, length), true, true)
      const n = Math.floor(total - 2 * end)
      const from = end * pitch
      const to = (end + n) * pitch
      const bottom = finish(piece(0, from), true, false)
      const unit = piece(from, from + pitch)
      const top = finish(piece(to, length), false, true)
      const sides = (p: Shape3D, seams: number[]) =>
        p.faces.filter((f) => {
          const [a, b] = f.boundingBox.bounds
          return !(b[2] - a[2] < 1e-4 && seams.some((z) => Math.abs(a[2] - z) < 1e-3))
        })
      const faces = sides(bottom, [from])
      const turn = sides(unit, [from, from + pitch])
      for (let i = 0; i < n; i++) for (const f of turn) faces.push(f.clone().translate(0, 0, i * pitch))
      faces.push(...sides(top, [to]))
      const out = sewn(faces)
      const want = volumeOf(bottom) + volumeOf(top) + n * volumeOf(unit)
      if (Math.abs(volumeOf(out) / want - 1) > 1e-3) throw new Error('the turns did not join')
      if (!isValid(out)) throw new Error('the joined turns are not a closed solid')
      return out
    } catch (e) {
      why = (e as Error).message ?? String(e)
    }
  }
  throw new Error(`OpenCascade could not make this thread (${why}); try a slightly different length, a larger pitch or no lead_in`)
}
