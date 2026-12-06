// The autorouter's search grid (see router.ts): the board's cells at the
// grid pitch, the obstacles inflated per net class and layer, escape
// corridors out of fine-pitch pads and the cells of each net's pour.

import { fabRules } from './drc'
import { type Pcb, copperLayersOf, viaLayers } from '../doc'
import type { NetClass } from '../doc'
import type { ResolvedBoard } from './board'
import { DEFAULT_CLASS } from './board'
import type { WorldPad } from './geometry'
import { type XY, distPointSegXY, distPolyXY, insideXY } from './geom2d'
import type { RouterOptions } from './router'
import { carriesOn, routingClass, voltageGap } from './current'

// Directions: 0 E, 1 NE, 2 N, 3 NW, 4 W, 5 SW, 6 S, 7 SE.
export const DX = [1, 1, 0, -1, -1, -1, 0, 1]
export const DY = [0, 1, 1, 1, 0, -1, -1, -1]
export const STEP = [1, Math.SQRT2 * 1.02, 1, Math.SQRT2 * 1.02, 1, Math.SQRT2 * 1.02, 1, Math.SQRT2 * 1.02]
/** Cost of turning by k·45° (index = k, 0..4). */
export const TURN = [0, 2, 8, Infinity, Infinity]
// About 6 mm of track: a via is worth it only for a real detour.
export const VIA = 60
/** JLCPCB drill to drill, mm (edge to edge). */
export const HOLE_TO_HOLE = 0.5 + 0.02
/** Copper to an unplated hole, mm (as pours and DRC keep it). */
export const HOLE_TO_COPPER = 0.25 + 0.01
export const NO_DIR = 8
/** Grid size (cells × layers) from which the router uses rooms by default: about a 70 × 70 mm two-layer board at 0.1 mm. */
export const ROOMS_CELLS = 1_000_000

export interface Conn {
  net: string
  cls: NetClass
  pads: WorldPad[]
}

/** One net's route: per layer, the grid cells it occupies, plus vias and polylines. */
export interface NetRoute {
  cells: Map<number, number[]>
  paths: { layer: number; pts: XY[]; w: number }[]
  vias: XY[]
  /** Pads no path reached (REF.PIN); the rest of the net is routed. */
  missed: string[]
}

export type Obs = { layers: Set<number>; net: number; dist: (x: number, y: number) => number; box: [number, number, number, number]; clr?: number; id?: string; volt?: number }

// Pad entry: a pad's long axis gives its preferred exit directions.
export const padDirs = (p: WorldPad): number[] => {
  const o = p.outline
  if (o.length < 4 || o.length > 4) return [0, 2, 4, 6]
  const e1 = Math.hypot(o[1].x - o[0].x, o[1].y - o[0].y)
  const e2 = Math.hypot(o[2].x - o[1].x, o[2].y - o[1].y)
  const a = e1 >= e2 ? Math.atan2(o[1].y - o[0].y, o[1].x - o[0].x) : Math.atan2(o[2].y - o[1].y, o[2].x - o[1].x)
  if (Math.abs(e1 - e2) < 0.05) return [0, 2, 4, 6]
  const d = ((Math.round((a * 4) / Math.PI) % 8) + 8) % 8
  return [d, (d + 4) % 8]
}

/** Everything the search needs about the board, computed once per run. */
export function buildGrid(pcb: Pcb, b: ResolvedBoard, opts: RouterOptions) {
  const started = Date.now()
  // Via hole to via hole as the board's fab rules allow (part pin holes keep the standard HOLE_TO_HOLE).
  const VIA_TO_VIA = fabRules(pcb).holeToHole + 0.02
  const budget = opts.budget ?? 60_000
  const expired = () => Date.now() - started >= budget
  const pitch = opts.pitch ?? 0.1
  const layerNames = copperLayersOf(b.layers)
  const L = layerNames.length
  const def = b.classes.get('default') ?? DEFAULT_CLASS
  const xs = b.outline.map((p) => p.x)
  const ys = b.outline.map((p) => p.y)
  // Fine-pitch pads leave room for a track only along their centre line:
  // shift the grid so as many pad centres as possible sit on it (weighted by
  // how narrow the pad is).
  const fit = (vals: { v: number; w: number }[], base: number) => {
    let best = 0
    let bestScore = -1
    for (let k = 0; k < 20; k++) {
      const off = (k / 20) * pitch
      let score = 0
      for (const { v, w } of vals) {
        const r = (((v - base - off) % pitch) + pitch) % pitch
        if (Math.min(r, pitch - r) < pitch * 0.06) score += w
      }
      if (score > bestScore) {
        bestScore = score
        best = off
      }
    }
    return best
  }
  const narrow = (p: WorldPad) => {
    const px = p.outline.map((q) => q.x)
    const py = p.outline.map((q) => q.y)
    return 1 / Math.max(0.1, Math.min(Math.max(...px) - Math.min(...px), Math.max(...py) - Math.min(...py)))
  }
  const routedPads = b.pads.filter((p) => p.net)
  const x0 = Math.min(...xs) + fit(routedPads.map((p) => ({ v: p.center.x, w: narrow(p) })), Math.min(...xs)) - pitch
  const y0 = Math.min(...ys) + fit(routedPads.map((p) => ({ v: p.center.y, w: narrow(p) })), Math.min(...ys)) - pitch
  const W = Math.ceil((Math.max(...xs) - x0) / pitch) + 2
  const H = Math.ceil((Math.max(...ys) - y0) / pitch) + 2
  const N = W * H
  const cx = (i: number) => x0 + (i % W) * pitch
  const cy = (i: number) => y0 + Math.floor(i / W) * pitch
  const cellOf = (x: number, y: number) => Math.round((y - y0) / pitch) * W + Math.round((x - x0) / pitch)

  // Nets to route. A class with a current routes at least at its IPC-2221 width (one object per class: the grids are keyed by it).
  const routing = new Map<NetClass, NetClass>()
  const routeCls = (c: NetClass) => routing.get(c) ?? (routing.set(c, routingClass(b, c)), routing.get(c)!)
  const nets: Conn[] = []
  for (const n of pcb.nets) {
    if (opts.skip?.has(n.name) || (opts.only && !opts.only.has(n.name))) continue
    const pads = b.pads.filter((p) => p.net === n.name)
    if (pads.length < 2) continue
    nets.push({ net: n.name, cls: routeCls(b.netClass.get(n.name) ?? def), pads })
  }
  const classes = [...new Set(nets.map((n) => n.cls))]
  const netId = new Map<string, number>()
  pcb.nets.forEach((n, i) => netId.set(n.name, i + 1))

  // Static obstacles per class and layer: 0 free, else owner net id + 1 (65535 = no net / edge).
  // A cell is blocked for class c if a track of width w_c centred there would
  // come within clearance of a pad, hole, existing track or via, or the edge.
  const EDGE = 65535
  const blocked = new Map<NetClass, Uint16Array>()
  const edges: [number, number, number, number][] = []
  for (const poly of [b.outline, ...b.cutouts]) for (let i = 0; i < poly.length; i++) edges.push([poly[i].x, poly[i].y, poly[(i + 1) % poly.length].x, poly[(i + 1) % poly.length].y])
  const onBoard = (x: number, y: number) => insideXY(x, y, b.outline) && !b.cutouts.some((c) => insideXY(x, y, c))
  const obstacles: Obs[] = []
  const li = (name: string) => layerNames.indexOf(name as never)
  // Copper of a net keeps its own class clearance too (DRC takes the larger of the two).
  const clrOf = (net?: string) => (net ? b.netClass.get(net)?.clearance : undefined)
  // Copper's voltage (class voltage, 0 V for nets without one and pads of no net): pairs of different
  // voltage keep the IPC-2221 spacing as DRC hv_clearance measures it. Holes and keep-outs have none.
  const voltOf = (net?: string) => (net ? b.netClass.get(net)?.voltage ?? 0 : 0)
  const anyVolt = [...b.classes.values()].some((c) => c.voltage)
  /** Extra spacing between a class and copper of voltage v on layer l (0 when neither has one). */
  const hvGap = (c: NetClass, v: number | undefined, l: number) => (anyVolt && v !== undefined ? voltageGap(c.voltage, v, layerNames[l], b.coated) : 0)
  for (const p of b.pads) {
    const px = p.outline.map((q) => q.x)
    const py = p.outline.map((q) => q.y)
    obstacles.push({ layers: new Set(p.layers.map(li).filter((x) => x >= 0)), net: p.net ? netId.get(p.net) ?? 0 : 0, dist: (x, y) => distPolyXY(x, y, p.outline), box: [Math.min(...px), Math.min(...py), Math.max(...px), Math.max(...py)], clr: clrOf(p.net), id: `${p.ref}.${p.pin}${p.net ? ` (${p.net})` : ''}`, volt: voltOf(p.net) })
  }
  const all = new Set(layerNames.map((_, i) => i))
  // Unplated holes keep the fab's hole-to-copper distance (JLCPCB 0.25 mm), more than most class clearances:
  // the distance is shortened by the difference to the smallest class clearance, so every class keeps at least that.
  const holeExtra = Math.max(0, HOLE_TO_COPPER - Math.min(...classes.map((c) => c.clearance)))
  for (const h of b.holes) obstacles.push({ layers: all, net: 0, dist: (x, y) => Math.max(0, Math.hypot(x - h.at.x, y - h.at.y) - h.d / 2 - holeExtra), box: [h.at.x - h.d / 2 - holeExtra, h.at.y - h.d / 2 - holeExtra, h.at.x + h.d / 2 + holeExtra, h.at.y + h.d / 2 + holeExtra], id: `the hole at [${h.at.x.toFixed(2)}, ${h.at.y.toFixed(2)}]` })
  for (const p of b.pads) if (p.drill) {
    const [a, c] = p.drillSlot ?? [p.center, p.center], r = p.drill / 2 + (p.drillPlated === false ? holeExtra : 0)
    obstacles.push({ layers: all, net: p.drillPlated !== false && p.net ? netId.get(p.net) ?? 0 : 0, dist: (x, y) => Math.max(0, distPointSegXY(x, y, a.x, a.y, c.x, c.y) - r), box: [Math.min(a.x, c.x) - r, Math.min(a.y, c.y) - r, Math.max(a.x, c.x) + r, Math.max(a.y, c.y) + r], ...(p.drillPlated !== false ? { volt: voltOf(p.net) } : {}) })
  }
  // Keep-outs that forbid tracks: copper of no net, so no track of any net comes within clearance.
  for (const k of b.keepouts) {
    if (!k.forbid.has('tracks')) continue
    const kx = k.polygon.map((q) => q.x)
    const ky = k.polygon.map((q) => q.y)
    obstacles.push({ layers: new Set(k.layers.map(li).filter((x) => x >= 0)), net: 0, dist: (x, y) => distPolyXY(x, y, k.polygon), box: [Math.min(...kx), Math.min(...ky), Math.max(...kx), Math.max(...ky)], id: `keepout ${k.name}` })
  }
  const viaKeepouts = b.keepouts.filter((k) => k.forbid.has('vias'))
  const routedNets = new Set(nets.map((n) => n.net))
  for (const [ti, t] of pcb.tracks.entries()) {
    if (routedNets.has(t.net)) continue
    for (let i = 1; i < t.points.length; i++) {
      const [ax, ay] = t.points[i - 1]
      const [bx, by] = t.points[i]
      const r = t.width / 2
      obstacles.push({ layers: new Set([li(t.layer)]), net: netId.get(t.net) ?? 0, dist: (x, y) => Math.max(0, distPointSegXY(x, y, ax, ay, bx, by) - r), box: [Math.min(ax, bx) - r, Math.min(ay, by) - r, Math.max(ax, bx) + r, Math.max(ay, by) + r], clr: clrOf(t.net), id: `track ${opts.numbers?.tracks.get(t) ?? ti + 1} (${t.net}, ${t.layer})`, volt: voltOf(t.net) })
    }
  }
  for (const [vi, v] of pcb.vias.entries()) {
    if (routedNets.has(v.net)) continue
    // A blind or buried via is copper only on its span: tracks may cross it on the other layers.
    obstacles.push({ layers: v.span ? new Set(viaLayers(v, b.layers).map(li)) : all, net: netId.get(v.net) ?? 0, dist: (x, y) => Math.max(0, Math.hypot(x - v.at[0], y - v.at[1]) - v.diameter / 2), box: [v.at[0] - v.diameter / 2, v.at[1] - v.diameter / 2, v.at[0] + v.diameter / 2, v.at[1] + v.diameter / 2], clr: clrOf(v.net), id: `via ${opts.numbers?.vias.get(v) ?? vi + 1} (${v.net})`, volt: voltOf(v.net) })
  }
  const edgeGap = Math.max(0.3, def.clearance)
  // Cells off the board (even-odd scanline per row, the same test as insideXY) or within reach of an edge
  // (each edge marks only the cells of its own band): the same cells as testing every cell against every edge.
  const offBoard = new Uint8Array(N)
  for (let j = 0; j < H; j++) {
    const y = y0 + j * pitch
    for (const [pi, poly] of [b.outline, ...b.cutouts].entries()) {
      const xs: number[] = []
      for (let a = 0, c = poly.length - 1; a < poly.length; c = a++) {
        const p = poly[a]
        const q = poly[c]
        if (p.y > y !== q.y > y) xs.push(((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x)
      }
      xs.sort((u, v) => u - v)
      for (let i = 0; i < W; i++) {
        const x = x0 + i * pitch
        let n = 0
        for (const xi of xs) if (x < xi) n++
        const inside = (n & 1) === 1
        // Off the outline, or inside a cutout.
        if (pi === 0 ? !inside : inside) offBoard[j * W + i] = 1
      }
    }
  }
  const edgeMasks = new Map<number, Uint8Array>()
  const edgeMask = (half: number) => {
    let m = edgeMasks.get(half)
    if (m) return m
    m = offBoard.slice()
    const reach = half + edgeGap
    for (const [ax, ay, bx, by] of edges) {
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / pitch) - 1)
      const i1 = Math.min(W - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / pitch) + 1)
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - reach - y0) / pitch) - 1)
      const j1 = Math.min(H - 1, Math.ceil((Math.max(ay, by) + reach - y0) / pitch) + 1)
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const cell = j * W + i
          if (!m[cell] && distPointSegXY(cx(cell), cy(cell), ax, ay, bx, by) < reach) m[cell] = 1
        }
    }
    edgeMasks.set(half, m)
    return m
  }
  for (const c of classes) {
    const g = new Uint16Array(N * L)
    const half = c.track / 2
    const em = edgeMask(half)
    for (let i = 0; i < N; i++) if (em[i]) for (let l = 0; l < L; l++) g[l * N + i] = EDGE
    for (const o of obstacles) {
      const base = half + Math.max(c.clearance, o.clr ?? 0)
      // Per layer when voltages differ (the spacing column depends on the layer); else one reach for all.
      const lr = new Map([...o.layers].map((l) => [l, Math.max(base, half + hvGap(c, o.volt, l))]))
      const reach = Math.max(base, ...lr.values())
      const [bx0, by0, bx1, by1] = o.box
      const i0 = Math.max(0, Math.floor((bx0 - reach - x0) / pitch))
      const i1 = Math.min(W - 1, Math.ceil((bx1 + reach - x0) / pitch))
      const j0 = Math.max(0, Math.floor((by0 - reach - y0) / pitch))
      const j1 = Math.min(H - 1, Math.ceil((by1 + reach - y0) / pitch))
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const cell = j * W + i
          const d = o.dist(cx(cell), cy(cell))
          // A net's own copper: free for it (marked with its id), blocked for others.
          if (d >= reach) continue
          for (const l of o.layers) {
            if (d >= lr.get(l)!) continue
            const k = l * N + cell
            if (g[k] === EDGE) continue
            g[k] = o.net && (g[k] === 0 || g[k] === o.net) ? o.net : EDGE
          }
        }
    }
    // A class with a current stays off layers where its width does not carry it (thin inner copper).
    if (c.current) for (let l = 0; l < L; l++) if (!carriesOn(b, c, layerNames[l])) g.fill(EDGE, l * N, (l + 1) * N)
    blocked.set(c, g)
  }
  // Inside a pad's own copper is always its net's: the clearance zones of
  // neighbouring fine-pitch pads must not close it (the track starts there).
  for (const g2 of blocked.values()) {
    for (const p of b.pads) {
      if (!p.net) continue
      const id = netId.get(p.net) ?? 0
      const px = p.outline.map((q) => q.x)
      const py = p.outline.map((q) => q.y)
      const i0 = Math.max(0, Math.floor((Math.min(...px) - x0) / pitch))
      const i1 = Math.min(W - 1, Math.ceil((Math.max(...px) - x0) / pitch))
      const j0 = Math.max(0, Math.floor((Math.min(...py) - y0) / pitch))
      const j1 = Math.min(H - 1, Math.ceil((Math.max(...py) - y0) / pitch))
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const cell = j * W + i
          if (!insideXY(cx(cell), cy(cell), p.outline)) continue
          for (const l of p.layers.map(li)) if (l >= 0) g2[l * N + cell] = id
        }
    }
  }
  // Escape corridors: from each fine-pitch pad, straight out along its long
  // axis, the cells where a track of the default width keeps clearance from
  // everything of other nets (exact check). Wide nets neck down there.
  for (const p of b.pads) {
    if (!p.net) continue
    const id = netId.get(p.net) ?? 0
    const cls = b.netClass.get(p.net) ?? def
    const w = Math.min(cls.track, def.track)
    const dirs = padDirs(p)
    if (dirs.length !== 2) continue
    for (const d of dirs) {
      for (let s = 0; s < 40; s++) {
        const x = p.center.x + DX[d] * s * pitch
        const y = p.center.y + DY[d] * s * pitch
        const cell = cellOf(x, y)
        if (cell < 0 || cell >= N) break
        // Checked at the exact pad axis (the track will be snapped onto it),
        // with a little tolerance for the grid offset.
        const ok = obstacles.every((o) => o.net === id || o.dist(x, y) >= w / 2 + Math.max(cls.clearance, o.clr ?? 0, ...p.layers.map((l) => (li(l) >= 0 ? hvGap(cls, o.volt, li(l)) : 0)))) && onBoard(x, y) && edges.every(([ax, ay, bx, by]) => distPointSegXY(x, y, ax, ay, bx, by) >= w / 2 + edgeGap)
        if (!ok) break
        let opened = false
        for (const g2 of blocked.values())
          for (const l of p.layers.map(li)) {
            if (l < 0) continue
            const k = l * N + cell
            if (g2[k] === EDGE) {
              g2[k] = id
              opened = true
            }
          }
        // Out of the crowd (past the pad and the cells are free anyway): stop.
        if (!opened && !insideXY(x, y, p.outline) && s > 2) break
      }
    }
  }

  // Pour cells per net: where a track or via of the net lands in its own fill. Every other cell is
  // enough to find the nearest one; the cell must be free for the net's class on that layer.
  const pourCells = new Map<string, { cell: number; layer: number }[]>()
  for (const z of opts.pours ?? []) {
    const n = nets.find((x) => x.net === z.net)
    const l = li(z.layer)
    if (!n || l < 0) continue
    const id = netId.get(n.net)!
    const blk = blocked.get(n.cls)!
    const cells = pourCells.get(n.net) ?? []
    for (const reg of z.regions) {
      const rx = reg[0].map((q) => q.x)
      const ry = reg[0].map((q) => q.y)
      const i0 = Math.max(0, Math.ceil((Math.min(...rx) - x0) / pitch))
      const i1 = Math.min(W - 1, Math.floor((Math.max(...rx) - x0) / pitch))
      const j0 = Math.max(0, Math.ceil((Math.min(...ry) - y0) / pitch))
      const j1 = Math.min(H - 1, Math.floor((Math.max(...ry) - y0) / pitch))
      for (let j = j0; j <= j1; j += 2)
        for (let i = i0; i <= i1; i += 2) {
          const cell = j * W + i
          const v = blk[l * N + cell]
          if (v !== 0 && v !== id) continue
          const x = cx(cell)
          const y = cy(cell)
          if (!insideXY(x, y, reg[0]) || reg.slice(1).some((h) => insideXY(x, y, h))) continue
          cells.push({ cell, layer: l })
        }
    }
    if (cells.length) pourCells.set(n.net, cells)
  }

  // Rooms (global routing first) by default on large grids, where the full grid search takes minutes; small boards
  // keep the plain search, which finds slightly shorter routes there and is fast enough.
  const rooms = opts.rooms ?? N * L >= ROOMS_CELLS
  return { rooms, hvGap, voltOf, anyVolt, routeCls, started, VIA_TO_VIA, budget, expired, pitch, layerNames, L, def, x0, y0, W, H, N, cx, cy, cellOf, nets, classes, netId, EDGE, blocked, edges, onBoard, obstacles, li, clrOf, all, holeExtra, viaKeepouts, routedNets, edgeGap, pourCells }
}

export type Grid = ReturnType<typeof buildGrid>
