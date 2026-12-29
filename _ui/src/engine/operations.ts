// Shared execution boundaries for the browser, agents, imports and tests.
import { emptyDoc, type Doc } from './doc'
import type { BuildResult } from './kernel/types'
import { applyOp, command, parseArgs, type Ctx, type KernelAPI, type Op } from './registry'

export function requireHealthyHistory(ctx: Pick<Ctx, 'recovery'>) {
  if (ctx.recovery) throw new Error(`design recovery required at operation ${ctx.recovery.seq}: ${ctx.recovery.error}; reload with a compatible Ket build or undo to operation ${ctx.recovery.last_good_seq}. Exports are blocked so an incomplete design cannot be manufactured.`)
}

/** Prepare on a scratch document. No operation reaches storage until all steps succeed. */
export async function prepareOperation(ctx: Ctx, op: Op, kernelFor: (doc: Doc) => KernelAPI): Promise<Op> {
  const def = command(op.cmd)
  if (!def || def.kind !== 'mutate') throw new Error(`"${op.cmd}" is not a change command; batches accept mutations only`)
  const args = parseArgs(def, op.args)
  if (op.cmd !== 'batch') return { cmd: op.cmd, args: def.prepare ? await def.prepare(ctx, args as never) : args }
  let doc = ctx.doc
  const prepared: Op[] = []
  for (const [i, step] of (args as { steps: Op[] }).steps.entries()) {
    try {
      if (step.cmd === 'batch') throw new Error('batches cannot be nested')
      if (step.cmd === 'restore_version') throw new Error('restore_version replaces the whole design: call it on its own, then batch the changes on top')
      const current = { ...ctx, doc, kernel: kernelFor(doc), projectOps: [...(ctx.projectOps ?? []), ...prepared] }
      const next = await prepareOperation(current, step, kernelFor)
      doc = applyOp(doc, next).doc
      prepared.push(next)
    } catch (error) {
      throw new Error(`step ${i + 1} (${step.cmd}) failed, nothing was changed: ${(error as Error).message}`)
    }
  }
  return { cmd: 'batch', args: { steps: prepared } }
}

export interface ReplayFailure {
  seq: number
  cmd: string
  error: string
  last_good_seq: number
}

export interface ReplayOptions {
  /** The document at an earlier revision of the same log: replay goes on from there instead of from operation 1. */
  from?: { seq: number; doc: Doc }
  /** Also return the documents of this many last revisions, to start a later replay from. */
  trail?: number
}

/** Stop at the first bad op. Never silently construct a different design by skipping it. */
export function replayOperations(operations: { seq: number; op: Op }[], head: number, options: ReplayOptions = {}) {
  const from = options.from && options.from.seq <= head ? options.from : undefined
  let doc = from?.doc ?? emptyDoc(), lastGood = from?.seq ?? 0
  const summaries: { seq: number; summary: string }[] = []
  const trail: { seq: number; doc: Doc }[] = []
  let failure: ReplayFailure | undefined
  for (const item of operations) {
    if (item.seq > head) break
    if (from && item.seq <= from.seq) continue
    try {
      if (item.seq !== lastGood + 1) throw new Error(`missing operation ${lastGood + 1}; reload the project history`)
      const result = applyOp(doc, item.op)
      doc = result.doc
      lastGood = item.seq
      summaries.push({ seq: item.seq, summary: result.summary })
      if (options.trail && item.seq > head - options.trail) trail.push({ seq: item.seq, doc })
    } catch (error) {
      failure = { seq: item.seq, cmd: item.op.cmd, error: (error as Error).message, last_good_seq: lastGood }
      break
    }
  }
  if (!failure && lastGood < head) failure = { seq: lastGood + 1, cmd: '(missing)', error: `missing operation ${lastGood + 1}; reload the project history`, last_good_seq: lastGood }
  return { doc, summaries, failure, trail }
}

/** Feature names an op names directly (name, names), in every step of a batch. */
export function touchedNames(op: Op): Set<string> {
  const out = new Set<string>()
  const steps = op.cmd === 'batch' || op.cmd === 'finish_module' ? ((op.args as { steps?: { args?: unknown }[] })?.steps ?? []) : [{ args: op.args }]
  for (const s of steps) {
    const a = s.args as { name?: unknown; names?: unknown } | undefined
    if (typeof a?.name === 'string') out.add(a.name)
    if (Array.isArray(a?.names)) for (const n of a.names) if (typeof n === 'string') out.add(n)
  }
  return out
}

/** The answer of a mutation: what changed and how the model builds now. */
export function mutationReport(summary: string, seq: number, build: BuildResult | undefined, op: Op) {
  if (!build) return { ok: false, change: summary, seq, error: 'the kernel failed to build' }
  const touched = touchedNames(op)
  const failed = build.features.filter((f) => !f.ok)
  const others = build.features.filter((f) => f.warnings?.length && !touched.has(f.name))
  return {
    ok: build.ok,
    change: summary,
    seq,
    parameter_error: build.parameterError,
    features: build.features
      .filter((f) => touched.has(f.name))
      .map((f) => ({ name: f.name, ok: f.ok, bbox: f.bbox, volume: f.volume, ...(f.info ? { info: f.info } : {}), error: f.error, warnings: f.warnings })),
    failed: failed.length ? failed.map((f) => ({ name: f.name, error: f.error })) : undefined,
    warnings: others.length ? others.map((f) => ({ name: f.name, warnings: f.warnings })) : undefined,
    bodies: build.bodies,
  }
}
