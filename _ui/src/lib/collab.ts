// Working together on one project: whose changes are whose, which changes
// may go on top of a design someone else changed meanwhile, and replaying a
// proposal on a newer design.

import { applyOp, command, replayOperations, type Op } from '../engine'

/** Authors that are agents (MCP clients; "ai:" is the built-in chat of older versions), not people. */
export function isAgent(author: string) {
  return author.startsWith('mcp') || author.startsWith('ai:')
}

/** Which authors a person speaks for: themself and the agents working for them ("mcp:<session>@ana",
 *  "ai:<conversation>@ana"). Without accounts ("user") every author is. Same rule as the server's hub.OwnedBy. */
export function ownedBy(user: string) {
  if (!user || user === 'user') return () => true
  const name = user.replace(/^user:/, '')
  return (author: string) => author === user || (!!name && author.endsWith(`@${name}`))
}

/**
 * Whether a change can be put on top of a design that changed after it was
 * made: its arguments are what the user or agent asked for, so applying them
 * again is what they meant. Changes whose arguments were computed from the
 * old design by prepare (routes, imports, fetched parts) cannot.
 */
export function retryable(op: Op): boolean {
  const steps = op.cmd === 'batch' ? ((op.args as { steps?: Op[] }).steps ?? []) : [op]
  return steps.every((s) => {
    const def = command(s.cmd)
    return !!def && def.kind === 'mutate' && !def.prepare
  })
}

/**
 * Replays a proposal's own changes on top of main's current log, to accept
 * a proposal made on an older design. Throws, naming the change, when one no
 * longer applies; returns the resulting document otherwise.
 */
export function rebaseOps(main: { seq: number; op: Op }[], head: number, own: Op[]) {
  const replay = replayOperations(main, head)
  if (replay.failure) throw new Error(`the current design does not replay (operation ${replay.failure.seq}: ${replay.failure.error}); fix it before accepting`)
  let doc = replay.doc
  for (const [i, op] of own.entries()) {
    try {
      doc = applyOp(doc, op).doc
    } catch (e) {
      throw new Error(`the proposal's change ${i + 1} (${op.cmd}) no longer applies to the current design: ${(e as Error).message}. Reject it and ask for the proposal again.`)
    }
  }
  return doc
}

/**
 * The tab to put to sleep: never the one on screen. Tabs an agent works in
 * and proposal tabs (an agent works there between calls) only as a last
 * resort: the server wakes a sleeping one when the agent calls again, which
 * costs a reload. Least recently used first.
 */
export function sleepVictim<T extends { agent: boolean; branch?: string; used: number }>(live: T[], active: T | undefined): T | undefined {
  const candidates = live.filter((t) => t !== active)
  const idle = candidates.filter((t) => !t.agent && !t.branch)
  const quiet = candidates.filter((t) => !t.agent)
  return [...(idle.length ? idle : quiet.length ? quiet : candidates)].sort((a, b) => a.used - b.used)[0]
}
