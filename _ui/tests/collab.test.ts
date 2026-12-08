// Working together: which changes go on top of a design someone else changed
// meanwhile, whose changes are whose, and accepting a proposal on a newer design.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, type Op } from '../src/engine'
import { isAgent, ownedBy, rebaseOps, retryable, sleepVictim } from '../src/lib/collab'
import './setup'

const op = (cmd: string, args: unknown): Op => ({ cmd, args: parseArgs(command(cmd)!, args) })

describe('collaboration', () => {
  it('retries only changes whose arguments do not come from the old design', () => {
    expect(retryable(op('box', { name: 'a', size: [10, 10, 10] }))).toBe(true)
    expect(retryable(op('set_parameters', { parameters: [{ name: 'w', expr: 2 }] }))).toBe(true)
    // autoroute computes its tracks from the board it saw.
    expect(command('autoroute')?.prepare).toBeDefined()
    expect(retryable({ cmd: 'autoroute', args: {} })).toBe(false)
    expect(retryable({ cmd: 'batch', args: { steps: [op('box', { name: 'a', size: [1, 1, 1] }), { cmd: 'autoroute', args: {} }] } })).toBe(false)
    expect(retryable({ cmd: 'nope', args: {} })).toBe(false)
  })

  it('knows whose changes a person may undo', () => {
    const ana = ownedBy('user:ana')
    expect(ana('user:ana')).toBe(true)
    expect(ana('mcp:s1@ana')).toBe(true)
    expect(ana('mcp:s1@anabel')).toBe(false)
    expect(ana('user:bob')).toBe(false)
    expect(ana('ai:conv')).toBe(false)
    expect(ana('ai:conv@ana')).toBe(true)
    // Without accounts everything is the one user's.
    expect(ownedBy('user')('mcp:s1')).toBe(true)
    expect(ownedBy('user')('user:bob')).toBe(true)
    expect(isAgent('mcp:s1@ana') && isAgent('ai:c') && !isAgent('user:ana')).toBe(true)
  })

  it('replays a proposal on a newer design, and names the change that no longer applies', () => {
    const main = [
      { seq: 1, op: op('box', { name: 'base', size: [20, 20, 5] }) },
      { seq: 2, op: op('box', { name: 'other', size: [5, 5, 5] }) },
    ]
    const doc = rebaseOps(main, 2, [op('box', { name: 'lid', size: [20, 20, 2] })])
    expect(doc.features.map((f) => f.name)).toEqual(['base', 'other', 'lid'])

    // Someone else already added a feature called "lid" on main.
    const taken = [...main, { seq: 3, op: op('box', { name: 'lid', size: [1, 1, 1] }) }]
    expect(() => applyOp(rebaseOps(taken, 3, []), op('box', { name: 'lid', size: [1, 1, 1] }))).toThrow()
    expect(() => rebaseOps(taken, 3, [op('box', { name: 'lid', size: [20, 20, 2] })])).toThrow(/change 1 \(box\) no longer applies/)
    expect(rebaseOps([], 0, []).features).toEqual(emptyDoc().features)
  })
})

describe('get_history', () => {
  it('names who made each change and when, newest first and by author', async () => {
    const ops = [op('box', { name: 'a', size: [1, 1, 1] }), op('box', { name: 'b', size: [1, 1, 1] }), op('box', { name: 'c', size: [1, 1, 1] })]
    const projectLog = [
      { author: 'user:ana', name: 'ana', at: '2026-12-08T10:00:00Z' },
      { author: 'mcp:s1@ana', name: 'lid-agent', at: '2026-12-08T10:05:00Z', message: 'lid' },
      { author: 'user:bob', name: 'bob', at: '2026-12-08T10:10:00Z' },
    ]
    const def = command('get_history')!
    const run = (args: unknown) => def.run!({ doc: emptyDoc(), projectOps: ops, projectLog, revision: 3 } as never, parseArgs(def, args) as never) as { operations: { seq: number; by?: string; at?: string; message?: string }[]; total: number }
    const all = run({})
    expect(all.operations.map((o) => o.by)).toEqual(['ana', 'lid-agent', 'bob'])
    expect(all.operations[1]).toMatchObject({ seq: 2, at: '2026-12-08T10:05:00Z', message: 'lid' })
    expect(run({ newest: true, limit: 1 }).operations).toMatchObject([{ seq: 3, by: 'bob' }])
    const lid = run({ author: 'lid-agent' })
    expect(lid.total).toBe(1)
    expect(lid.operations[0].seq).toBe(2)
  })
})

describe('tabs', () => {
  it('puts a proposal tab or an agent\'s tab to sleep only as a last resort', () => {
    const t = (id: string, used: number, extra: { agent?: boolean; branch?: string } = {}) => ({ id, used, agent: false, ...extra })
    const shown = t('shown', 0)
    const proposal = t('p@b', 1, { branch: 'b' })
    const busy = t('busy', 2, { agent: true })
    const old = t('old', 3)
    expect(sleepVictim([shown, proposal, busy, old], shown)?.id).toBe('old')
    expect(sleepVictim([shown, proposal, busy], shown)?.id).toBe('p@b')
    expect(sleepVictim([shown, busy], shown)?.id).toBe('busy')
    expect(sleepVictim([shown], shown)).toBeUndefined()
  })
})
