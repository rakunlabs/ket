import { describe, expect, it } from 'vitest'

import { command, emptyDoc, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { localKernel } from '../src/engine/registry'
import './setup'

async function handbook(args: unknown) {
  const doc = emptyDoc()
  const c = command('handbook')!
  return (await c.run!({ doc, kernel: localKernel(new Kernel(), doc) }, parseArgs(c, args) as never)) as Record<string, unknown>
}

describe('handbook', () => {
  it('lists topics and reads one', async () => {
    const list = (await handbook({})) as { topics: { topic: string }[] }
    expect(list.topics.map((t) => t.topic)).toEqual(expect.arrayContaining(['rules', 'actuators', 'kinematics', 'sizing', 'workflows']))
    const rules = (await handbook({ topic: 'rules' })) as { text: string }
    expect(rules.text).toMatch(/stall/)
  })

  it('finds paragraphs and explains misses', async () => {
    const r = (await handbook({ find: 'PCA9685 address' })) as { hits: { topic: string }[] }
    expect(r.hits.some((h) => h.topic === 'electronics')).toBe(true)
    await expect(handbook({ topic: 'nope' })).rejects.toThrow(/topics are/)
    await expect(handbook({ find: 'zzqqxx' })).rejects.toThrow(/nothing matches/)
  })
})
