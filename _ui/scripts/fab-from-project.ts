// Write the fabrication files of a .ket project from the command line:
//   pnpm exec tsx scripts/fab-from-project.ts <project.ket> <out-dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { fabFiles } from '../src/engine/pcb/fab'
import { readProjectFile } from '../src/engine/project-file'

import { setupNode } from '../tests/setup-node'

await setupNode()

const [file, out] = process.argv.slice(2)
if (!file || !out) {
  console.error('usage: fab-from-project.ts <project.ket> <out-dir>')
  process.exit(2)
}
const { doc } = readProjectFile(readFileSync(file, 'utf8'))
const k = new Kernel()
k.build(doc)
const st = k.boardState(doc, { drc: true })
if (!st) throw new Error('the project has no board')
const files = fabFiles(doc.pcb!, st.board, st.zones, st.teardrops)
mkdirSync(out, { recursive: true })
for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text)
console.log(JSON.stringify({ files: Object.keys(files), drc: st.drc?.length ?? 0, unrouted: st.ratsnest.unrouted.length }))
