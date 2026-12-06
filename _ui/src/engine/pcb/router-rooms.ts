// Global routing by rooms (the way freeRouting 2 does it): the free cells of
// one net class on one layer are merged into maximal rectangles, rooms;
// rooms that share an edge are joined by a door, rooms on two layers that
// overlap by a drill where a via fits. A* over this graph is a few hundred
// steps instead of millions of grid cells, and gives a corridor: the rooms a
// track can take from the net's copper to the next pad. The grid A* then
// runs inside the corridor only (detailed routing), so it keeps its turn,
// via and congestion costs but searches a strip of the board.
//
// Rooms only know fixed obstacles (pads, holes, keep-outs, the edge): they
// are built once per net and reused for every pad of the net and every
// round. Tracks routed in this run are congestion costs for the grid search,
// as before; when the corridor turns out to be blocked by them, the caller
// falls back to the full search.

import { DX, DY, NO_DIR, STEP, VIA, type Grid } from './router-grid'

export interface Room {
  l: number
  i0: number
  j0: number
  i1: number
  j1: number
}

interface Edge {
  to: number
  /** Door: the shared cells, as a segment in cells (on the same layer), or the drill cell (layer change). */
  ax: number
  ay: number
  bx: number
  by: number
  via: boolean
}

export interface RoomGraph {
  rooms: Room[]
  /** Room of each cell per layer (layer * N + cell), -1 blocked. */
  roomOf: Int32Array
  edges: Edge[][]
}

/**
 * Rooms of the cells free for one net (free: blocked value 0 or the net's own id). busy, when given,
 * marks more cells as walls (other nets' routed zones): rooms of the board as it is right now.
 */
export function buildRooms(grid: Grid, blk: Uint16Array, id: number, viaFits: (cell: number) => boolean, busy?: (k: number) => boolean, box?: [number, number, number, number]): RoomGraph {
  const { W, H, N, L } = grid
  const [bi0, bj0, bi1, bj1] = box ?? [0, 0, W - 1, H - 1]
  const roomOf = new Int32Array(N * L).fill(-1)
  const rooms: Room[] = []
  const free = busy ? (k: number) => (blk[k] === 0 || blk[k] === id) && !busy(k) : (k: number) => blk[k] === 0 || blk[k] === id
  for (let l = 0; l < L; l++) {
    const base = l * N
    for (let j = bj0; j <= bj1; j++) {
      for (let i = bi0; i <= bi1; i++) {
        const k = base + j * W + i
        if (roomOf[k] >= 0 || !free(k)) continue
        // Grow right as far as free and unclaimed, then down while the whole row segment is.
        let i1 = i
        while (i1 + 1 <= bi1 && roomOf[base + j * W + i1 + 1] < 0 && free(base + j * W + i1 + 1)) i1++
        let j1 = j
        for (;;) {
          const nj = j1 + 1
          if (nj > bj1) break
          let ok = true
          for (let x = i; x <= i1; x++) {
            const q = base + nj * W + x
            if (roomOf[q] >= 0 || !free(q)) {
              ok = false
              break
            }
          }
          if (!ok) break
          j1 = nj
        }
        const r = rooms.length
        rooms.push({ l, i0: i, j0: j, i1, j1 })
        for (let y = j; y <= j1; y++) roomOf.fill(r, base + y * W + i, base + y * W + i1 + 1)
      }
    }
  }
  const edges: Edge[][] = rooms.map(() => [])
  // Doors: walk the right and bottom border of each room; neighbours there share an edge.
  const door = (a: number, b: number, ax: number, ay: number, bx: number, by: number) => {
    const ea = edges[a].find((e) => e.to === b && !e.via)
    if (ea) {
      ea.ax = Math.min(ea.ax, ax)
      ea.ay = Math.min(ea.ay, ay)
      ea.bx = Math.max(ea.bx, bx)
      ea.by = Math.max(ea.by, by)
      const eb = edges[b].find((e) => e.to === a && !e.via)!
      Object.assign(eb, { ax: ea.ax, ay: ea.ay, bx: ea.bx, by: ea.by })
      return
    }
    edges[a].push({ to: b, ax, ay, bx, by, via: false })
    edges[b].push({ to: a, ax, ay, bx, by, via: false })
  }
  rooms.forEach((r, a) => {
    const base = r.l * N
    if (r.i1 + 1 <= bi1)
      for (let y = r.j0; y <= r.j1; y++) {
        const b = roomOf[base + y * W + r.i1 + 1]
        if (b >= 0 && b !== a) door(a, b, r.i1, y, r.i1 + 1, y)
      }
    if (r.j1 + 1 <= bj1)
      for (let x = r.i0; x <= r.i1; x++) {
        const b = roomOf[base + (r.j1 + 1) * W + x]
        if (b >= 0 && b !== a) door(a, b, x, r.j1, x, r.j1 + 1)
      }
  })
  // Drills: rooms on two layers that overlap; a via at the overlap's middle, or the nearest cell of it where one fits.
  if (L > 1) {
    const seen = new Set<number>()
    const R = rooms.length
    for (let l = 0; l < L; l++)
      for (let m = l + 1; m < L; m++) {
        let pa = -2
        let pb = -2
        for (let cell = bj0 * W; cell < (bj1 + 1) * W; cell++) {
          const a = roomOf[l * N + cell]
          const b = roomOf[m * N + cell]
          if (a < 0 || b < 0 || (a === pa && b === pb)) continue
          pa = a
          pb = b
          const key = a * R + b
          if (seen.has(key)) continue
          seen.add(key)
          const ra = rooms[a]
          const rb = rooms[b]
          const i0 = Math.max(ra.i0, rb.i0)
          const i1 = Math.min(ra.i1, rb.i1)
          const j0 = Math.max(ra.j0, rb.j0)
          const j1 = Math.min(ra.j1, rb.j1)
          // Middle first, then a few points spread over the overlap.
          let at = -1
          for (const [fi, fj] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25], [0, 0], [1, 1], [0, 1], [1, 0]]) {
            const x = Math.round(i0 + (i1 - i0) * fi)
            const y = Math.round(j0 + (j1 - j0) * fj)
            if (viaFits(y * W + x)) {
              at = y * W + x
              break
            }
          }
          if (at < 0) continue
          const x = at % W
          const y = (at - x) / W
          edges[a].push({ to: b, ax: x, ay: y, bx: x, by: y, via: true })
          edges[b].push({ to: a, ax: x, ay: y, bx: x, by: y, via: true })
        }
      }
  }
  return { rooms, roomOf, edges }
}

/** Binary min-heap of node ids keyed by f (small: rooms, not cells). */
class Heap {
  ids: number[] = []
  keys: number[] = []
  get size() {
    return this.ids.length
  }
  push(id: number, key: number) {
    this.ids.push(id)
    this.keys.push(key)
    let i = this.ids.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.keys[p] <= key) break
      ;[this.ids[i], this.ids[p]] = [this.ids[p], this.ids[i]]
      ;[this.keys[i], this.keys[p]] = [this.keys[p], this.keys[i]]
      i = p
    }
  }
  pop(): number {
    const top = this.ids[0]
    const id = this.ids.pop()!
    const key = this.keys.pop()!
    if (this.ids.length) {
      this.ids[0] = id
      this.keys[0] = key
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= this.ids.length) break
        if (c + 1 < this.ids.length && this.keys[c + 1] < this.keys[c]) c++
        if (this.keys[c] >= this.keys[i]) break
        ;[this.ids[i], this.ids[c]] = [this.ids[c], this.ids[i]]
        ;[this.keys[i], this.keys[c]] = [this.keys[c], this.keys[i]]
        i = c
      }
    }
    return top
  }
}

const octile = (dx: number, dy: number) => {
  const a = Math.abs(dx)
  const b = Math.abs(dy)
  return Math.max(a, b) + (Math.SQRT2 - 1) * Math.min(a, b)
}

/**
 * The corridor from the net's copper (sources) to a target cell on one of its layers: A* over rooms,
 * each step from the point it entered a room to the nearest point of the next door. Returns the
 * rooms on the way, or undefined when no chain of rooms joins them.
 */
export function roomPath(grid: Grid, g: RoomGraph, sources: { cell: number; layer: number }[], target: number, tLayers: number[]): number[] | undefined {
  const { W, N } = grid
  const tx = target % W
  const ty = (target - tx) / W
  const goal = new Set(tLayers.map((l) => g.roomOf[l * N + target]).filter((r) => r >= 0))
  if (!goal.size) return undefined
  const best = new Float64Array(g.rooms.length).fill(Infinity)
  const px = new Float64Array(g.rooms.length)
  const py = new Float64Array(g.rooms.length)
  const parent = new Int32Array(g.rooms.length).fill(-1)
  const heap = new Heap()
  const h = (x: number, y: number, room: number) => octile(x - tx, y - ty) + (tLayers.includes(g.rooms[room].l) ? 0 : VIA)
  for (const s of sources) {
    const r = g.roomOf[s.layer * N + s.cell]
    if (r < 0) continue
    const x = s.cell % W
    const y = (s.cell - x) / W
    // The source nearest the target in its room starts that room.
    const c = h(x, y, r)
    if (best[r] === 0 && c >= h(px[r], py[r], r)) continue
    best[r] = 0
    px[r] = x
    py[r] = y
    heap.push(r, c)
  }
  const done = new Uint8Array(g.rooms.length)
  while (heap.size) {
    const r = heap.pop()
    if (done[r]) continue
    done[r] = 1
    if (goal.has(r)) {
      const out: number[] = []
      for (let q = r; q >= 0; q = parent[q]) out.push(q)
      return out.reverse()
    }
    for (const e of g.edges[r]) {
      if (done[e.to]) continue
      // Nearest point of the door to where we are.
      const x = Math.max(e.ax, Math.min(e.bx, px[r]))
      const y = Math.max(e.ay, Math.min(e.by, py[r]))
      const cost = best[r] + octile(x - px[r], y - py[r]) + (e.via ? VIA : 1)
      if (cost < best[e.to]) {
        best[e.to] = cost
        px[e.to] = x
        py[e.to] = y
        parent[e.to] = r
        heap.push(e.to, cost + h(x, y, e.to))
      }
    }
  }
  return undefined
}

/** Cells of the rooms on the way (each grown by margin cells, on its layer), and their box. */
export function corridor(grid: Grid, g: RoomGraph, path: number[], margin: number): { mask: Uint8Array; box: [number, number, number, number] } {
  const { W, H, N, L } = grid
  const mask = new Uint8Array(N * L)
  let box: [number, number, number, number] = [W, H, 0, 0]
  for (const r of path) {
    const q = g.rooms[r]
    const i0 = Math.max(0, q.i0 - margin)
    const i1 = Math.min(W - 1, q.i1 + margin)
    const j0 = Math.max(0, q.j0 - margin)
    const j1 = Math.min(H - 1, q.j1 + margin)
    for (let y = j0; y <= j1; y++) mask.fill(1, q.l * N + y * W + i0, q.l * N + y * W + i1 + 1)
    box = [Math.min(box[0], i0), Math.min(box[1], j0), Math.max(box[2], i1), Math.max(box[3], j1)]
  }
  return { mask, box }
}

export { DX, DY, NO_DIR, STEP }
