import * as R from 'replicad'
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, type Doc } from '../src/engine'
import { BuildCache, hashKey, keepable } from '../src/engine/build-store'
import { Kernel } from '../src/engine/kernel'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
const set = (doc: Doc, name: string, expr: number) => run(doc, 'set_parameters', { parameters: [{ name, expr }] })

function nutAndBolt(): Doc {
  let d = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'gap', expr: 0.3 }, { name: 'len', expr: 40 }, { name: 'time', expr: 0 }, { name: 'len2', expr: 'len/2' }] })
  d = run(d, 'thread', { name: 'bolt', kind: 'external', d: 12, pitch: 2, length: 'len' })
  d = run(d, 'box', { name: 'block', size: [24, 24, 10], translate: [0, 0, 'len2'] })
  d = run(d, 'thread', { name: 'tool', kind: 'internal', d: 12, pitch: 2, length: 14, clearance: 'gap', translate: [0, 0, 'len2 - 2'] })
  d = run(d, 'boolean', { name: 'nut', op: 'cut', target: 'block', tools: ['tool'] })
  return run(d, 'set_checks', { checks: [{ name: 'free', kind: 'min_distance', a: 'nut', b: 'bolt', min: 0.05 }] })
}
const volume = (r: ReturnType<Kernel['build']>, n: string) => r.features.find((f) => f.name === n)!.volume!

describe('build store', () => {
  it('opens a design from kept shapes, with the same result, and builds on them', () => {
    const doc = nutAndBolt()
    const k = new Kernel()
    k.store = new BuildCache()
    const first = k.build(doc)
    const meshes = k.meshes(first)
    const checks = k.checks(doc)
    expect(k.store.newShapes.size).toBeGreaterThan(1)

    const again = new Kernel()
    again.store = new BuildCache()
    const want = again.storeKeys(doc)
    for (const key of k.store.newShapes.keys()) expect(want.shapes).toContain(key)
    for (const key of k.store.newMeshes.keys()) expect(want.meshes).toContain(key)
    again.store.shapes = new Map(k.store.newShapes)
    again.store.meshes = new Map(k.store.newMeshes)
    const second = again.build(doc)
    expect(again.store.shapes.size).toBe(0)
    expect(second.bodies).toEqual(first.bodies)
    expect(second.features.map((f) => [f.name, f.ok, f.volume, f.faces, f.bbox])).toEqual(first.features.map((f) => [f.name, f.ok, f.volume, f.faces, f.bbox]))
    expect(again.meshes(second).map((m) => [m.name, m.triangles.length > 0])).toEqual(meshes.map((m) => [m.name, true]))
    again.store.pairs = new Map(k.store.newPairs)
    const plain = (list: typeof checks) => list.map(({ ms: _ms, ...c }) => c)
    expect(plain(again.checks(doc))).toEqual(plain(checks))

    const wider = set(doc, 'gap', 0.5)
    expect(volume(again.build(wider), 'nut')).toBeCloseTo(volume(new Kernel().build(wider), 'nut'), 1)
  }, 120_000)

  it('rebuilds what uses a parameter, and only that', () => {
    const doc = nutAndBolt()
    const k = new Kernel()
    k.build(doc)
    const shape = (n: string) => k.cache.get(n)!.shape
    const [bolt, nut] = [shape('bolt'), shape('nut')]
    k.build(set(doc, 'time', 3))
    expect(shape('bolt')).toBe(bolt)
    expect(shape('nut')).toBe(nut)
    k.build(set(doc, 'gap', 0.4))
    expect(shape('bolt')).toBe(bolt)
    expect(shape('nut')).not.toBe(nut)
    // Through another parameter.
    k.build(set(set(doc, 'gap', 0.4), 'len', 50))
    expect(shape('bolt')).not.toBe(bolt)
    expect(k.lastBuild!.features.find((f) => f.name === 'block')!.bbox![0][2]).toBeCloseTo(25, 6)
  }, 120_000)

  it('does not keep what its key cannot describe', () => {
    expect(keepable('[{"type":"import","url":"https://x/a.step"}]')).toBe(false)
    expect(keepable('uncached:3')).toBe(false)
    expect(keepable('[{"type":"thread"}]')).toBe(true)
    expect(hashKey('a')).not.toBe(hashKey('b'))
  })
})

describe('thread solids', () => {
  // At some of these lengths OpenCascade's fuse used to lose the ridge and leave a plain rod.
  it('keeps the ridge at every length, short or long, as one closed solid', () => {
    let doc = emptyDoc()
    const lengths = [4, 22.3, 24, 47.3, 130]
    for (const [i, length] of lengths.entries()) doc = run(doc, 'thread', { name: `t${i}`, kind: 'external', d: 20, pitch: 5, length, translate: [30 * i, 0, 0] })
    const k = new Kernel()
    const r = k.build(doc)
    for (const [i, length] of lengths.entries()) {
      const f = r.features[i]
      expect(f.error).toBeUndefined()
      expect(f.volume! / length).toBeGreaterThan(230)
      expect(f.volume! / length).toBeLessThan(245)
      expect(f.bbox![1][2] - f.bbox![0][2]).toBeCloseTo(length, 2)
      expect(new (R.getOC().BRepCheck_Analyzer)((k.cache.get(f.name)!.shape as R.Shape3D).wrapped, true, false).IsValid()).toBe(true)
    }
  }, 120_000)
})
