// Octilinear clean-up of routed tracks, after KiCad's PNS optimizer (the
// idea, not its code): replace runs of a path by a two-leg 0/45/90° bridge
// (one straight leg and one diagonal leg, either order) when the bridge is
// clear of other copper and lowers the corner cost; merge collinear points;
// chamfer the right angles that are left with the largest 45° cut that fits.
// Corner costs follow KiCad: straight 0, 135° 10, 90° 30, sharper ∞, plus a
// little per mm of length. Track ends (pads, vias) never move.
//
// After freeRouting's optimizer, a pull-slack pass then moves each inner
// segment sideways (its neighbours keep their directions) toward the
// shorter side, as far as clearance allows (bisection): bumps flatten and
// a jog whose leg shrinks to nothing collapses into one elbow.

type XY = [number, number]

// Sharper than 90°: not infinite, so removing one of two acute corners still counts as better.
const ANGLE_COST = [0, 10, 30, 400, 400]

/** Clearance test for a straight piece of this track: true when it may go there. */
export type Clear = (a: XY, b: XY) => boolean

function dirIndex(a: XY, b: XY): number | undefined {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l = Math.hypot(dx, dy)
  if (l < 1e-9) return undefined
  const ang = Math.atan2(dy, dx)
  const k = Math.round((ang * 4) / Math.PI)
  // Not octilinear: no index (its corners count as acute).
  if (Math.abs(ang - (k * Math.PI) / 4) > 1e-3) return undefined
  return ((k % 8) + 8) % 8
}

function cornerCost(p: XY[]): number {
  let c = 0
  for (let i = 1; i < p.length; i++) c += 0.05 * Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])
  for (let i = 1; i + 1 < p.length; i++) {
    const d1 = dirIndex(p[i - 1], p[i])
    const d2 = dirIndex(p[i], p[i + 1])
    if (d1 === undefined || d2 === undefined) {
      c += 50
      continue
    }
    const k = Math.min((d2 - d1 + 8) % 8, (d1 - d2 + 8) % 8)
    c += ANGLE_COST[k]
  }
  return c
}

/** The two-leg octilinear bridges from a to b (one if a→b is already octilinear). */
function bridges(a: XY, b: XY): XY[][] {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  if (Math.abs(dx) < 1e-9 || Math.abs(dy) < 1e-9 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-9) return [[a, b]]
  const m = Math.min(Math.abs(dx), Math.abs(dy))
  const d: XY = [Math.sign(dx) * m, Math.sign(dy) * m]
  const o: XY = [dx - d[0], dy - d[1]]
  return [
    [a, [a[0] + d[0], a[1] + d[1]], b],
    [a, [a[0] + o[0], a[1] + o[1]], b],
  ]
}

function mergeCollinear(p: XY[], keep: (q: XY) => boolean = () => false): XY[] {
  const out: XY[] = [p[0]]
  for (let i = 1; i < p.length; i++) {
    const q = p[i]
    const last = out[out.length - 1]
    if (Math.hypot(q[0] - last[0], q[1] - last[1]) < 1e-6) continue
    if (out.length >= 2) {
      const a = out[out.length - 2]
      const cr = (last[0] - a[0]) * (q[1] - last[1]) - (last[1] - a[1]) * (q[0] - last[0])
      const dot = (last[0] - a[0]) * (q[0] - last[0]) + (last[1] - a[1]) * (q[1] - last[1])
      if (Math.abs(cr) < 1e-6 && dot > 0 && !keep(last)) {
        out[out.length - 1] = q
        continue
      }
    }
    out.push(q)
  }
  return out
}

const pathClear = (p: XY[], clear: Clear) => p.every((q, i) => i === 0 || clear(p[i - 1], q))

const plen = (p: XY[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0)

/**
 * Pull slack: shift inner segments sideways (their neighbours keep their
 * directions) toward the side that shortens the path, as far as clearance
 * allows. A neighbour that shrinks to nothing disappears with its corner.
 */
function pullSlack(path: XY[], clear: Clear, fixed: (q: XY, i: number, arr: XY[]) => boolean, keep: (q: XY) => boolean): XY[] {
  let p = path
  for (let round = 0; round < 6; round++) {
    let changed = false
    for (let i = 1; i + 2 < p.length; i++) {
      if (fixed(p[i], i, p) || fixed(p[i + 1], i + 1, p)) continue
      const a = p[i - 1]
      const b = p[i]
      const c = p[i + 1]
      const d = p[i + 2]
      const ls = Math.hypot(c[0] - b[0], c[1] - b[1])
      const lp = Math.hypot(b[0] - a[0], b[1] - a[1])
      const ln = Math.hypot(d[0] - c[0], d[1] - c[1])
      if (ls < 1e-6 || lp < 1e-6 || ln < 1e-6) continue
      const nrm: XY = [-(c[1] - b[1]) / ls, (c[0] - b[0]) / ls]
      const up: XY = [(b[0] - a[0]) / lp, (b[1] - a[1]) / lp]
      const un: XY = [(d[0] - c[0]) / ln, (d[1] - c[1]) / ln]
      const kp = up[0] * nrm[0] + up[1] * nrm[1]
      const kn = un[0] * nrm[0] + un[1] * nrm[1]
      if (Math.abs(kp) < 0.3 || Math.abs(kn) < 0.3) continue
      // Shift by t along the normal: b moves along the previous leg, c along the next one.
      const at = (s: number): XY[] => {
        const nb: XY = [b[0] + (up[0] * s) / kp, b[1] + (up[1] * s) / kp]
        const nc: XY = [c[0] + (un[0] * s) / kn, c[1] + (un[1] * s) / kn]
        return [a, nb, nc, d]
      }
      // Legs shrink to zero at t = -lp·kp (previous) and t = ln·kn (next); in each direction shift at
      // most until the first leg is gone.
      for (const sign of [1, -1]) {
        const bounds = [-lp * kp, ln * kn].filter((x) => sign * x > 1e-9).map(Math.abs)
        if (!bounds.length) continue
        const lim = sign * Math.min(...bounds)
        const gain = plen([a, b, c, d]) - plen(at(lim))
        if (gain < 1e-3) continue
        const ok = (t: number) => {
          const q = at(t)
          return pathClear(q, clear)
        }
        let best = 0
        if (ok(lim)) best = lim
        else {
          let lo = 0
          let hi = lim
          for (let it = 0; it < 12; it++) {
            const m = (lo + hi) / 2
            if (ok(m)) lo = m
            else hi = m
          }
          best = lo
        }
        if (Math.abs(best) < 0.02) continue
        const q = at(best)
        const next = mergeCollinear([...p.slice(0, i - 1), ...q, ...p.slice(i + 3)], keep)
        if (cornerCost(next) > cornerCost(p) + 1e-6) continue
        p = next
        changed = true
        break
      }
    }
    if (!changed) break
  }
  return p
}

/**
 * Cleans a path. The first and last points stay; so do points in keep
 * (where other copper of the net joins). Pieces at the very ends may be
 * off-angle (a pad centre off the grid): they stay as short stubs.
 */
export function octilinear(path: XY[], clear: Clear, keep: (p: XY) => boolean = () => false): XY[] {
  let p = mergeCollinear(path, keep)
  if (p.length < 3) return p
  const fixed = (q: XY, i: number, arr: XY[]) => i === 0 || i === arr.length - 1 || keep(q)
  for (let round = 0; round < 12; round++) {
    let changed = false
    const cost = cornerCost(p)
    outer: for (let step = p.length - 1; step >= 2; step--) {
      for (let i = 0; i + step < p.length; i++) {
        // Do not jump over a point that must stay.
        let blocked = false
        for (let k = i + 1; k < i + step; k++) if (fixed(p[k], k, p)) blocked = true
        if (blocked) continue
        for (const br of bridges(p[i], p[i + step])) {
          const q = mergeCollinear([...p.slice(0, i), ...br, ...p.slice(i + step + 1)], keep)
          if (cornerCost(q) < cost - 1e-6 && pathClear(br, clear)) {
            p = q
            changed = true
            break outer
          }
        }
      }
    }
    if (!changed) break
  }
  p = pullSlack(p, clear, fixed, keep)
  // Chamfer the remaining right angles: the biggest 45° cut that fits.
  for (let i = 1; i + 1 < p.length; i++) {
    if (fixed(p[i], i, p)) continue
    const d1 = dirIndex(p[i - 1], p[i])
    const d2 = dirIndex(p[i], p[i + 1])
    if (d1 === undefined || d2 === undefined) continue
    const k = Math.min((d2 - d1 + 8) % 8, (d1 - d2 + 8) % 8)
    if (k !== 2) continue
    const la = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])
    const lb = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1])
    const ua: XY = [(p[i - 1][0] - p[i][0]) / la, (p[i - 1][1] - p[i][1]) / la]
    const ub: XY = [(p[i + 1][0] - p[i][0]) / lb, (p[i + 1][1] - p[i][1]) / lb]
    // Keep at least a little straight track before the next corner.
    let hi = Math.min(la, lb) * 0.5
    let lo = 0
    for (let it = 0; it < 12; it++) {
      const m = (lo + hi) / 2
      const a: XY = [p[i][0] + ua[0] * m, p[i][1] + ua[1] * m]
      const b: XY = [p[i][0] + ub[0] * m, p[i][1] + ub[1] * m]
      if (clear(a, b)) lo = m
      else hi = m
    }
    if (lo > 0.05) {
      const a: XY = [p[i][0] + ua[0] * lo, p[i][1] + ua[1] * lo]
      const b: XY = [p[i][0] + ub[0] * lo, p[i][1] + ub[1] * lo]
      p = [...p.slice(0, i), a, b, ...p.slice(i + 1)]
      i++
    }
  }
  return mergeCollinear(p, keep)
}
