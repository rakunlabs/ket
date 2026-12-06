// Route quality of the autorouter on a project: raw grid output, after the
// clean-up (autoroute with optimize 0) and with the optimizer pass.
// pnpm exec tsx scripts/route-quality.ts <file.ket> [NET,NET|all] [optimize seconds]
import { readFileSync } from 'node:fs'
import '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { readProjectFile } from '../src/engine/project-file'
import { autorouteBoard } from '../src/engine/pcb/autoroute'
import { drc } from '../src/engine/pcb/drc'
import { routeBoard } from '../src/engine/pcb/router'
import { routeQuality } from '../src/engine/pcb/route-metrics'
import { teardrops } from '../src/engine/pcb/teardrops'
import { fillZones } from '../src/engine/pcb/zones'
import type { Track, Via } from '../src/engine/doc'
import { setupNode } from '../tests/setup-node'

await setupNode()
const { doc } = readProjectFile(readFileSync(process.argv[2], 'utf8'))
const k = new Kernel()
k.build(doc)
const b = k.boardState(doc)!.board
const only = process.argv[3] && process.argv[3] !== 'all' ? new Set(process.argv[3].split(',')) : undefined
const pcb = only ? { ...doc.pcb!, tracks: doc.pcb!.tracks.filter((t) => !only.has(t.net)), vias: doc.pcb!.vias.filter((v) => !only.has(v.net)) } : doc.pcb!
const rules = new Set(['clearance', 'short', 'hole_to_hole', 'copper_to_edge', 'outside_board', 'track_width', 'via', 'keepout'])
const before = new Set(drc(pcb, b, fillZones(pcb, b), teardrops(pcb, b)).map((v) => v.message))
const check = (r: { tracks: Track[]; vias: Via[] }) => {
  const next = { ...pcb, tracks: [...pcb.tracks, ...r.tracks], vias: [...pcb.vias, ...r.vias] }
  return drc(next, b, fillZones(next, b), teardrops(next, b)).filter((v) => !before.has(v.message) && rules.has(v.rule))
}
const show = (label: string, r: { tracks: Track[]; vias: Via[] }, ms: number) =>
  console.log(label.padEnd(10), JSON.stringify({ ...routeQuality(r.tracks, r.vias, b.pads, b.layers), drc: check(r).length, tracks: r.tracks.length, s: Math.round(ms / 100) / 10 }))

let t = Date.now()
show('raw', routeBoard(pcb, b, { only, budget: Number(process.env.B ?? 120000) }), Date.now() - t)
t = Date.now()
show('clean', await autorouteBoard(pcb, b, { only, timeout: Number(process.env.B ?? 120000) / 1000, optimize: 0 }), Date.now() - t)
t = Date.now()
const o = await autorouteBoard(pcb, b, { only, timeout: Number(process.env.B ?? 120000) / 1000, optimize: Number(process.argv[4] ?? 30), check })
show('optimized', o, Date.now() - t)
console.log('optimized nets:', o.cleaned.optimized.join(', ') || '(none)', 'cleaned:', JSON.stringify(o.cleaned))
for (const v of check(o)) console.log('drc:', v.message)
if (process.env.DUMP) for (const tr of o.tracks) console.log(tr.net, tr.layer, tr.width, JSON.stringify(tr.points))
