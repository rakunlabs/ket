// Versions of the design: every operation makes one. Going back to an
// earlier one is a new operation on top, so nobody's work leaves the history
// and undo brings the newer design back.
import { z } from 'zod'

import type { Doc } from './doc'
import { diffDocs } from './diff'
import { replayOperations, requireHealthyHistory } from './operations'
import { readProjectFile, writeProjectFile } from './project-file'
import { define, type Ctx, type Op } from './registry'

function log(ctx: Ctx): Op[] {
  if (!ctx.projectOps) throw new Error('versions need an open Ket project session')
  requireHealthyHistory(ctx)
  return ctx.projectOps
}

function docAt(ops: Op[], revision: number): Doc {
  if (revision > ops.length) throw new Error(`there is no version ${revision}: the design is at version ${ops.length}; get_history lists them`)
  const r = replayOperations(ops.map((op, i) => ({ seq: i + 1, op })), revision)
  if (r.failure) throw new Error(`version ${revision} does not replay (operation ${r.failure.seq}: ${r.failure.error})`)
  return r.doc
}

define({
  name: 'compare_versions',
  group: 'query',
  kind: 'query',
  description:
    'What differs between two versions of the design (a version is the revision number get_history lists as seq): parameters, features, sketches, checks, materials, board parts and nets added, removed or changed. to defaults to the current design. Use it before restore_version (from: the current version, to: the old one shows what restoring changes) and to see what a run of edits did. Version 0 is the empty project.',
  args: z.object({
    from: z.number().int().min(0).describe('Version to start from'),
    to: z.number().int().min(0).optional().describe('Version to compare with (default: the current one)'),
  }),
  examples: [{ from: 12 }, { from: 20, to: 12 }],
  run(ctx, a) {
    const ops = log(ctx)
    const to = a.to ?? ops.length
    const changes = diffDocs(docAt(ops, a.from), docAt(ops, to))
    return { from: a.from, to, current: ops.length, same: !changes.length, changes }
  },
})

define({
  name: 'restore_version',
  group: 'project',
  kind: 'mutate',
  description:
    'Bring back the whole design as it was at an earlier version (a seq of get_history), as one new change on top: the history keeps everything made since, and undo returns to it. It drops the later work of everyone from the current design, so look at compare_versions first and restore only when the user asked for it; to take back your own last change use undo, to fix one thing change that thing. Not inside a batch.',
  args: z.object({
    revision: z.number().int().min(1).describe('The version to bring back (seq in get_history)'),
    data: z.string().optional(),
  }),
  internal: ['data'],
  examples: [{ revision: 12 }],
  async prepare(ctx, a) {
    const ops = log(ctx)
    if (a.revision === ops.length) throw new Error(`the design is already at version ${a.revision}`)
    if (!diffDocs(ctx.doc, docAt(ops, a.revision)).length) throw new Error(`version ${a.revision} is the same design as the current one; nothing to restore`)
    return { revision: a.revision, data: writeProjectFile(ops.slice(0, a.revision)) }
  },
  apply(_doc, a) {
    if (!a.data) throw new Error('restore_version needs an open Ket project session, which reads the old version from the history')
    const { doc } = readProjectFile(a.data)
    return { doc, summary: `restored version ${a.revision}: ${doc.features.length} features` }
  },
})
