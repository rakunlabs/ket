// Ket's own autorouter: grid A* with 8 directions on each copper layer,
// negotiated congestion (PathFinder) and an octilinear clean-up, so routes
// look like a person drew them: 0/45/90° only, tracks leave pads along
// their long side, few vias, power nets at their class width.
//
// The grid (0.1 mm by default) is for searching only: a cell is free for a
// net class when a track of that class's width centered there keeps its
// clearance to every pad, hole and edge of the board (obstacles inflated
// per class). Tracks the router lays are marked on the grid the same way,
// so later nets keep clear of them. The result is checked against the exact
// geometry by Ket's DRC afterwards.
//
// Cost terms follow Freerouting's and KiCad's published numbers: straight
// step 1, diagonal √2·1.02, 45° turn +2, 90° turn +8, U-turn and acute
// turns forbidden, via +60 (6 mm of track), a mild "hug" cost next to other
// nets' copper so tracks keep even spacing, and PathFinder's present and
// history congestion costs. Nets go widest first, then shortest.
//
// router-grid.ts builds the grid and obstacles, router-search.ts holds the
// A* and the per-net tree, router-output.ts turns paths into tracks; this
// file orders the nets and runs negotiation and rip-up.

import type { Pcb, Track, Via } from '../doc'
import type { ResolvedBoard } from './board'
import { type Conn, buildGrid } from './router-grid'
import { emitCopper } from './router-output'
import { makeSearch } from './router-search'

export interface RouterOptions {
  pitch?: number
  /** Nets to route (default every net with 2+ pins). */
  only?: Set<string>
  skip?: Set<string>
  /** Wall-clock budget, ms. */
  budget?: number
  iterations?: number
  /**
   * Filled pours (fillZones): a net with a pour is routed to it. Each pin takes the shortest way
   * to the fill (usually a short stub and a via) instead of a track to the other pins.
   */
  pours?: { net: string; layer: string; regions: { x: number; y: number }[][][] }[]
  /**
   * Global routing by rooms first (freeRouting's room/door graph): a direct line or one bend when free, else the
   * grid search inside the corridor of rooms; the full search when that fails. Default: on for grids of
   * ROOMS_CELLS and more (large boards), off below.
   */
  rooms?: boolean
  /** The numbers tracks and vias have in the document (get_copper), when pcb holds only some of them. */
  numbers?: { tracks: Map<Track, number>; vias: Map<Via, number> }
}

export interface RouterResult {
  tracks: Track[]
  vias: Via[]
  unrouted: string[]
  /** Pads left out of nets that are otherwise routed: net → REF.PIN. */
  partial: Map<string, string[]>
  /** Why a pad could not be reached: net → notes such as "U1.93 is walled in (0.4 mm² free) by 3V3, 1V8". */
  blocked: Map<string, string[]>
  iterations: number
}

export function routeBoard(pcb: Pcb, b: ResolvedBoard, opts: RouterOptions = {}): RouterResult {
  const grid = buildGrid(pcb, b, opts)
  const { started, budget, nets } = grid
  const { usage, zones, overused, path, hist, near, hv, routes, occupy, routeNet, conflicts, whyBlocked } = makeSearch(pcb, b, grid)

  // Order: nets on fine-pitch pads first (their escapes are the tightest),
  // then widest, then by bounding-box half perimeter (short first).
  const hp = (n: Conn) => {
    const xs2 = n.pads.map((p) => p.center.x)
    const ys2 = n.pads.map((p) => p.center.y)
    return Math.max(...xs2) - Math.min(...xs2) + Math.max(...ys2) - Math.min(...ys2)
  }
  const fine = (n: Conn) => n.pads.some((p) => b.pads.some((q) => q !== p && q.ref === p.ref && Math.hypot(q.center.x - p.center.x, q.center.y - p.center.y) < 0.8))
  const order = [...nets].sort((a, c) => Number(fine(c)) - Number(fine(a)) || c.cls.track - a.cls.track || hp(a) - hp(c))

  // Negotiated congestion: route everyone, raise the cost of shared cells, reroute the ones that share.
  let pres = 0.5
  const maxIter = opts.iterations ?? 30
  let iter = 0
  let failed = new Set<string>()
  let bestBad = Infinity
  let stale = 0
  let lastFailedOnly = false
  for (; iter < maxIter; iter++) {
    const prevFailed = failed
    failed = new Set()
    const reroute = iter === 0 ? order : order.filter((n) => conflicts(n))
    if ((globalThis as { RDBG?: boolean }).RDBG) console.log('round', iter, 'reroute', reroute.length, reroute.map((n) => n.net).join(','), 'ms', Date.now() - started)
    if (iter > 0 && !reroute.length) break
    // Rooms: only nets that found no route at all last round are left, and nothing else moved; another round
    // routes them the same way (their failure does not depend on congestion costs). Rip-up is next.
    const onlyFailed = iter > 0 && reroute.every((n) => prevFailed.has(n.net))
    if (grid.rooms && onlyFailed && lastFailedOnly) {
      failed = prevFailed
      break
    }
    lastFailedOnly = onlyFailed
    // No progress for a while: the rest is for rip-up.
    if (reroute.length < bestBad) {
      bestBad = reroute.length
      stale = 0
    } else if (++stale >= 6) break
    for (const n of reroute) {
      const old = routes.get(n.net)
      if (old) occupy(n, old, -1)
      const r = routeNet(n, pres)
      // Rooms: a net with a pad proven out of reach cannot be completed in this run. Its partial copper would push
      // complete nets around for many rounds, so it waits for the last pass, routed around the finished copper.
      if (r && grid.rooms && r.missed.length) {
        routes.delete(n.net)
        failed.add(n.net)
      } else if (r) {
        routes.set(n.net, r)
        occupy(n, r, 1)
      } else {
        routes.delete(n.net)
        failed.add(n.net)
      }
      if (Date.now() - started > budget) break
    }
    // History: every overused cell gets more expensive for the next round.
    for (let k = 0; k < usage.length; k++) if (path[k] && overused(k, path[k])) hist[k] += 1
    pres *= 1.6
    if (Date.now() - started > budget) break
  }

  // Nets still sharing cells after the last round are given up (left unrouted).
  for (const n of order) if (conflicts(n) && routes.has(n.net)) {
    occupy(n, routes.get(n.net)!, -1)
    routes.delete(n.net)
    failed.add(n.net)
  }

  // Rip-up and reroute: a net that failed goes first on a board without
  // the nets it would cross, then those nets are routed again around it.
  // Kept only if more nets end up routed.
  for (let pass = 0; pass < 3 && failed.size && Date.now() - started < budget; pass++) {
    const before = new Set(routes.keys())
    const saved = new Map(routes)
    const snapshot = { zones: zones.map((z) => ({ usage: z.usage.slice(), owner: z.owner.slice() })), path: path.slice(), near: near.slice(), hv: new Map([...hv].map(([u, z]) => [u, z.slice()])) }
    const restore = () => {
      for (const [k, r] of saved) routes.set(k, r)
      zones.forEach((z, i) => {
        z.usage.set(snapshot.zones[i].usage)
        z.owner.set(snapshot.zones[i].owner)
      })
      path.set(snapshot.path)
      near.set(snapshot.near)
      for (const [u, z] of snapshot.hv) hv.get(u)!.set(z)
    }
    for (const name of [...failed]) {
      const n = nets.find((x) => x.net === name)!
      // Free the board of everything, route this one, then the others in order.
      for (const [k, r] of routes) occupy(nets.find((x) => x.net === k)!, r, -1)
      routes.clear()
      const first = routeNet(n, 0)
      // Rooms: still short of a pad on a board without other nets' copper: that pad is walled in by fixed copper,
      // and rerouting everything else round this net cannot complete it.
      if (!first || (grid.rooms && first.missed.length)) {
        restore()
        continue
      }
      routes.set(n.net, first)
      occupy(n, first, 1)
      const left: string[] = []
      for (const m of order) {
        if (m === n || !before.has(m.net)) continue
        const r = routeNet(m, 1e6)
        if (r) {
          routes.set(m.net, r)
          occupy(m, r, 1)
          if (conflicts(m)) {
            occupy(m, r, -1)
            routes.delete(m.net)
            left.push(m.net)
          }
        } else left.push(m.net)
      }
      if (routes.size > saved.size) {
        failed.delete(n.net)
        for (const l of left) failed.add(l)
        break
      }
      // Worse: put everything back.
      for (const [k, r] of routes) occupy(nets.find((x) => x.net === k)!, r, -1)
      routes.clear()
      restore()
    }
    if (routes.size <= saved.size) break
  }

  // Last: a net that still failed is routed as far as it goes around the
  // finished copper, so most of its pins connect and the report names the
  // few that do not (instead of the whole net staying unrouted).
  for (const n of order) {
    if (!failed.has(n.net) || Date.now() - started > budget) continue
    const r = routeNet(n, 1e6, true)
    if (!r) continue
    routes.set(n.net, r)
    occupy(n, r, 1)
    if (conflicts(n)) {
      occupy(n, r, -1)
      routes.delete(n.net)
      continue
    }
    failed.delete(n.net)
  }
  const partial = new Map<string, string[]>()
  for (const [k, r] of routes) if (r.missed.length) partial.set(k, r.missed)

  const { tracks, vias } = emitCopper(grid, order, routes)
  // Partial nets remain unrouted for every existing caller (pair routing,
  // interactive legs, exports). Copper being present is not completeness.
  const unrouted = order.filter((n) => !routes.has(n.net) || partial.has(n.net)).map((n) => n.net)
  const blockedNotes = new Map([...whyBlocked].filter(([k]) => unrouted.includes(k)))
  return { tracks, vias, unrouted, partial, blocked: blockedNotes, iterations: iter }
}
