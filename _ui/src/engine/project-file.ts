// A portable project is a versioned, prepared command log, not a mesh and not
// server records. Parts and router results travel with their operations; remote
// STEP/STL/texture URLs still need the network when first opened elsewhere.
import { z } from 'zod'

import { aboutMismatch, aboutOf, relate, versionLabel } from './about'
import { emptyDoc, type Doc } from './doc'
import { applyOp, command, define, parseArgs, type Op } from './registry'
import { requireHealthyHistory } from './operations'

export const PROJECT_FILE_LIMIT = 25 * 1024 * 1024
const MAX_OPS = 20_000
/** Operations that carry a whole project and replace the document with it. */
const REPLACES = new Set(['import_project', 'restore_version'])
const fileSchema = z.object({
  format: z.literal('ket-project'),
  version: z.literal(1),
  /** A readable copy of what the operations say (about.ts); the operations count. */
  about: z.record(z.string(), z.unknown()).optional(),
  units: z.literal('mm'),
  ops: z.array(z.object({ cmd: z.string(), args: z.unknown() }).strict()).max(MAX_OPS),
}).strict()

function checkOp(op: Op, budget: { remaining: number }, depth = 0): void {
  if (--budget.remaining < 0) throw new Error('project file has more than 20,000 operations, including batch steps')
  if (depth > 8) throw new Error('project file has batches nested more than 8 levels')
  // Imports are flattened by the writer. Do not allow recursively nested files.
  if (REPLACES.has(op.cmd)) throw new Error('nested project imports are not supported; export the project again first')
  const def = command(op.cmd)
  if (!def || def.kind !== 'mutate') throw new Error(`"${op.cmd}" is not a supported project mutation; update Ket if this file was saved by a newer version`)
  const args = parseArgs(def, op.args)
  if (op.cmd === 'batch') for (const step of (args as { steps: Op[] }).steps) checkOp(step, budget, depth + 1)
}

export function readProjectFile(data: string): { doc: Doc; ops: Op[]; about?: Record<string, unknown> } {
  if (new TextEncoder().encode(data).length > PROJECT_FILE_LIMIT) throw new Error('project file is larger than 25 MiB')
  let raw: unknown
  try { raw = JSON.parse(data) } catch { throw new Error('not a JSON .ket project file') }
  const parsed = fileSchema.safeParse(raw)
  if (!parsed.success) throw new Error('unsupported .ket file: expected format "ket-project", version 1, units "mm", and an ops array')
  let doc = emptyDoc()
  const ops: Op[] = []
  const budget = { remaining: MAX_OPS }
  for (const [i, op] of parsed.data.ops.entries()) {
    try {
      checkOp(op, budget)
      const args = parseArgs(command(op.cmd)!, op.args)
      doc = applyOp(doc, { cmd: op.cmd, args }).doc
      ops.push({ cmd: op.cmd, args })
    } catch (e) {
      throw new Error(`project operation ${i + 1} (${op.cmd}): ${(e as Error).message}`)
    }
  }
  return { doc, ops, about: parsed.data.about }
}

/** header: also write the readable about section, with these fields in it. */
export function writeProjectFile(operations: Op[], header?: { name?: string; saved_at?: string }): string {
  let ops: Op[] = []
  for (const op of operations) {
    if (REPLACES.has(op.cmd)) {
      // It replaces the document, so history preceding it is not needed.
      ops = readProjectFile((op.args as { data: string }).data).ops
    } else ops.push(op)
  }
  const file = (about?: unknown) => JSON.stringify({ format: 'ket-project', version: 1, about, units: 'mm', ops }, null, 2) + '\n'
  const { doc } = readProjectFile(file()) // Refuse a log with skipped/unsupported operations.
  if (!header) return file()
  const data = file({ name: header.name, ...aboutOf(doc), saved_at: header.saved_at })
  if (new TextEncoder().encode(data).length > PROJECT_FILE_LIMIT) throw new Error('project file is larger than 25 MiB')
  return data
}

const mismatchText = (fields: string[]) => `the file's about section does not match its operations (${fields.join(', ')}); it was edited by hand and those edits are not used: change them with set_version, set_description or set_readme`

define({
  name: 'export_project', group: 'query', kind: 'query',
  description: 'Save an editable .ket project (versioned JSON with prepared operations): parameters, sketches, CAD, PCB, materials, checks and routing. The file starts with a readable about section: name, design version and changes since it, description, README and changelog (set_version, set_description, set_readme). Open it in another project with import_project or Project file → Open Ket file. Does not include users, credentials or server IDs. Remote models/textures remain URL references and require network access. Unlike STL/STEP it preserves the editable design.',
  args: z.object({ filename: z.string().optional(), as_text: z.boolean().optional().describe('Return the file text as data instead of downloading it (to save it as a template or block)') }),
  async run(ctx, a) {
    if (!ctx.projectOps) throw new Error('project export requires an open Ket browser tab')
    requireHealthyHistory(ctx)
    const name = a.filename?.replace(/\.ket$/i, '')
    const data = writeProjectFile(ctx.projectOps, { name, saved_at: new Date().toISOString() })
    const design_version = versionLabel(aboutOf(ctx.doc))
    if (a.as_text) return { ok: true, format: 'ket-project', version: 1, design_version, bytes: new TextEncoder().encode(data).length, data }
    if (!ctx.download) throw new Error('project export requires an open Ket browser tab')
    const file = a.filename ?? 'project.ket'
    const blob = new Blob([data], { type: 'application/json' })
    await ctx.download(file, blob)
    return { ok: true, file, bytes: blob.size, format: 'ket-project', version: 1, design_version, external_assets: 'Remote models and textures are URL references, not embedded.' }
  },
})

define({
  name: 'import_project', group: 'project', kind: 'mutate',
  description: 'Open the contents of a .ket project file in this project. Atomic, undoable and deterministic; never downloads or routes during replay. Refuses to replace a nonempty design unless replace: true; call inspect_project_file first to see whether the file is older or newer than the open design. File is JSON format ket-project version 1; use export_project to create it. External assets are fetched by the normal build pipeline.',
  args: z.object({ data: z.string().max(PROJECT_FILE_LIMIT).describe('The entire JSON text of a .ket project file'), replace: z.boolean().optional().describe('Explicitly replace the current design (default false)') }),
  apply(doc, a) {
    if (!a.replace && JSON.stringify(doc) !== JSON.stringify(emptyDoc())) throw new Error('this project is not empty: open a new project, or use replace: true (undo restores the previous design)')
    const restored = readProjectFile(a.data)
    const version = restored.doc.meta.releases ? ` version ${versionLabel(aboutOf(restored.doc))}` : ''
    const off = aboutMismatch(restored.about, restored.doc)
    return { doc: restored.doc, summary: `imported .ket project${version}: ${restored.doc.features.length} features, ${restored.ops.length} operations${off.length ? `; ${mismatchText(off)}` : ''}` }
  },
})

/** The about section of a file this Ket may not be able to open. */
function headerOf(data: string): Record<string, unknown> | undefined {
  try {
    const raw = JSON.parse(data) as { format?: unknown; about?: unknown } | null
    return raw?.format === 'ket-project' && raw.about && typeof raw.about === 'object' ? (raw.about as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

define({
  name: 'inspect_project_file', group: 'query', kind: 'query',
  description: 'Look into a .ket project file without importing it: name, design version, description, README, changelog, sizes, and whether it is the same as, newer than, older than or diverged from the open design (relation, with a message to show the user). Call it before import_project with replace: true. A file this Ket cannot open still answers its about section and why it does not open.',
  args: z.object({ data: z.string().max(PROJECT_FILE_LIMIT).describe('The entire JSON text of a .ket project file') }),
  run(ctx, a) {
    let file: ReturnType<typeof readProjectFile>
    try {
      file = readProjectFile(a.data)
    } catch (e) {
      const about = headerOf(a.data)
      if (!about) throw e
      return { ok: false, error: (e as Error).message, about, warnings: ['The about section is not checked against the design, because the file does not open here.'] }
    }
    const off = aboutMismatch(file.about, file.doc)
    const empty = JSON.stringify(ctx.doc) === JSON.stringify(emptyDoc())
    return {
      ok: true,
      about: { name: file.about?.name, ...aboutOf(file.doc), saved_at: file.about?.saved_at },
      design: { features: file.doc.features.length, parameters: file.doc.parameters.length, checks: file.doc.checks.length, components: file.doc.pcb?.components.length ?? 0, operations: file.ops.length },
      open_design: { design_version: versionLabel(aboutOf(ctx.doc)), empty },
      ...(empty ? { message: `The file is ${versionLabel(aboutOf(file.doc))}; the open design is empty.` } : relate(file.doc, ctx.doc)),
      ...(off.length ? { warnings: [mismatchText(off)] } : {}),
    }
  },
})
