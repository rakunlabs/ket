// Builds the example paper plane (docs/examples/paper-plane.ket): an A4 sheet folded with the origami command,
// with a tour that folds it step by step.
//   pnpm exec tsx scripts/origami-plane.ts ../docs/examples
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Op, applyOp, command, emptyDoc, parseArgs } from '../src/engine'
import { writeProjectFile } from '../src/engine/project-file'
import { PAPER_PLANE } from '../tests/fixtures/paper-plane'

let doc = emptyDoc()
const ops: Op[] = []
for (const [cmd, raw] of PAPER_PLANE) {
  const args = parseArgs(command(cmd)!, raw)
  const r = applyOp(doc, { cmd, args })
  doc = r.doc
  ops.push({ cmd, args })
  console.log(r.summary)
}
const out = process.argv[2] ?? '.'
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'paper-plane.ket'), writeProjectFile(ops, { name: 'paper-plane' }))
