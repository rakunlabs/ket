// Mesh simplification shared by game export and the decimate feature:
// Manifold's simplify, searched for the tolerance that meets a budget.

import { MeshBody } from '../mesh-body'

/** A simplified result keeps the shape: enough triangles, and the volume within half of the original. */
export function saneSimplify(s: MeshBody, vol0: number): boolean {
  return s.triangles >= 4 && (!vol0 || Math.abs(s.volume() - vol0) <= vol0 / 2)
}

/** The body simplified at one tolerance (mm), or undefined when that loses the shape. */
export function simplifyAt(m: MeshBody, tol: number): MeshBody | undefined {
  const s = new MeshBody(m.m.simplify(tol))
  if (saneSimplify(s, Math.abs(m.volume()))) return s
  s.delete()
  return undefined
}

/**
 * The simplified body with at most budget triangles (bisection on the tolerance), and the tolerance used.
 * Manifold's simplify is not steady at large tolerances (a body can vanish or turn inside out), so a
 * result with almost no triangles or that loses or gains more than half its volume does not count.
 */
export function withinBudget(m: MeshBody, budget: number | undefined, size: number): { body: MeshBody; tol: number } {
  const n = m.triangles
  if (!budget || n <= budget) return { body: m.clone(), tol: 0 }
  const vol0 = Math.abs(m.volume())
  const sane = (s: MeshBody) => saneSimplify(s, vol0)
  let lo = 0
  let hi = size * 0.02
  let best: MeshBody | undefined
  let bestTol = 0
  // The fewest triangles of a sane result, for when none fits the budget.
  let fallback: MeshBody | undefined
  let fallbackTol = 0
  const keepFallback = (s: MeshBody, tol: number) => {
    if (!fallback || s.triangles < fallback.triangles) {
      fallback?.delete()
      fallback = s
      fallbackTol = tol
    } else s.delete()
  }
  // Widen until it fits (a sphere of 20k triangles to 200 needs ~2% of its size).
  for (let i = 0; i < 6; i++) {
    const s = new MeshBody(m.m.simplify(hi))
    if (!sane(s)) {
      s.delete()
      break
    }
    if (s.triangles <= budget) {
      best = s
      bestTol = hi
      break
    }
    keepFallback(s, hi)
    lo = hi
    hi *= 2.5
  }
  if (!best) {
    // Between the last sane tolerance and the first that broke it, look for one that fits.
    for (let i = 0; i < 10 && hi > lo; i++) {
      const mid = (lo + hi) / 2
      const s = new MeshBody(m.m.simplify(mid))
      if (!sane(s)) {
        s.delete()
        hi = mid
      } else if (s.triangles <= budget) {
        best = s
        bestTol = mid
        hi = mid
        break
      } else {
        keepFallback(s, mid)
        lo = mid
      }
    }
  }
  if (!best) {
    // The simplest it gets keeping the shape: the caller says it is over budget.
    return fallback ? { body: fallback, tol: fallbackTol } : { body: m.clone(), tol: 0 }
  }
  fallback?.delete()
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2
    const s = new MeshBody(m.m.simplify(mid))
    if (sane(s) && s.triangles <= budget) {
      best.delete()
      best = s
      bestTol = mid
      hi = mid
    } else {
      s.delete()
      lo = mid
    }
  }
  return { body: best, tol: bestTol }
}
