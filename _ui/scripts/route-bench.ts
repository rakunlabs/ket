// Routes a .ket board with Ket's router and prints time, completion and DRC of the result (a dev tool for router speed).
// cd _ui && B=60000 pnpm exec tsx scripts/route-bench.ts tests/fixtures/boards/hexapod.ket <nets|-skipnets|all> <grid|rooms|both> [drc]
// nets: comma separated; -A,B routes every net but A and B. RDBG=1 prints each search and PathFinder round.
import { readFileSync } from 'node:fs'
import '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { readProjectFile } from '../src/engine/project-file'
import { routeBoard } from '../src/engine/pcb/router'
import { setupNode } from '../tests/setup-node'
await setupNode()
;(globalThis as { RDBG?: boolean }).RDBG = !!process.env.RDBG
;(globalThis as { NLOG?: boolean }).NLOG = !!process.env.NLOG
const { doc } = readProjectFile(readFileSync(process.argv[2], 'utf8'))
const k = new Kernel()
k.build(doc)
const st = k.boardState(doc)!
const arg = process.argv[3]
const names = doc.pcb!.nets.map((n) => n.name)
const only = arg && arg !== 'all' ? new Set(arg.startsWith('-') ? names.filter((n) => !arg.slice(1).split(',').includes(n)) : arg.split(',')) : undefined
// Routed nets lose their old copper first, as the autoroute command does.
const keep = { ...doc.pcb!, tracks: doc.pcb!.tracks.filter((t) => !(only ?? new Set(names)).has(t.net)), vias: doc.pcb!.vias.filter((v) => !(only ?? new Set(names)).has(v.net)) }
const base = { ...doc, pcb: keep }
const k0 = new Kernel()
k0.build(base)
const before = new Set((k0.boardState(base, { drc: true })!.drc ?? []).map((v) => v.message))
for (const rooms of process.argv[4] === 'both' ? [false, true] : [process.argv[4] === 'rooms']) {
  const t = Date.now()
  const r = routeBoard(keep, st.board, { budget: Number(process.env.B ?? 120000), rooms, ...(only ? { only } : {}) })
  const ms = Date.now() - t
  if (process.env.RDBG) console.log('partial', JSON.stringify([...r.partial]), 'blocked', JSON.stringify([...r.blocked]))
  if (process.env.RDBG) console.log('prof', JSON.stringify((globalThis as any).RPROF))
  const len = r.tracks.reduce((s, tr) => s + tr.points.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - tr.points[i][0], p[1] - tr.points[i][1]), 0), 0)
  let drcNote = ''
  if (process.argv[5] === 'drc') {
    const next = { ...doc, pcb: { ...keep, tracks: [...keep.tracks, ...r.tracks], vias: [...keep.vias, ...r.vias] } }
    const k2 = new Kernel()
    k2.build(next)
    const v = (k2.boardState(next, { drc: true })!.drc ?? []).filter((x) => !before.has(x.message) && ['clearance', 'short', 'hole_to_hole', 'copper_to_edge', 'outside_board', 'track_width', 'via', 'keepout'].includes(x.rule))
    drcNote = ` drc ${v.length}${v.length ? ' ' + v.slice(0, 5).map((x) => `${x.rule}: ${x.message}`).join(' | ') : ''}`
  }
  console.log(rooms ? 'rooms' : 'grid ', 'ms', ms, 'unrouted', r.unrouted.length, r.unrouted.slice(0, 8).join(','), 'tracks', r.tracks.length, 'vias', r.vias.length, 'len', len.toFixed(0), 'iter', r.iterations + drcNote)
}
