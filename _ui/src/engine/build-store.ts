// Built geometry kept in the browser (IndexedDB), so opening a design again
// reads its slow solids and display meshes instead of building them. An
// entry is found by the feature's build key (its definition, the parameters
// it uses and its inputs), so a changed design never gets an old shape; a
// new version of Ket starts empty, since its code may build differently.
// Everything here is optional: without IndexedDB the kernel just builds.

import type { FeatureStatus, MeshData } from './kernel/types'

export interface StoredShape {
  brep: string
  status: FeatureStatus
}
export type StoredMesh = Pick<MeshData, 'vertices' | 'normals' | 'triangles' | 'edges' | 'edgeGroups' | 'faceGroups'>

/** What the kernel reads during a (synchronous) build, and what it made that is worth keeping. */
export class BuildCache {
  shapes = new Map<string, StoredShape>()
  meshes = new Map<string, StoredMesh>()
  newShapes = new Map<string, StoredShape>()
  newMeshes = new Map<string, StoredMesh>()
  /** Slow distances and overlaps of two bodies (checks). */
  pairs = new Map<string, number>()
  newPairs = new Map<string, number>()
}

/** Faster than this is not worth a read from disk. */
export const WORTH_MS = 60

/** Whether a build key says everything about the shape: a file behind a URL can change, and a failed key never matches. */
export const keepable = (key: string) => !key.includes('"url"') && !key.includes('uncached:') && !key.includes('"type":"import"') && !key.includes('"type":"brick')

export const BUILD_DB = 'ket-builds'
const MAX_BYTES = 300e6

type Kind = 's' | 'm' | 'p'
interface Row {
  id: string
  /** The whole key: the id is only a hash. */
  key: string
  value: StoredShape | StoredMesh | number
}
interface Meta {
  id: string
  version: string
  at: number
  bytes: number
}

/** A 106-bit hash (cyrb53 twice): keys carry every input's key and get long. */
export function hashKey(s: string): string {
  const half = (seed: number) => {
    let a = 0xdeadbeef ^ seed
    let b = 0x41c6ce57 ^ seed
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      a = Math.imul(a ^ c, 2654435761)
      b = Math.imul(b ^ c, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
  }
  return `${half(0)}.${half(7919)}`
}

const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve()
    t.onerror = t.onabort = () => reject(t.error ?? new Error('the build store failed'))
  })
const got = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error ?? new Error('the build store failed'))
  })

export class BuildStore {
  private constructor(
    private db: IDBDatabase,
    private version: string,
  ) {}

  static async open(version: string): Promise<BuildStore | undefined> {
    try {
      const req = indexedDB.open(BUILD_DB, 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('rows', { keyPath: 'id' })
        req.result.createObjectStore('meta', { keyPath: 'id' }).createIndex('at', 'at')
      }
      const store = new BuildStore(await got(req), version)
      // Signing out deletes the database: do not hold it open.
      store.db.onversionchange = () => store.db.close()
      return store
    } catch {
      return undefined
    }
  }

  private id = (kind: Kind, key: string) => `${kind}:${this.version}:${hashKey(key)}`

  /** Reads what there is for these keys into the cache. */
  async load(cache: BuildCache, shapes: string[], meshes: string[], pairs: string[] = []): Promise<void> {
    try {
      const t = this.db.transaction(['rows', 'meta'], 'readwrite')
      const rows = t.objectStore('rows')
      const meta = t.objectStore('meta')
      const read = async (kind: Kind, key: string) => {
        const id = this.id(kind, key)
        const row = (await got(rows.get(id))) as Row | undefined
        if (row?.key !== key) return
        if (kind === 's') cache.shapes.set(key, row.value as StoredShape)
        else if (kind === 'p') cache.pairs.set(key, row.value as number)
        else cache.meshes.set(key, row.value as StoredMesh)
        const m = (await got(meta.get(id))) as Meta | undefined
        if (m) meta.put({ ...m, at: Date.now() })
      }
      const end = done(t)
      await Promise.all([...shapes.map((k) => read('s', k)), ...meshes.map((k) => read('m', k)), ...pairs.map((k) => read('p', k)), end])
    } catch {
      // Closed or full: build instead.
    }
  }

  /** Keeps what the last builds made. */
  async save(cache: BuildCache): Promise<void> {
    const list = [...[...cache.newShapes].map(([key, value]) => ['s', key, value] as const), ...[...cache.newMeshes].map(([key, value]) => ['m', key, value] as const), ...[...cache.newPairs].map(([key, value]) => ['p', key, value] as const)]
    cache.newShapes.clear()
    cache.newMeshes.clear()
    cache.newPairs.clear()
    if (!list.length) return
    try {
      const t = this.db.transaction(['rows', 'meta'], 'readwrite')
      for (const [kind, key, value] of list) {
        const id = this.id(kind, key)
        const bytes = key.length + (typeof value === 'number' ? 8 : 'brep' in value ? value.brep.length : value.vertices.byteLength * 2 + value.triangles.byteLength + value.edges.byteLength)
        t.objectStore('rows').put({ id, key, value } satisfies Row)
        t.objectStore('meta').put({ id, version: this.version, at: Date.now(), bytes } satisfies Meta)
      }
      await done(t)
      await this.prune()
    } catch {
      // Closed or full: the next opening builds again.
    }
  }

  /** Drops entries of other versions, and the longest unused ones over the limit. */
  private async prune(): Promise<void> {
    const t = this.db.transaction(['rows', 'meta'], 'readwrite')
    const end = done(t)
    const all = ((await got(t.objectStore('meta').getAll())) as Meta[]).sort((a, b) => b.at - a.at)
    let bytes = 0
    for (const m of all) {
      const old = m.version !== this.version
      if (!old) bytes += m.bytes
      if (old || bytes > MAX_BYTES) {
        t.objectStore('rows').delete(m.id)
        t.objectStore('meta').delete(m.id)
      }
    }
    await end
  }
}
