import type { MeshData } from './kernel'

// Keep the copied attributes and the transfer list in sync. Transferring even
// one cached attribute detaches it and breaks the next unchanged build.
const attributes = ['vertices', 'normals', 'triangles', 'edges', 'edgeGroups', 'faceGroups'] as const

/** A mesh the receiver already holds (same key): only what can differ without a new key is sent. */
export type ReusedMesh = Omit<MeshData, (typeof attributes)[number] | 'colors'> & { reused: true }
export type SentMesh = MeshData | ReusedMesh

/** have: keys of the meshes the receiver kept from the build before. One changed parameter does not copy every body again. */
export function meshTransfer(meshes: MeshData[], have?: ReadonlySet<string>) {
  const transfer: ArrayBuffer[] = []
  const out = meshes.map((mesh): SentMesh => {
    if (have?.has(mesh.key)) {
      const rest: Partial<MeshData> = { ...mesh }
      for (const key of attributes) delete rest[key]
      delete rest.colors
      return { ...(rest as Omit<MeshData, (typeof attributes)[number] | 'colors'>), reused: true }
    }
    const copy = { ...mesh }
    if (mesh.colors) {
      const colors = mesh.colors.slice()
      Object.assign(copy, { colors })
      transfer.push(colors.buffer)
    }
    for (const key of attributes) {
      const data = mesh[key].slice()
      Object.assign(copy, { [key]: data })
      transfer.push(data.buffer)
    }
    return copy
  })
  return { meshes: out, transfer }
}

/** The receiving side: reused meshes take their geometry from the build before. */
export function restoreMeshes(sent: SentMesh[], previous: MeshData[]): MeshData[] {
  if (!sent.some((m) => 'reused' in m)) return sent as MeshData[]
  const held = new Map(previous.map((m) => [m.key, m]))
  return sent.map((m) => {
    if (!('reused' in m)) return m
    const old = held.get(m.key)
    if (!old) throw new Error(`the kernel reused the mesh of "${m.name}", which this page no longer holds; retry to rebuild the view`)
    const { reused: _reused, ...rest } = m
    const mesh: MeshData = { ...rest, vertices: old.vertices, normals: old.normals, triangles: old.triangles, edges: old.edges, edgeGroups: old.edgeGroups, faceGroups: old.faceGroups }
    if (old.colors) mesh.colors = old.colors
    return mesh
  })
}
