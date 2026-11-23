import { expect, it } from 'vitest'
import { applyOp, emptyDoc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import type { MeshData } from '../src/engine/kernel'
import { meshTransfer, restoreMeshes } from '../src/engine/mesh-transfer'
import './setup'

it('can transfer repeated cached builds without detaching any cached mesh attribute', () => {
  const doc = applyOp(emptyDoc(), { cmd: 'box', args: { name: 'case', size: [20, 15, 10] } }).doc
  const kernel = new Kernel()
  const cached = kernel.meshes(kernel.build(doc))[0]
  const keys = ['vertices', 'normals', 'triangles', 'edges', 'edgeGroups', 'faceGroups'] as const
  const originals = keys.map((key) => Array.from(cached[key]))
  for (let i = 0; i < 3; i++) {
    const { meshes, transfer } = meshTransfer(kernel.meshes(kernel.build(doc)))
    const received = structuredClone(meshes, { transfer }) as MeshData[]
    for (const [index, key] of keys.entries()) {
      expect((meshes as MeshData[])[0][key].byteLength).toBe(0)
      expect(Array.from(received[0][key])).toEqual(originals[index])
      expect(Array.from(cached[key])).toEqual(originals[index])
    }
  }
}, 120_000)

it('does not send again the bodies the page already holds', () => {
  let doc = applyOp(emptyDoc(), { cmd: 'box', args: { name: 'case', size: [20, 15, 10] } }).doc
  doc = applyOp(doc, { cmd: 'box', args: { name: 'lid', size: [20, 15, 2], translate: [0, 0, 12] } }).doc
  const kernel = new Kernel()
  const first = meshTransfer(kernel.meshes(kernel.build(doc)))
  const held = structuredClone(first.meshes, { transfer: first.transfer }) as MeshData[]

  // Only the lid changes: one body crosses, the other keeps its buffers.
  doc = applyOp(doc, { cmd: 'box', args: { name: 'lid', size: [20, 15, 3], translate: [0, 0, 12], replace: true } }).doc
  const next = meshTransfer(kernel.meshes(kernel.build(doc)), new Set(held.map((m) => m.key)))
  expect(next.meshes.map((m) => 'reused' in m)).toEqual([true, false])
  expect(next.transfer).toHaveLength(6)
  const shown = restoreMeshes(structuredClone(next.meshes, { transfer: next.transfer }), held)
  expect(shown[0].vertices).toBe(held[0].vertices)
  expect(shown[0].name).toBe('case')
  expect(shown[1].vertices).not.toBe(held[1].vertices)
  expect(shown[1].vertices.length).toBeGreaterThan(0)

  // A page that lost its copy says so instead of drawing an empty body.
  expect(() => restoreMeshes(next.meshes, [])).toThrow(/no longer holds/)
}, 120_000)
