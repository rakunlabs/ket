// Builds the example Technic car (docs/examples/technic-car.ket) from LDraw parts with the brick commands,
// checks it, and writes it as a .ket project and an LDraw .ldr model.
//   pnpm exec tsx scripts/brick-car.ts ../docs/examples
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { type Ctx, type Doc, type Op, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { writeProjectFile } from '../src/engine/project-file'
import { setupNode } from '../tests/setup-node'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../tests/fixtures/ldraw')
const services: Ctx['services'] = {
  searchParts: async () => [],
  getPart: async () => ({}),
  getLDraw: async (p) => JSON.parse(readFileSync(join(fixtures, `${p}.json`), 'utf8')),
}

await setupNode()
const k = new Kernel()
let doc: Doc = emptyDoc()
const ops: Op[] = []
async function run(cmd: string, args: unknown) {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  doc = applyOp(doc, { cmd, args: a }).doc
  ops.push({ cmd, args: a })
}
async function query(cmd: string, args: unknown = {}) {
  const def = command(cmd)!
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await def.run!({ doc, kernel: localKernel(k, doc), services }, parseArgs(def, args) as never)) as any
}
function built() {
  const b = k.build(doc)
  const failed = b.features.filter((f) => !f.ok)
  if (failed.length) throw new Error(JSON.stringify(failed, null, 1))
  return (n: string) => b.features.find((f) => f.name === n)!.bbox!
}

await run('set_description', { description: 'Technic car from LDraw parts: a Technic beam frame, two axles turning in round holes, four balloon wheels, Technic bricks carrying a plate deck and a small cab.' })

// Frame: two Technic Beam 9 along X (holes along Y), 40 mm apart.
for (const [name, y] of [['frame_l', -20], ['frame_r', 20]] as const) await run('add_brick', { name, part: '40490', color: 'Black', rotate: [90, 90, 0], translate: [0, y, 0] })

// Axles: Technic Axle 10 through the end holes of both beams (round holes: they turn).
await run('add_brick', { name: 'axle_front', part: '3737', color: 'Light Bluish Grey', attach: { to: 'frame_l', at: 'pin_hole 0', offset: 20 } })
await run('add_brick', { name: 'axle_rear', part: '3737', color: 'Light Bluish Grey', attach: { to: 'frame_l', at: 'pin_hole 8', offset: 20 } })

// Wheels on the axle ends, the side that clears the frame (a wheel's hub is off-center: flip turns it).
for (const axle of ['axle_front', 'axle_rear'])
  for (const side of [-1, 1]) {
    const name = `wheel_${axle === 'axle_front' ? 'f' : 'r'}${side < 0 ? 'l' : 'r'}`
    await run('add_brick', { name, part: '56145c01', color: 'White', attach: { to: axle, at: 'axle 0', offset: 34 * side } })
    const inner = () => {
      const [lo, hi] = built()(name)
      return side < 0 ? -hi[1] : lo[1]
    }
    const before = inner()
    await run('update_brick', { name, attach: { flip: true } })
    if (inner() < before) await run('update_brick', { name, attach: { flip: false } })
  }

// Friction pins in the frame, pointing in, carry a Technic Brick 1 x 6 on each side.
for (const [beam, side] of [['frame_l', '+'], ['frame_r', '-']] as const) {
  for (const hole of [3, 5]) await run('add_brick', { name: `${beam}_pin${hole}`, part: '2780', color: 'Black', attach: { to: beam, at: `pin_hole ${hole}`, side } })
  await run('add_brick', { name: `${beam}_deck`, part: '3894', color: 'Red', attach: { to: beam, at: 'pin_hole 3', with: 'pin_hole 1', side } })
}

// Deck: a Plate 4 x 6 across the two Technic bricks (its corner anti-stud on their first stud).
await run('add_brick', { name: 'deck', part: '3032', color: 'Dark Bluish Grey', attach: { to: 'frame_l_deck', at: 'stud 0' } })
// A cab: a Brick 2 x 4 across the back of the deck, a 45° slope in front of it.
// brick_connectors lists the deck's studs; "with" picks which anti-stud of the brick goes there.
await run('add_brick', { name: 'seat', part: '3001', color: 'Yellow', attach: { to: 'deck', at: 'stud 20', with: 'antistud 0', angle: 90 } })
await run('add_brick', { name: 'hood', part: '3039', color: 'Yellow', attach: { to: 'deck', at: 'stud 10', with: 'antistud 0', angle: -90 } })

const box = built()
const report = await query('get_bricks')
console.log(JSON.stringify({ parts: report.parts.map((p: { part: string; title: string; color: string; count: number }) => `${p.count} × ${p.part} ${p.title} (${p.color})`), total: report.total_pieces, connections: report.connections, groups: report.rigid_groups, turning: report.turning.map((t: { turns: string[]; axis: number[] }) => `${t.turns.join('+')} about ${t.axis}`), warnings: report.warnings, errors: report.errors }, null, 1))
for (const n of ['frame_l', 'wheel_fl', 'wheel_fr', 'frame_l_deck', 'frame_r_deck', 'deck', 'seat', 'hood']) console.log(n, JSON.stringify(box(n)))

// Requirements: the wheels clear the frame and the deck, nothing overlaps.
const checks = []
for (const w of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) for (const o of ['frame_l', 'frame_r', 'deck', 'frame_l_deck', 'frame_r_deck']) checks.push({ name: `${w}_${o}`, kind: 'no_overlap', a: w, b: o })
await run('set_checks', { checks })
k.build(doc)
const bad = k.checks(doc).filter((c) => !c.ok)
console.log('checks', checks.length, 'failed', JSON.stringify(bad))

const out = process.argv[2] ?? '.'
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'technic-car.ket'), writeProjectFile(ops, { name: 'technic-car' }))
writeFileSync(join(out, 'technic-car.ldr'), (await query('export_ldraw', { as_text: true })).data)
console.log('wrote', join(out, 'technic-car.ket'))
