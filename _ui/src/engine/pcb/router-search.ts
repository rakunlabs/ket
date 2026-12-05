// The autorouter's search (see router.ts): occupancy of routed nets, A* over
// the grid with turn, via and congestion costs, a flood fill that proves a
// pad unreachable before A* spends its budget, the reasons a pad is walled
// in, via placement and growing one net's tree pad by pad.

import { type Pcb } from '../doc'
import type { NetClass } from '../doc'
import type { ResolvedBoard } from './board'
import type { WorldPad } from './geometry'
import { type XY, distPointSegXY, distPolyXY } from './geom2d'
import { type Conn, type Grid, type NetRoute, DX, DY, HOLE_TO_HOLE, NO_DIR, STEP, TURN, VIA, padDirs } from './router-grid'

/** Binary min-heap of state ids keyed by f. */
class Heap {
  private ids: Int32Array
  private keys: Float64Array
  size = 0
  constructor(cap: number) {
    this.ids = new Int32Array(cap)
    this.keys = new Float64Array(cap)
  }
  push(id: number, key: number) {
    if (this.size === this.ids.length) {
      const ids = new Int32Array(this.ids.length * 2)
      ids.set(this.ids)
      this.ids = ids
      const keys = new Float64Array(this.keys.length * 2)
      keys.set(this.keys)
      this.keys = keys
    }
    let i = this.size++
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.keys[p] <= key) break
      this.ids[i] = this.ids[p]
      this.keys[i] = this.keys[p]
      i = p
    }
    this.ids[i] = id
    this.keys[i] = key
  }
  pop(): number {
    const top = this.ids[0]
    const id = this.ids[--this.size]
    const key = this.keys[this.size]
    let i = 0
    for (;;) {
      let c = 2 * i + 1
      if (c >= this.size) break
      if (c + 1 < this.size && this.keys[c + 1] < this.keys[c]) c++
      if (this.keys[c] >= key) break
      this.ids[i] = this.ids[c]
      this.keys[i] = this.keys[c]
      i = c
    }
    this.ids[i] = id
    this.keys[i] = key
    return top
  }
}

/** The search state of one run and the operations on it. */
export function makeSearch(pcb: Pcb, b: ResolvedBoard, grid: Grid) {
  const { hvGap, anyVolt, VIA_TO_VIA, expired, pitch, L, x0, y0, W, H, N, cx, cy, cellOf, classes, netId, blocked, edges, onBoard, obstacles, li, viaKeepouts, routedNets, edgeGap, pourCells } = grid
  // Dynamic occupancy by routed tracks. usage: how many nets' keep-out
  // zones (track half width + clearance + the widest track's half width
  // around each path cell) cover a cell; owner: the last of them. A path
  // cell inside another net's zone is a conflict.
  const usage = new Uint8Array(N * L)
  const owner = new Uint16Array(N * L)
  // Path cells only (the track centre line), per layer: the net id, 0 free.
  const path = new Uint16Array(N * L)
  const hist = new Float32Array(N * L)
  // Cells near copper of another net: the "hug" cost keeps even spacing.
  const near = new Uint16Array(N * L)

  const routes = new Map<string, NetRoute>()
  const state = (cell: number, layer: number, dir: number) => (layer * N + cell) * 9 + dir
  const S = N * L * 9
  const g = new Float32Array(S)
  const parent = new Int32Array(S)
  const stamp = new Uint32Array(S)
  let epoch = 0

  /** Cells (per layer) a track of class c centred on path cells covers: its own width plus clearance. */
  const footprint = (c: NetClass) => {
    const r = c.track / 2 + c.clearance + Math.max(...classes.map((x) => x.track)) / 2
    const k = Math.ceil(r / pitch)
    const offs: number[] = []
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) if (Math.hypot(di, dj) * pitch < r) offs.push(dj * W + di)
    return offs
  }
  const fp = new Map(classes.map((c) => [c, footprint(c)]))

  // Voltage spacing between routed nets (IPC-2221, only when a class gives a voltage): per voltage u of a routed
  // class, hv.get(u) counts the routed nets of another voltage whose spacing zone covers a cell. A net of voltage u
  // treats those cells like another net's keep-out zone (cost, conflict, no via). The zone's radius is the track
  // half width + the pair's spacing + the widest track's half width, per layer (the column depends on it).
  const volts = anyVolt ? [...new Set([0, ...classes.map((c) => c.voltage ?? 0)])] : []
  const hv = new Map(volts.map((u) => [u, new Uint8Array(N * L)]))
  const maxTrack = Math.max(...classes.map((x) => x.track))
  const ring = (r: number) => {
    const k = Math.ceil(r / pitch)
    const offs: number[] = []
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) if (Math.hypot(di, dj) * pitch < r) offs.push(dj * W + di)
    return offs
  }
  const hvRings = new Map<string, number[]>()
  const hvRing = (c: NetClass, u: number, l: number, radius: number) => {
    const key = `${c.name}|${c.track}|${radius}|${u}|${l}`
    let offs = hvRings.get(key)
    if (!offs) hvRings.set(key, (offs = ring(radius + Math.max(c.clearance, hvGap(c, u, l)) + maxTrack / 2)))
    return offs
  }
  const hvMark = (net: Conn, r: NetRoute, sign: 1 | -1) => {
    const v = net.cls.voltage ?? 0
    for (const u of volts) {
      if (u === v) continue
      const zone = hv.get(u)!
      for (let l = 0; l < L; l++) {
        const seen = new Set<number>()
        const mark = (c: number, offs: number[]) => {
          for (const o of offs) {
            const n2 = c + o
            if (n2 < 0 || n2 >= N || seen.has(n2)) continue
            seen.add(n2)
            const k = l * N + n2
            zone[k] = Math.max(0, zone[k] + sign)
          }
        }
        const vOffs = hvRing(net.cls, u, l, net.cls.via_diameter / 2)
        for (const [vx, vy] of r.vias) mark(cellOf(vx, vy), vOffs)
        const tOffs = hvRing(net.cls, u, l, net.cls.track / 2)
        for (const c of r.cells.get(l) ?? []) mark(c, tOffs)
      }
    }
  }
  /** Cell k is within the voltage spacing of routed copper of another voltage than the net's. */
  const hvHit = (net: Conn, k: number) => anyVolt && hv.get(net.cls.voltage ?? 0)![k] > 0

  const occupy = (net: Conn, r: NetRoute, sign: 1 | -1) => {
    if (anyVolt) hvMark(net, r, sign)
    const id = netId.get(net.net)!
    const offs = fp.get(net.cls)!
    const seen = new Set<number>()
    // A via keeps others away on every layer, by its own (wider) radius.
    const vr = net.cls.via_diameter / 2 + net.cls.clearance + Math.max(...classes.map((x) => x.track)) / 2
    const vk = Math.ceil(vr / pitch)
    for (const [vx, vy] of r.vias) {
      const c = cellOf(vx, vy)
      for (let dj = -vk; dj <= vk; dj++)
        for (let di = -vk; di <= vk; di++) {
          if (Math.hypot(di, dj) * pitch >= vr) continue
          const n2 = c + dj * W + di
          if (n2 < 0 || n2 >= N) continue
          for (let l = 0; l < L; l++) {
            const k = l * N + n2
            if (seen.has(k)) continue
            seen.add(k)
            usage[k] = Math.max(0, usage[k] + sign)
            if (sign > 0) owner[k] = id
          }
        }
    }
    for (const [layer, cells] of r.cells) {
      for (const c of cells) {
        const pk = layer * N + c
        if (sign > 0) path[pk] = id
        else if (path[pk] === id) path[pk] = 0
        for (const o of offs) {
          const k = layer * N + c + o
          if (c + o < 0 || c + o >= N || seen.has(k)) continue
          seen.add(k)
          usage[k] = Math.max(0, usage[k] + sign)
          if (sign > 0) owner[k] = id
        }
        // A ring further out for the hug cost.
        for (let dj = -4; dj <= 4; dj++)
          for (let di = -4; di <= 4; di++) {
            const n2 = c + dj * W + di
            if (n2 < 0 || n2 >= N) continue
            const k = layer * N + n2
            near[k] = Math.max(0, near[k] + sign)
          }
      }
    }
  }

  /**
   * A* from the net's existing copper (sources) to one pad (target cells).
   * pres: present-congestion factor. Returns the path as states, or undefined.
   */
  const search = (net: Conn, sources: { cell: number; layer: number; dir: number }[], target: WorldPad, pres: number, box: [number, number, number, number]): number[] | undefined => {
    epoch++
    const id = netId.get(net.net)!
    const blk = blocked.get(net.cls)!
    const tCells = new Set<number>()
    const tLayers = target.layers.map(li).filter((x) => x >= 0)
    const tc = cellOf(target.center.x, target.center.y)
    tCells.add(tc)
    const tx = tc % W
    const ty = Math.floor(tc / W)
    const exits = padDirs(target)
    const heap = new Heap(1 << 16)
    const h = (cell: number, layer: number) => {
      const dx = Math.abs((cell % W) - tx)
      const dy = Math.abs(Math.floor(cell / W) - ty)
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy) + (tLayers.includes(layer) ? 0 : VIA)
    }
    for (const s of sources) {
      const st = state(s.cell, s.layer, s.dir)
      stamp[st] = epoch
      g[st] = 0
      parent[st] = -1
      heap.push(st, h(s.cell, s.layer))
    }
    const [bx0, by0, bx1, by1] = box
    let pops = 0
    while (heap.size) {
      const st = heap.pop()
      if (++pops > 4_000_000) return undefined
      if ((pops & 1023) === 0 && expired()) return undefined
      const dir = st % 9
      const lc = (st - dir) / 9
      const layer = Math.floor(lc / N)
      const cell = lc - layer * N
      const gc = g[st]
      if (tCells.has(cell) && tLayers.includes(layer)) {
        // Arriving into a pad off its long axis costs: re-check on the way in.
        const path: number[] = []
        for (let s = st; s !== -1; s = parent[s]) path.push(s)
        return path.reverse()
      }
      const i = cell % W
      const j = (cell - i) / W
      for (let d = 0; d < 8; d++) {
        let turn = 0
        if (dir !== NO_DIR) {
          const k = Math.min((d - dir + 8) % 8, (dir - d + 8) % 8)
          turn = TURN[k]
          if (turn === Infinity) continue
        }
        const ni = i + DX[d]
        const nj = j + DY[d]
        if (ni < bx0 || ni > bx1 || nj < by0 || nj > by1) continue
        const nc = nj * W + ni
        const k = layer * N + nc
        const bv = blk[k]
        if (bv !== 0 && bv !== id) continue
        // Diagonal moves must not cut a blocked corner.
        if (d & 1) {
          const k1 = layer * N + j * W + ni
          const k2 = layer * N + nj * W + i
          if ((blk[k1] !== 0 && blk[k1] !== id) || (blk[k2] !== 0 && blk[k2] !== id)) continue
        }
        let cost = STEP[d] + turn
        // Leaving or entering a pad sideways (off its long axis).
        if (dir === NO_DIR && sources.length && !sourceDirs(cell, layer).includes(d)) cost += 10
        if (tCells.has(nc) && !exits.includes((d + 4) % 8)) cost += 10
        // Inside another net's keep-out zone (usage counts zones; ours is not there while we route).
        const other = usage[k] > 0
        if (other) cost += (1 + hist[k]) * pres * usage[k] * 4
        else if (hvHit(net, k)) cost += (1 + hist[k]) * pres * 4
        else cost += hist[k] * 0.5
        if (near[k] && owner[k] !== id) cost += 0.3
        const ns = state(nc, layer, d)
        const ng = gc + cost
        if (stamp[ns] !== epoch || ng < g[ns]) {
          stamp[ns] = epoch
          g[ns] = ng
          parent[ns] = st
          heap.push(ns, ng + h(nc, layer) * 1.0001)
        }
      }
      // Via to the other layers (not on a pad of another net, which blk covers).
      if (L > 1 && dir !== NO_DIR) {
        for (let nl = 0; nl < L; nl++) {
          if (nl === layer) continue
          const k = nl * N + cell
          const bv = blk[k]
          if (bv !== 0 && bv !== id) continue
          if (!viaFits(net, cell, id)) continue
          const ns = state(cell, nl, NO_DIR)
          const ng = gc + VIA * (L === 4 && Math.abs(nl - layer) > 1 ? 1.2 : 1)
          if (stamp[ns] !== epoch || ng < g[ns]) {
            stamp[ns] = epoch
            g[ns] = ng
            parent[ns] = st
            heap.push(ns, ng + h(cell, nl) * 1.0001)
          }
        }
      }
    }
    return undefined
  }

  // Where each pad lets a track leave, for the start states.
  const padExit = new Map<number, number[]>()
  const sourceDirs = (cell: number, layer: number) => padExit.get(layer * N + cell) ?? [0, 1, 2, 3, 4, 5, 6, 7]

  // Flood fill over free cells and vias, without costs or turn rules: when
  // even this cannot reach the target, A* would only exhaust its budget
  // (seconds on a large board) before giving up.
  const seen = new Uint32Array(N * L)
  const queue = new Int32Array(N * L)
  const floodParent = new Int32Array(N * L)
  /** Bounding box [x0, y0, x1, y1] in cells of the path the last successful flood found. */
  let floodBox: [number, number, number, number] | undefined
  let seenEpoch = 0
  const reachable = (net: Conn, sources: { cell: number; layer: number }[], target: WorldPad): boolean | undefined => {
    const id = netId.get(net.net)!
    const blk = blocked.get(net.cls)!
    const tc = cellOf(target.center.x, target.center.y)
    const tLayers = new Set(target.layers.map(li).filter((x) => x >= 0))
    seenEpoch++
    let head = 0
    let tail = 0
    floodBox = undefined
    for (const s of sources) {
      const k = s.layer * N + s.cell
      if (seen[k] === seenEpoch) continue
      seen[k] = seenEpoch
      floodParent[k] = -1
      queue[tail++] = k
    }
    const free = (k: number) => blk[k] === 0 || blk[k] === id
    while (head < tail) {
      if ((head & 1023) === 0 && expired()) return undefined
      const k = queue[head++]
      const layer = Math.floor(k / N)
      const cell = k - layer * N
      if (cell === tc && tLayers.has(layer)) {
        let box: [number, number, number, number] = [W, H, 0, 0]
        for (let kk = k; kk >= 0; kk = floodParent[kk]) {
          const c = kk % N
          const ci = c % W
          const cj = (c - ci) / W
          box = [Math.min(box[0], ci), Math.min(box[1], cj), Math.max(box[2], ci), Math.max(box[3], cj)]
        }
        floodBox = box
        return true
      }
      const i = cell % W
      const j = (cell - i) / W
      for (let d = 0; d < 8; d++) {
        const ni = i + DX[d]
        const nj = j + DY[d]
        if (ni < 0 || ni >= W || nj < 0 || nj >= H) continue
        const nk = layer * N + nj * W + ni
        if (seen[nk] === seenEpoch || !free(nk)) continue
        if (d & 1 && (!free(layer * N + j * W + ni) || !free(layer * N + nj * W + i))) continue
        seen[nk] = seenEpoch
        floodParent[nk] = k
        queue[tail++] = nk
      }
      if (L > 1) {
        let fits: boolean | undefined
        for (let nl = 0; nl < L; nl++) {
          const nk = nl * N + cell
          if (nl === layer || seen[nk] === seenEpoch || !free(nk)) continue
          fits ??= viaFits(net, cell, id)
          if (!fits) break
          seen[nk] = seenEpoch
          floodParent[nk] = k
          queue[tail++] = nk
        }
      }
    }
    return false
  }

  // Why a pad is out of reach: the free area around it (flooded as above, from the pad alone) and the
  // copper that bounds that area, by name: tracks and vias first (they can be moved), then pads.
  // A small area means the pad is walled in right there.
  const WALL_CELLS = Math.round(25 / (pitch * pitch))
  const enclosure = (net: Conn, pad: WorldPad): { area: number; by: string[] } | undefined => {
    const id = netId.get(net.net)!
    const blk = blocked.get(net.cls)!
    const free = (k: number) => blk[k] === 0 || blk[k] === id
    seenEpoch++
    let head = 0
    let tail = 0
    const pc = cellOf(pad.center.x, pad.center.y)
    for (const l of pad.layers.map(li).filter((x) => x >= 0)) {
      seen[l * N + pc] = seenEpoch
      queue[tail++] = l * N + pc
    }
    const walls = new Set<number>()
    const cells = new Set<number>()
    while (head < tail) {
      if (cells.size > WALL_CELLS) return undefined
      const k = queue[head++]
      const layer = Math.floor(k / N)
      const cell = k - layer * N
      cells.add(cell)
      const i = cell % W
      const j = (cell - i) / W
      for (let d = 0; d < 8; d += 2) {
        const ni = i + DX[d]
        const nj = j + DY[d]
        if (ni < 0 || ni >= W || nj < 0 || nj >= H) continue
        const nk = layer * N + nj * W + ni
        if (seen[nk] === seenEpoch) continue
        if (!free(nk)) {
          walls.add(nk)
          continue
        }
        seen[nk] = seenEpoch
        queue[tail++] = nk
      }
      if (L > 1 && viaFits(net, cell, id))
        for (let nl = 0; nl < L; nl++) {
          const nk = nl * N + cell
          if (nl === layer || seen[nk] === seenEpoch || !free(nk)) continue
          seen[nk] = seenEpoch
          queue[tail++] = nk
        }
    }
    // The copper that makes those wall cells: every obstacle of another net within a track's reach of one.
    const half = net.cls.track / 2
    const hits = new Map<string, number>()
    const wall = [...walls].map((k) => {
      const layer = Math.floor(k / N)
      const cell = k - layer * N
      return { layer, x: cx(cell), y: cy(cell) }
    })
    let nearEdge = 0
    for (const w of wall) if (!onBoard(w.x, w.y) || edges.some(([ax, ay, bx, by]) => distPointSegXY(w.x, w.y, ax, ay, bx, by) < half + edgeGap)) nearEdge++
    if (nearEdge) hits.set('the board edge', nearEdge)
    for (const o of obstacles) {
      if (!o.id || (o.net === id && id)) continue
      let reach = half + Math.max(net.cls.clearance, o.clr ?? 0)
      if (anyVolt) for (const l of o.layers) reach = Math.max(reach, half + hvGap(net.cls, o.volt, l))
      let n = 0
      for (const w of wall) {
        if (!o.layers.has(w.layer) || w.x < o.box[0] - reach || w.x > o.box[2] + reach || w.y < o.box[1] - reach || w.y > o.box[3] + reach) continue
        if (o.dist(w.x, w.y) < reach) n++
      }
      if (n) hits.set(o.id, (hits.get(o.id) ?? 0) + n)
    }
    const ranked = [...hits].sort((a, c) => c[1] - a[1]).map(([name]) => name)
    const movable = ranked.filter((n) => n.startsWith('track ') || n.startsWith('via '))
    const fixed = ranked.filter((n) => !movable.includes(n))
    return { area: Math.round(cells.size * pitch * pitch * 100) / 100, by: [...movable.slice(0, 4), ...fixed.slice(0, movable.length ? 2 : 4)] }
  }
  const whyBlocked = new Map<string, string[]>()
  const explain = (net: Conn, target: WorldPad, first: WorldPad) => {
    const notes: string[] = []
    for (const pad of [target, first]) {
      const e = enclosure(net, pad)
      if (e) notes.push(`${pad.ref}.${pad.pin} is walled in (${e.area} mm² free around it, no room for a via) by ${e.by.join(', ') || 'its neighbours'}`)
    }
    if (!notes.length) notes.push(`${target.ref}.${target.pin} and the rest of the net each have room, but no gap joins them on any layer`)
    whyBlocked.set(net.net, [...new Set([...(whyBlocked.get(net.net) ?? []), ...notes])].slice(0, 4))
  }

  // A via needs room for its diameter on every layer.
  const viaOffs = new Map<NetClass, number[]>()
  const spanVias = pcb.vias.filter((v) => v.span && !routedNets.has(v.net))
  const keptVias = pcb.vias.filter((v) => !routedNets.has(v.net))
  /** Vias of the net whose tree is being built right now. */
  let growing: XY[] = []
  // What viaFits checks against fixed things (holes, keep-outs, pins, other nets' copper) does not change
  // during a run: cache it per class and cell (0 unknown, 1 fits, 2 does not).
  const viaStatic = new Map<NetClass, Map<string, Uint8Array>>()
  // Cells inside a net's own pads (no via in pad), marked once per net.
  const padCellCache = new Map<string, Uint8Array>()
  const padCells = (netName: string) => {
    let m = padCellCache.get(netName)
    if (m) return m
    m = new Uint8Array(N)
    for (const p of b.pads) {
      if (p.net !== netName) continue
      const px = p.outline.map((q) => q.x)
      const py = p.outline.map((q) => q.y)
      const i0 = Math.max(0, Math.floor((Math.min(...px) - x0) / pitch) - 1)
      const i1 = Math.min(W - 1, Math.ceil((Math.max(...px) - x0) / pitch) + 1)
      const j0 = Math.max(0, Math.floor((Math.min(...py) - y0) / pitch) - 1)
      const j1 = Math.min(H - 1, Math.ceil((Math.max(...py) - y0) / pitch) + 1)
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (distPolyXY(cx(j * W + i), cy(j * W + i), p.outline) === 0) m[j * W + i] = 1
    }
    padCellCache.set(netName, m)
    return m
  }
  const viaFits = (net: Conn, cell: number, id: number) => {
    let offs = viaOffs.get(net.cls)
    if (!offs) {
      // The via pad beyond the track's own width, plus half a cell for the grid.
      const r = net.cls.via_diameter / 2 - net.cls.track / 2 + pitch * 0.75
      const k = Math.ceil(r / pitch)
      offs = []
      for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) if (Math.hypot(di, dj) * pitch <= r) offs.push(dj * W + di)
      viaOffs.set(net.cls, offs)
    }
    const blk = blocked.get(net.cls)!
    const x = cx(cell)
    const y = cy(cell)
    const vd = net.cls.via_drill / 2
    // Fixed things: the via's drill keeps holeToHole from every other hole (mounting, part pins and pegs,
    // plated pins, kept vias) whatever their net, and its pad clears other nets' fixed copper.
    let byNet = viaStatic.get(net.cls)
    if (!byNet) viaStatic.set(net.cls, (byNet = new Map()))
    let memo = byNet.get(net.net)
    if (!memo) byNet.set(net.net, (memo = new Uint8Array(N)))
    if (memo[cell] === 0) {
      memo[cell] = ((): boolean => {
      for (const h of b.holes) if (Math.hypot(x - h.at.x, y - h.at.y) - h.d / 2 - vd < HOLE_TO_HOLE) return false
      // The router's vias go through every layer: they keep clear of other nets' blind/buried
      // vias on all layers (pad and drill), which the grid only blocks on their own span.
      for (const v of spanVias) {
        if (v.net === net.net) continue
        if (Math.hypot(x - v.at[0], y - v.at[1]) < net.cls.via_diameter / 2 + v.diameter / 2 + net.cls.clearance) return false
      }
      // A via goes through every layer: any keep-out that forbids vias stops it.
      for (const k of viaKeepouts) if (distPolyXY(x, y, k.polygon) < net.cls.via_diameter / 2 + net.cls.clearance) return false
      for (const p of b.pads) if (p.drill) {
        const [a, c] = p.drillSlot ?? [p.center, p.center]
        if (distPointSegXY(x, y, a.x, a.y, c.x, c.y) - p.drill / 2 - vd < HOLE_TO_HOLE) return false
      }
      // Drill to drill from vias already on the board and placed in this run (any net, own too):
      // their copper clearance alone lets two 0.3 mm holes come closer than the fab allows.
      for (const v of keptVias) if (Math.hypot(x - v.at[0], y - v.at[1]) - v.drill / 2 - vd < VIA_TO_VIA) return false
      // Exact copper clearance to fixed copper of other nets: the grid samples miss a few µm next to angled tracks.
      const vr = net.cls.via_diameter / 2
      const own = netId.get(net.net)
      for (const o of obstacles) {
        if (o.net === own && own) continue
        let need = vr + Math.max(net.cls.clearance, o.clr ?? 0)
        if (anyVolt) for (const l of o.layers) need = Math.max(need, vr + hvGap(net.cls, o.volt, l))
        if (x < o.box[0] - need || x > o.box[2] + need || y < o.box[1] - need || y > o.box[3] + need) continue
        if (o.dist(x, y) < need - 1e-6) return false
      }
        return true
      })()
        ? 1
        : 2
    }
    if (memo[cell] === 2) return false
    // Vias placed in this run (other nets, and this net's tree so far).
      for (const [k, r] of routes) if (k !== net.net) for (const [vx, vy] of r.vias) if (Math.hypot(x - vx, y - vy) - 2 * vd < VIA_TO_VIA) return false
      // and from the vias this net has placed so far in the tree being built (the same spot is that via again).
      for (const [vx, vy] of growing) {
        const d = Math.hypot(x - vx, y - vy)
        if (d > pitch / 2 && d - 2 * vd < VIA_TO_VIA) return false
      }
    for (let l = 0; l < L; l++)
      for (const o of offs) {
        const c = cell + o
        if (c < 0 || c >= N) return false
        const v = blk[l * N + c]
        if (v !== 0 && v !== id) return false
        // Not in another net's routed keep-out zone.
        if (usage[l * N + c] > 0 || hvHit(net, l * N + c)) return false
        // Not on a pad of its own net (via in pad).
        if (v === id && padCells(net.net)[c]) return false
      }
    return true
  }

  /**
   * Routes one net: a tree grown from its first pad, nearest pad next. A pad
   * no path reaches is skipped (listed in missed) so the rest of the net is
   * still routed; partial says whether that is acceptable.
   */
  const routeNet = (net: Conn, pres: number, partial = false): NetRoute | undefined => {
    const r: NetRoute = { cells: new Map(), paths: [], vias: [], missed: [] }
    growing = r.vias
    const add = (layer: number, cell: number) => {
      if (!r.cells.has(layer)) r.cells.set(layer, [])
      r.cells.get(layer)!.push(cell)
    }
    const left = [...net.pads]
    // A net with a pour starts from the pour and every pad joins it; else from a pad (the first is fine).
    const pour = pourCells.get(net.net)
    const first = pour ? left[0] : left.shift()!
    const tree: { cell: number; layer: number; dir: number }[] = []
    const seed = (p: WorldPad) => {
      const c = cellOf(p.center.x, p.center.y)
      for (const l of p.layers.map(li).filter((x) => x >= 0)) {
        tree.push({ cell: c, layer: l, dir: NO_DIR })
        padExit.set(l * N + c, padDirs(p))
      }
    }
    if (pour) for (const c of pour) tree.push({ cell: c.cell, layer: c.layer, dir: NO_DIR })
    else seed(first)
    while (left.length) {
      // Nearest remaining pad to the tree.
      let bi = 0
      let bd = Infinity
      left.forEach((p, i) => {
        for (const t of tree) {
          const d = Math.hypot(cx(t.cell) - p.center.x, cy(t.cell) - p.center.y)
          if (d < bd) {
            bd = d
            bi = i
          }
        }
      })
      const target = left.splice(bi, 1)[0]
      // Search box: the pads and the tree, plus a margin; widened on failure.
      let path: number[] | undefined
      const can = expired() ? undefined : reachable(net, tree, target)
      if (can) {
        for (const margin of [3, 8, 1e9]) {
          let ax = target.center.x
          let ay = target.center.y
          let bx = ax
          let by = ay
          for (const t of tree) {
            ax = Math.min(ax, cx(t.cell))
            ay = Math.min(ay, cy(t.cell))
            bx = Math.max(bx, cx(t.cell))
            by = Math.max(by, cy(t.cell))
          }
          // The flood's way there may leave the pads' box (round a part's corner): take it in too.
          const fb = floodBox ?? [W, H, 0, 0]
          const box: [number, number, number, number] = [
            Math.max(0, Math.min(Math.floor((ax - margin - x0) / pitch), fb[0] - Math.round(1 / pitch))),
            Math.max(0, Math.min(Math.floor((ay - margin - y0) / pitch), fb[1] - Math.round(1 / pitch))),
            Math.min(W - 1, Math.max(Math.ceil((bx + margin - x0) / pitch), fb[2] + Math.round(1 / pitch))),
            Math.min(H - 1, Math.max(Math.ceil((by + margin - y0) / pitch), fb[3] + Math.round(1 / pitch))),
          ]
          path = search(net, tree, target, pres, box)
          if (path || expired()) break
        }
      }
      if (!path) {
        // Connectivity depends on the current tree and other routes' vias;
        // never cache a failure across reroutes. A timeout is not proof of
        // unreachability either. Keep completed branches, but report the pin.
        if (!partial && can === true && !expired()) return undefined
        if (can === false) explain(net, target, first)
        r.missed.push(`${target.ref}.${target.pin}`)
        continue
      }
      // Path states → cells per layer, polylines and vias.
      let cur: { layer: number; pts: XY[] } | undefined
      let lastLayer = -1
      for (const st of path) {
        const dir = st % 9
        const lc = (st - dir) / 9
        const layer = Math.floor(lc / N)
        const cell = lc - layer * N
        add(layer, cell)
        tree.push({ cell, layer, dir: NO_DIR })
        tree.push({ cell, layer, dir })
        const pt: XY = [cx(cell), cy(cell)]
        if (layer !== lastLayer) {
          if (cur && cur.pts.length > 1) r.paths.push({ layer: cur.layer, pts: cur.pts, w: net.cls.track })
          if (lastLayer >= 0) r.vias.push(pt)
          cur = { layer, pts: [pt] }
          lastLayer = layer
        } else cur!.pts.push(pt)
      }
      if (cur && cur.pts.length > 1) r.paths.push({ layer: cur.layer, pts: cur.pts, w: net.cls.track })
      seed(target)
    }
    // Nothing joined the first pad: the net is not routed at all.
    if (r.missed.length >= net.pads.length - (pour ? 0 : 1)) return undefined
    return r
  }


  /** A net's track runs through another net's keep-out zone. */
  function conflicts(n: Conn): boolean {
    const r = routes.get(n.net)
    if (!r) return true
    const id = netId.get(n.net)!
    for (const [layer, cells] of r.cells)
      for (const c of cells) {
        const k = layer * N + c
        if (usage[k] > 1 || (usage[k] === 1 && owner[k] !== id) || hvHit(n, k)) return true
      }
    return false
  }

  return { usage, owner, path, hist, near, hv, routes, occupy, routeNet, conflicts, whyBlocked }
}
