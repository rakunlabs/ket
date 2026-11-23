import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyDoc } from '../src/engine/doc'
import { HEAP_LIMIT, KernelClient } from '../src/lib/kernel-client'

vi.mock('../src/lib/api', () => ({ base: '' }))
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

class FakeWorker {
  static workers: FakeWorker[] = []
  onmessage?: (ev: { data: unknown }) => void
  onerror?: (ev: { message: string }) => void
  messages: { id: number; type: string }[] = []
  terminated = false
  constructor() { FakeWorker.workers.push(this) }
  postMessage(message: { id: number; type: string }) { this.messages.push(message) }
  terminate() { this.terminated = true }
  answer(result: unknown) { this.onmessage?.({ data: { id: this.messages.at(-1)!.id, ok: true, result } }) }
}

describe('kernel executor recovery', () => {
  let client: KernelClient
  beforeEach(() => {
    vi.useFakeTimers()
    FakeWorker.workers = []
    vi.stubGlobal('Worker', FakeWorker)
    vi.stubGlobal('location', { origin: 'http://localhost' })
    client = new KernelClient()
  })
  afterEach(() => { client.dispose(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('rejects interrupted work, clears its timeout and starts a fresh worker', async () => {
    const pending = client.build(emptyDoc())
    const failed = expect(pending).rejects.toThrow(/cancelled/)
    await flush()
    client.restart()
    await failed
    expect(FakeWorker.workers[0].terminated).toBe(true)
    expect(FakeWorker.workers).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
    const result = client.build(emptyDoc())
    await flush()
    FakeWorker.workers[1].answer({ build: { ok: true }, meshes: [], sketches: [] })
    expect((await result).build.ok).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds a stuck task and does not loop on worker script failures', async () => {
    let pending = client.build(emptyDoc())
    const timed = expect(pending).rejects.toThrow(/exceeded 300 seconds/)
    await flush()
    await vi.advanceTimersByTimeAsync(300_000)
    await timed
    expect(FakeWorker.workers).toHaveLength(2)
    pending = client.build(emptyDoc())
    const failed = expect(pending).rejects.toThrow(/failed/)
    await flush()
    FakeWorker.workers[1].onerror?.({ message: 'script unavailable' })
    await failed
    expect(FakeWorker.workers).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a document build and its query atomic against concurrent previews', async () => {
    const a = emptyDoc(), b = emptyDoc()
    const measured = client.api(a).measure('part')
    const other = client.build(b)
    await flush()
    const worker = FakeWorker.workers[0]
    expect(worker.messages.at(-1)!.type).toBe('build')
    worker.answer({ build: { ok: true }, meshes: [], sketches: [] })
    await flush()
    // Previously build B could run here and make A's measure read B instead.
    expect(worker.messages.at(-1)!.type).toBe('measure')
    worker.answer({ volume: 12 })
    expect(await measured).toEqual({ volume: 12 })
    await flush()
    expect(worker.messages.at(-1)!.type).toBe('build')
    worker.answer({ build: { ok: true }, meshes: [], sketches: [] })
    await other
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replaces a worker whose WebAssembly heap grew past the limit before the next build', async () => {
    const first = client.build(emptyDoc())
    await flush()
    FakeWorker.workers[0].answer({ build: { ok: true }, meshes: [], sketches: [], heap: HEAP_LIMIT + 1 })
    await first
    expect(FakeWorker.workers).toHaveLength(1)
    const next = client.build(emptyDoc())
    await flush()
    expect(FakeWorker.workers[0].terminated).toBe(true)
    expect(FakeWorker.workers).toHaveLength(2)
    FakeWorker.workers[1].answer({ build: { ok: true }, meshes: [], sketches: [], heap: 1 })
    expect((await next).build.ok).toBe(true)
    const again = client.build(emptyDoc())
    await flush()
    FakeWorker.workers[1].answer({ build: { ok: true }, meshes: [], sketches: [] })
    await again
    expect(FakeWorker.workers).toHaveLength(2)
  })

  it('tells the worker what it holds, and keeps the bodies and board that did not change', async () => {
    const mesh = (key: string) => ({ name: key, key, vertices: new Float32Array([1, 2, 3]), normals: new Float32Array(3), triangles: new Uint32Array(3), edges: new Float32Array(0), edgeGroups: new Uint32Array(0), faceGroups: new Uint32Array(2) })
    const board = { board: {}, ratsnest: {}, zones: [], teardrops: [] }
    const first = client.build(emptyDoc())
    await flush()
    const worker = FakeWorker.workers[0]
    expect((worker.messages.at(-1) as { have?: unknown }).have).toBeUndefined()
    worker.answer({ build: { ok: true }, meshes: [mesh('a'), mesh('b')], sketches: [], board, boardRev: 'w:1' })
    const one = await first

    const second = client.build(emptyDoc())
    await flush()
    expect((worker.messages.at(-1) as { have?: unknown }).have).toEqual({ meshes: ['a', 'b'], board: 'w:1' })
    worker.answer({ build: { ok: true }, meshes: [{ name: 'a', key: 'a', color: '#c4372f', reused: true }, mesh('c')], sketches: [], boardRev: 'w:1' })
    const two = await second
    expect(two.meshes[0].vertices).toBe(one.meshes[0].vertices)
    expect(two.meshes[0].color).toBe('#c4372f')
    expect(two.meshes.map((m) => m.key)).toEqual(['a', 'c'])
    expect(two.board).toBe(one.board)

    // A restarted worker knows nothing of what the page holds.
    client.restart()
    void client.build(emptyDoc()).catch(() => undefined)
    await flush()
    expect((FakeWorker.workers[1].messages.at(-1) as { have?: unknown }).have).toBeUndefined()
  })

  it('answers board queries from the build, and asks for DRC once per board revision', async () => {
    const doc = emptyDoc()
    const board = { board: {}, ratsnest: {}, zones: [], teardrops: [] }
    const api = client.api(doc)
    const plain = api.board()
    await flush()
    const worker = FakeWorker.workers[0]
    worker.answer({ build: { ok: true }, meshes: [], sketches: [], board, boardRev: 'w:1' })
    expect(await plain).toBe(board)
    expect(await api.board()).toBe(board)
    expect(worker.messages).toHaveLength(1)

    const checked = api.board({ drc: true })
    await flush()
    expect(worker.messages.at(-1)!.type).toBe('board')
    worker.answer({ ...board, drc: [] })
    expect((await checked)!.drc).toEqual([])
    expect((await api.board({ drc: true }))!.drc).toEqual([])
    expect(worker.messages).toHaveLength(2)
  })
})
