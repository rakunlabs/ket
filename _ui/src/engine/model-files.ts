// Triangle model files: STL, OBJ, PLY, 3MF (and the zip container under it). Pure
// data in and out, no kernel: the kernel turns a TriMesh into a mesh body.

/** An indexed triangle mesh, in mm. */
export interface TriMesh {
  positions: Float32Array
  triangles: Uint32Array
  /**
   * Slicer paint per triangle, as in the 3MF (Bambu/Orca/Prusa paint_color,
   * paint_supports, paint_seam...): an index into paints, 0 = unpainted.
   */
  paint?: Uint32Array
  /** The distinct attribute strings paint indexes, e.g. 'paint_color="8"'; [0] is "". */
  paints?: string[]
}

// ── URLs ────────────────────────────────────────────────────────────────

/** decodeURIComponent that leaves a string with a stray "%" as it is. */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** The #fragment of an import URL (which object of a 3MF, which file of a zip). */
export function urlFragment(url: string): string {
  const i = url.indexOf('#')
  return i < 0 ? '' : safeDecode(url.slice(i + 1))
}

/** The file name at the end of a URL. */
export function urlFile(url: string): string {
  return safeDecode(fetchKey(url).split('/').pop() ?? '')
}

/** Where a URL is fetched from: a 3MF file once for all its #objects. */
export function fetchKey(url: string): string {
  const [base] = url.split('#')
  return /\.3mf$/i.test(base) ? base : url
}

// ── Zip ─────────────────────────────────────────────────────────────────

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

function crc32(b: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(stream))
  return new Uint8Array(await out.arrayBuffer())
}

/** Inflates a deflate-raw entry, stopping as soon as it grows past the size its directory gave. */
async function inflateAtMost(raw: Uint8Array, size: number, name: string): Promise<Uint8Array> {
  const reader = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const out = new Uint8Array(size)
  let at = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (at + value.length > size) {
      await reader.cancel()
      throw new Error(`zip entry ${name} inflates to more than its directory says; the file is damaged or a zip bomb`)
    }
    out.set(value, at)
    at += value.length
  }
  if (at !== size) throw new Error(`zip entry ${name} is damaged (inflates to ${at} bytes, not ${size})`)
  return out
}

export function isZip(b: ArrayBuffer | Uint8Array): boolean {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b)
  return u.length > 4 && u[0] === 0x50 && u[1] === 0x4b && u[2] === 0x03 && u[3] === 0x04
}

// A 3MF can hold a big mesh, but a small archive that inflates to gigabytes is a zip bomb.
const MAX_ENTRY = 1 << 30
const MAX_TOTAL = 2 ** 32

/** A 64-bit little-endian count or offset; archives past 2^53 bytes are refused. */
function big(dv: DataView, at: number): number {
  if (at + 8 > dv.byteLength) throw new Error('broken zip64 archive (a field points outside the file)')
  const v = dv.getBigUint64(at, true)
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('zip64 archive is too large to open')
  return Number(v)
}

/** The start of the data of the zip64 extra field (id 1) in an extra block, or undefined. */
function zip64Extra(dv: DataView, at: number, len: number): number | undefined {
  for (let q = at; q + 4 <= at + len; ) {
    const id = dv.getUint16(q, true)
    const n = dv.getUint16(q + 2, true)
    if (id === 1) return q + 4
    q += 4 + n
  }
  return undefined
}

/** The files of a zip by name; each is inflated when read. */
export function unzip(buf: ArrayBuffer | Uint8Array): Map<string, () => Promise<Uint8Array>> {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength)
  let end = -1
  for (let i = u.length - 22; i >= Math.max(0, u.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('not a zip file (no central directory)')
  let count = dv.getUint16(end + 10, true)
  let p = dv.getUint32(end + 16, true)
  let total = 0
  if (p === 0xffffffff || count === 0xffff) {
    // zip64: the locator right before the end record points at the zip64 end record.
    const loc = end - 20
    if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50) throw new Error('broken zip64 archive (no zip64 end locator)')
    const end64 = big(dv, loc + 8)
    if (end64 + 56 > u.length || dv.getUint32(end64, true) !== 0x06064b50) throw new Error('broken zip64 archive (no zip64 end record)')
    count = big(dv, end64 + 32)
    p = big(dv, end64 + 48)
  }
  const dec = new TextDecoder()
  const out = new Map<string, () => Promise<Uint8Array>>()
  for (let i = 0; i < count; i++) {
    if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip central directory')
    const method = dv.getUint16(p + 10, true)
    let size = dv.getUint32(p + 20, true)
    let unpacked = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    let local = dv.getUint32(p + 42, true)
    const name = dec.decode(u.subarray(p + 46, p + 46 + nameLen))
    if (unpacked === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      // zip64 extra field (id 1): only the fields that overflowed, in this order.
      const z = zip64Extra(dv, p + 46 + nameLen, extraLen)
      if (!z) throw new Error(`zip entry ${name} has 64-bit sizes but no zip64 field`)
      let k = 0
      if (unpacked === 0xffffffff) unpacked = big(dv, z + 8 * k++)
      if (size === 0xffffffff) size = big(dv, z + 8 * k++)
      if (local === 0xffffffff) local = big(dv, z + 8 * k++)
    }
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    total += unpacked
    if (unpacked > MAX_ENTRY || total > MAX_TOTAL) throw new Error(`the archive inflates to more than ${Math.round((unpacked > MAX_ENTRY ? MAX_ENTRY : MAX_TOTAL) / 2 ** 20)} MB (${name}); it is too large to open`)
    out.set(name, async () => {
      if (local + 30 > u.length) throw new Error(`zip entry ${name} points outside the archive`)
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
      if (start + size > u.length) throw new Error(`zip entry ${name} is cut off (the archive is truncated)`)
      const raw = u.subarray(start, start + size)
      if (method === 0) return raw
      if (method === 8) return inflateAtMost(raw, unpacked, name)
      throw new Error(`zip entry ${name} uses compression method ${method}; only stored and deflate are supported`)
    })
  }
  return out
}

/** A zip of the files, deflated (stored when the runtime cannot compress). */
export async function zipFiles(files: Record<string, string | Uint8Array>): Promise<Blob> {
  const enc = new TextEncoder()
  const canDeflate = typeof CompressionStream !== 'undefined'
  const entries: ZipEntry[] = []
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? enc.encode(content) : content
    entries.push({ name, data, packed: canDeflate ? await pipe(data, new CompressionStream('deflate-raw')) : data, method: canDeflate ? 8 : 0 })
  }
  return writeZip(entries)
}

/** A zip of the files, stored without compression (synchronous; small text files such as Gerbers). */
export function zipStored(files: Record<string, string | Uint8Array>): Blob {
  const enc = new TextEncoder()
  return writeZip(Object.entries(files).map(([name, content]) => {
    const data = typeof content === 'string' ? enc.encode(content) : content
    return { name, data, packed: data, method: 0 }
  }))
}

interface ZipEntry {
  name: string
  data: Uint8Array
  packed: Uint8Array
  method: 0 | 8
}

function writeZip(entries: ZipEntry[]): Blob {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const { name, data, packed, method } of entries) {
    const n = enc.encode(name)
    const crc = crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(8, method, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, packed.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, n.length, true)
    parts.push(new Uint8Array(local.buffer), n, packed)
    const c = new DataView(new ArrayBuffer(46))
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, 20, true)
    c.setUint16(6, 20, true)
    c.setUint16(10, method, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, packed.length, true)
    c.setUint32(24, data.length, true)
    c.setUint16(28, n.length, true)
    c.setUint32(42, offset, true)
    central.push(new Uint8Array(c.buffer), n)
    offset += 30 + n.length + packed.length
  }
  const size = central.reduce((s, b) => s + b.length, 0)
  if (offset > 0xfffffffe || entries.length > 0xfffe) throw new Error('the archive would be larger than 4 GB or hold more than 65534 files; export fewer or smaller bodies')
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' })
}

// ── STL ─────────────────────────────────────────────────────────────────

export function isBinarySTL(b: ArrayBuffer): boolean {
  if (b.byteLength < 84) return false
  const n = new DataView(b).getUint32(80, true)
  if (84 + n * 50 === b.byteLength) return true
  return !new TextDecoder().decode(new Uint8Array(b, 0, 5)).startsWith('solid')
}

/** STL triangles as a soup: three new vertices per triangle (weld before use). */
export function parseSTL(b: ArrayBuffer): TriMesh {
  if (isBinarySTL(b)) {
    const dv = new DataView(b)
    const n = dv.getUint32(80, true)
    if (84 + n * 50 > b.byteLength) throw new Error(`the STL says it has ${n} triangles but the file is too short`)
    const positions = new Float32Array(n * 9)
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50 + 12
      for (let k = 0; k < 9; k++) positions[i * 9 + k] = dv.getFloat32(o + k * 4, true)
    }
    return { positions, triangles: sequence(n * 3) }
  }
  const text = new TextDecoder().decode(b)
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g
  const pts: number[] = []
  for (let m = re.exec(text); m; m = re.exec(text)) pts.push(+m[1], +m[2], +m[3])
  const n = Math.floor(pts.length / 9)
  return { positions: Float32Array.from(pts.slice(0, n * 9)), triangles: sequence(n * 3) }
}

// ── OBJ ─────────────────────────────────────────────────────────────────

/**
 * Wavefront OBJ: v and f lines (v/vt/vn indices, negative = from the end),
 * polygons fanned into triangles; objects and groups are merged into one mesh.
 */
export function parseOBJ(b: ArrayBuffer | string): TriMesh {
  const text = (typeof b === 'string' ? b : new TextDecoder().decode(b)).replace(/\\\r?\n/g, ' ')
  const pos: number[] = []
  const tri: number[] = []
  let line = 0
  let bad = 0
  for (const raw of text.split(/\r?\n/)) {
    line++
    const l = raw.replace(/#.*/, '').trim()
    if (l.startsWith('v ') || l.startsWith('v\t')) {
      const v = l.slice(2).trim().split(/\s+/).map(Number)
      if (v.length < 3 || v.slice(0, 3).some((x) => !Number.isFinite(x))) throw new Error(`OBJ line ${line}: a vertex needs three numbers ("v x y z")`)
      pos.push(v[0], v[1], v[2])
    } else if (l.startsWith('f ') || l.startsWith('f\t')) {
      const n = pos.length / 3
      const idx = l.slice(2).trim().split(/\s+/).map((t) => {
        const i = parseInt(t.split('/')[0], 10)
        const k = i < 0 ? n + i : i - 1
        if (!Number.isFinite(i) || i === 0 || k < 0 || k >= n) throw new Error(`OBJ line ${line}: face index ${t} refers to no vertex (${n} so far)`)
        return k
      })
      if (idx.length < 3) {
        bad++
        continue
      }
      for (let i = 1; i + 1 < idx.length; i++) tri.push(idx[0], idx[i], idx[i + 1])
    }
  }
  if (!tri.length) throw new Error(`the OBJ has no faces (${pos.length / 3} vertices${bad ? `, ${bad} faces with fewer than 3 corners` : ''}); export it with faces, not as a point cloud or lines`)
  return { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) }
}

// ── PLY ─────────────────────────────────────────────────────────────────

const PLY_TYPES: Record<string, [number, string]> = {
  char: [1, 'Int8'], int8: [1, 'Int8'], uchar: [1, 'Uint8'], uint8: [1, 'Uint8'],
  short: [2, 'Int16'], int16: [2, 'Int16'], ushort: [2, 'Uint16'], uint16: [2, 'Uint16'],
  int: [4, 'Int32'], int32: [4, 'Int32'], uint: [4, 'Uint32'], uint32: [4, 'Uint32'],
  float: [4, 'Float32'], float32: [4, 'Float32'], double: [8, 'Float64'], float64: [8, 'Float64'],
}

/** Stanford PLY, ASCII or binary (little / big endian): vertex x, y, z and the face vertex lists (polygons fanned). */
export function parsePLY(b: ArrayBuffer): TriMesh {
  const bytes = new Uint8Array(b)
  // The header is ASCII up to "end_header\n"; the offset is found in the bytes (comments may hold non-UTF-8 bytes).
  const headEnd = (() => {
    const s = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)))
    const i = s.indexOf('end_header')
    if (!s.startsWith('ply') || i < 0) throw new Error('it is not a PLY file (no "ply" … "end_header" header)')
    const nl = s.indexOf('\n', i)
    if (nl < 0) throw new Error('the PLY header does not end with a line break after end_header')
    return { text: s.slice(0, i), offset: nl + 1 }
  })()
  let format = ''
  type Prop = { name: string; type: string; list?: { count: string; item: string } }
  const elements: { name: string; count: number; props: Prop[] }[] = []
  for (const l of headEnd.text.split(/\r?\n/)) {
    const t = l.trim().split(/\s+/)
    if (t[0] === 'format') format = t[1]
    else if (t[0] === 'element') elements.push({ name: t[1], count: Number(t[2]), props: [] })
    else if (t[0] === 'property' && elements.length) {
      const e = elements[elements.length - 1]
      if (t[1] === 'list') e.props.push({ name: t[4], type: 'list', list: { count: t[2], item: t[3] } })
      else e.props.push({ name: t[2], type: t[1] })
    }
  }
  const vert = elements.find((e) => e.name === 'vertex')
  const face = elements.find((e) => e.name === 'face')
  if (!vert) throw new Error('the PLY has no vertex element')
  if (!face || !face.count) throw new Error(`the PLY has no faces (${vert.count} vertices: a point cloud); mesh it first (MeshLab: Surface Reconstruction) and export it with faces`)
  const xi = ['x', 'y', 'z'].map((n) => vert.props.findIndex((p) => p.name === n))
  if (xi.some((i) => i < 0)) throw new Error('the PLY vertices have no x, y, z')
  const fi = face.props.findIndex((p) => p.list && (p.name === 'vertex_indices' || p.name === 'vertex_index'))
  if (fi < 0) throw new Error('the PLY faces have no vertex_indices list')
  const pos = new Float32Array(vert.count * 3)
  const tri: number[] = []
  const addFace = (idx: number[]) => {
    for (const i of idx) if (i < 0 || i >= vert.count) throw new Error(`a PLY face uses vertex ${i}, but there are ${vert.count}`)
    for (let i = 1; i + 1 < idx.length; i++) tri.push(idx[0], idx[i], idx[i + 1])
  }
  if (format === 'ascii') {
    const words = new TextDecoder().decode(bytes.subarray(headEnd.offset)).split(/\s+/).filter(Boolean)
    let w = 0
    const next = () => {
      if (w >= words.length) throw new Error('the PLY data ends early')
      return Number(words[w++])
    }
    for (const e of elements) {
      for (let r = 0; r < e.count; r++) {
        e.props.forEach((p, pi) => {
          if (p.list) {
            const n = next()
            const vals = Array.from({ length: n }, next)
            if (e === face && pi === fi) addFace(vals)
          } else {
            const v = next()
            if (e === vert) {
              const k = xi.indexOf(pi)
              if (k >= 0) pos[r * 3 + k] = v
            }
          }
        })
      }
    }
  } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
    const le = format === 'binary_little_endian'
    const dv = new DataView(b)
    let o = headEnd.offset
    const read = (type: string) => {
      const t = PLY_TYPES[type]
      if (!t) throw new Error(`unknown PLY property type "${type}"`)
      if (o + t[0] > dv.byteLength) throw new Error('the PLY data ends early')
      const v = (dv as unknown as Record<string, (o: number, le: boolean) => number>)[`get${t[1]}`].call(dv, o, le)
      o += t[0]
      return v
    }
    for (const e of elements) {
      for (let r = 0; r < e.count; r++) {
        e.props.forEach((p, pi) => {
          if (p.list) {
            const n = read(p.list.count)
            const vals: number[] = []
            for (let i = 0; i < n; i++) vals.push(read(p.list.item))
            if (e === face && pi === fi) addFace(vals)
          } else {
            const v = read(p.type)
            if (e === vert) {
              const k = xi.indexOf(pi)
              if (k >= 0) pos[r * 3 + k] = v
            }
          }
        })
      }
    }
  } else throw new Error(`PLY format "${format}" is not read; use ascii, binary_little_endian or binary_big_endian`)
  if (!tri.length) throw new Error('the PLY faces have fewer than 3 corners each')
  return { positions: pos, triangles: Uint32Array.from(tri) }
}

/** obj / ply by file name or by content (STL otherwise). */
export function meshFormat(url: string, data: ArrayBuffer): 'obj' | 'ply' | undefined {
  const name = urlFile(url).toLowerCase()
  if (name.endsWith('.obj')) return 'obj'
  if (name.endsWith('.ply')) return 'ply'
  if (name.endsWith('.stl')) return undefined
  const head = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(256, data.byteLength)))
  if (/^ply\r?\n/.test(head)) return 'ply'
  if (!head.startsWith('solid') && /^(#.*\r?\n|\s)*(mtllib|o |g |v )/m.test(head) && /^v\s/m.test(head)) return 'obj'
  return undefined
}

/** 0, 1, ..., n - 1. */
export function sequence(n: number): Uint32Array {
  const t = new Uint32Array(n)
  for (let i = 0; i < n; i++) t[i] = i
  return t
}

/** A binary STL of triangle meshes. */
export function writeSTL(meshes: TriMesh[]): Blob {
  const total = meshes.reduce((s, m) => s + m.triangles.length / 3, 0)
  const buf = new ArrayBuffer(84 + total * 50)
  const dv = new DataView(buf)
  dv.setUint32(80, total, true)
  let o = 84
  for (const m of meshes) {
    const p = m.positions
    const t = m.triangles
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3
      const b = t[i + 1] * 3
      const c = t[i + 2] * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const l = Math.hypot(nx, ny, nz) || 1
      nx /= l
      ny /= l
      nz /= l
      dv.setFloat32(o, nx, true)
      dv.setFloat32(o + 4, ny, true)
      dv.setFloat32(o + 8, nz, true)
      for (const [k, v] of [a, b, c].entries()) {
        dv.setFloat32(o + 12 + k * 12, p[v], true)
        dv.setFloat32(o + 16 + k * 12, p[v + 1], true)
        dv.setFloat32(o + 20 + k * 12, p[v + 2], true)
      }
      o += 50
    }
  }
  return new Blob([buf])
}

// ── 3MF ─────────────────────────────────────────────────────────────────

/** One build item of a 3MF: what the slicer shows as an object. */
export interface ThreeMFObject {
  /** The object id of the build item (what #<id> picks). */
  id: string
  name: string
  /** The filament (1-based) the slicer prints it with where it is not painted. */
  filament?: number
}

interface MeshPart {
  path: string
  id: string
  /** Row-vector 3MF transform (12 numbers) from the part to the item. */
  transform: number[]
}

export interface ThreeMF {
  objects: ThreeMFObject[]
  /** Filament colors of the slicer project (1-based filament n is filaments[n - 1]). */
  filaments: string[]
  /** The file as read, to write edits back into it. */
  raw: Uint8Array
  /** The triangles of a build item in plate coordinates (mm). */
  mesh(id: string): Promise<TriMesh>
}

const UNITS: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

const attrRe = new Map<string, RegExp>()

/** An attribute of an XML tag, in double or single quotes. */
function attr(tag: string, name: string): string | undefined {
  let re = attrRe.get(name)
  if (!re) {
    re = new RegExp(`(?:^|\\s)${name.replace(':', '\\:')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
    attrRe.set(name, re)
  }
  const m = re.exec(tag)
  return m ? (m[1] ?? m[2]) : undefined
}

function unescapeXml(s: string): string {
  return s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const k = e.toLowerCase()
    if (k === 'lt') return '<'
    if (k === 'gt') return '>'
    if (k === 'quot') return '"'
    if (k === 'apos') return "'"
    if (k === 'amp') return '&'
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16))
    if (k.startsWith('#')) return String.fromCodePoint(parseInt(k.slice(1), 10))
    return m
  })
}

function parseTransform(s: string | undefined): number[] {
  if (!s) return IDENTITY
  const v = s.trim().split(/\s+/).map(Number)
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) throw new Error(`bad 3MF transform "${s}"`)
  return v
}

/** a then b (row vectors: p · a · b). */
function compose(a: number[], b: number[]): number[] {
  const out = new Array<number>(12)
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 3; c++) {
      let s = r === 3 ? b[9 + c] : 0
      for (let k = 0; k < 3; k++) s += a[r * 3 + k] * b[k * 3 + c]
      out[r * 3 + c] = s
    }
  return out
}

interface ObjectDef {
  name?: string
  mesh?: { start: number; end: number }
  components?: { id: string; path?: string; transform: number[] }[]
}

/** Objects of one model file, by id; meshes are left as text ranges until used. */
function scanObjects(xml: string): Map<string, ObjectDef> {
  const out = new Map<string, ObjectDef>()
  let i = 0
  for (;;) {
    const open = xml.indexOf('<object', i)
    if (open < 0) break
    const tagEnd = xml.indexOf('>', open)
    const tag = xml.slice(open, tagEnd)
    const close = xml.indexOf('</object>', tagEnd)
    if (close < 0) throw new Error('broken 3MF model: <object> without </object>')
    const id = attr(tag, 'id')
    const def: ObjectDef = { name: attr(tag, 'name') && unescapeXml(attr(tag, 'name')!) }
    const meshAt = xml.indexOf('<mesh', tagEnd)
    if (meshAt >= 0 && meshAt < close) def.mesh = { start: meshAt, end: close }
    const compAt = xml.indexOf('<components', tagEnd)
    if (compAt >= 0 && compAt < close) {
      def.components = []
      const re = /<component\b([^>]*)\/?>/g
      re.lastIndex = compAt
      for (let m = re.exec(xml); m && m.index < close; m = re.exec(xml)) {
        def.components.push({ id: attr(m[1], 'objectid') ?? '', path: attr(m[1], 'p:path'), transform: parseTransform(attr(m[1], 'transform')) })
      }
    }
    if (id) out.set(id, def)
    i = close + 9
  }
  return out
}

function parseMesh(xml: string, start: number, end: number): TriMesh {
  const pos: number[] = []
  const vre = /<vertex\b([^>]*)\/?>/g
  vre.lastIndex = start
  const trisAt = xml.indexOf('<triangles', start)
  const vEnd = trisAt >= 0 && trisAt < end ? trisAt : end
  for (let m = vre.exec(xml); m && m.index < vEnd; m = vre.exec(xml)) {
    const a = m[1]
    pos.push(Number(attr(a, 'x')), Number(attr(a, 'y')), Number(attr(a, 'z')))
  }
  const tri: number[] = []
  const paint: number[] = []
  const paints = ['']
  const paintIndex = new Map<string, number>([['', 0]])
  const tre = /<triangle\b([^>]*)\/?>/g
  tre.lastIndex = vEnd
  for (let m = tre.exec(xml); m && m.index < end; m = tre.exec(xml)) {
    const a = m[1]
    tri.push(Number(attr(a, 'v1')), Number(attr(a, 'v2')), Number(attr(a, 'v3')))
    // Everything but the vertex indices is slicer data for this triangle (paint, material).
    const extra = a.replace(/\s*\bv[123]\s*=\s*"[^"]*"/g, '').replace(/\/\s*$/, '').trim()
    let k = paintIndex.get(extra)
    if (k === undefined) {
      k = paints.length
      paints.push(extra)
      paintIndex.set(extra, k)
    }
    paint.push(k)
  }
  const n = pos.length / 3
  for (const v of tri) if (!(v >= 0 && v < n)) throw new Error(`3MF triangle uses vertex ${v}, but the mesh has ${n}`)
  const out: TriMesh = { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) }
  if (paints.length > 1) {
    out.paint = Uint32Array.from(paint)
    out.paints = paints
  }
  return out
}

/** An opened 3MF archive: its files, the root model, units, build items and model files on demand. */
interface Archive {
  files: Map<string, () => Promise<Uint8Array>>
  text(path: string): Promise<string>
  root: string
  rootXml: string
  unit: number
  items: { id: string; path: string; transform: number[] }[]
  /** A model file (cached) with its objects. */
  model(path: string): Promise<{ xml: string; objects: Map<string, ObjectDef> }>
  /** The mesh parts of an object with their transforms to the plate. */
  partsOf(path: string, id: string, transform: number[]): Promise<MeshPart[]>
}

async function openArchive(buf: ArrayBuffer | Uint8Array): Promise<Archive> {
  const files = unzip(buf)
  const dec = new TextDecoder()
  const text = async (path: string) => {
    const f = files.get(path.replace(/^\//, ''))
    if (!f) throw new Error(`the 3MF has no ${path}`)
    return dec.decode(await f())
  }
  let root = '/3D/3dmodel.model'
  if (files.has('_rels/.rels')) {
    const m = /<Relationship\b[^>]*Target="([^"]+)"[^>]*Type="[^"]*3dmodel"|<Relationship\b[^>]*Type="[^"]*3dmodel"[^>]*Target="([^"]+)"/.exec(await text('_rels/.rels'))
    if (m) root = m[1] ?? m[2]
  }
  if (!root.startsWith('/')) root = '/' + root
  const rootXml = await text(root)
  const unit = UNITS[attr(/<model\b[^>]*>/.exec(rootXml)?.[0] ?? '', 'unit') ?? 'millimeter'] ?? 1
  const models = new Map<string, Promise<{ xml: string; objects: Map<string, ObjectDef> }>>()
  const model = (path: string) => {
    let m = models.get(path)
    if (!m) {
      m = (path === root ? Promise.resolve(rootXml) : text(path)).then((xml) => ({ xml, objects: scanObjects(xml) }))
      models.set(path, m)
    }
    return m
  }
  const build = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(rootXml)?.[1] ?? ''
  const items = [...build.matchAll(/<item\b([^>]*)\/?>/g)].map((m) => ({ id: attr(m[1], 'objectid') ?? '', path: attr(m[1], 'p:path') ?? root, transform: parseTransform(attr(m[1], 'transform')) }))
  const partsOf = async (path: string, id: string, transform: number[]) => {
    const out: MeshPart[] = []
    const walk = async (path: string, id: string, transform: number[], depth: number) => {
      if (depth > 16) throw new Error('3MF components nest too deep')
      const def = (await model(path)).objects.get(id)
      if (!def) throw new Error(`the 3MF has no object ${id} in ${path}`)
      if (def.mesh) out.push({ path, id, transform })
      for (const c of def.components ?? []) await walk(c.path ?? path, c.id, compose(c.transform, transform), depth + 1)
    }
    await walk(path, id, transform, 0)
    return out
  }
  return { files, text, root, rootXml, unit, items, model, partsOf }
}

/** Reads a 3MF: its build items, and their triangles on demand. */
export async function read3MF(buf: ArrayBuffer | Uint8Array): Promise<ThreeMF> {
  const { files, text, root, unit, items, model, partsOf } = await openArchive(buf)
  const rootObjects = (await model(root)).objects

  // Slicers (Bambu Studio, Orca, Prusa) keep object names in their own config.
  const names = new Map<string, string>()
  const extruders = new Map<string, number>()
  for (const cfg of ['Metadata/model_settings.config', 'Metadata/Slic3r_PE_model.config']) {
    if (!files.has(cfg)) continue
    const xml = await text(cfg)
    const re = /<object\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/object>/g
    for (let m = re.exec(xml); m; m = re.exec(xml)) {
      const n = /<metadata\s+(?:type="object"\s+)?key="name"\s+value="([^"]*)"/.exec(m[2])
      if (n) names.set(m[1], unescapeXml(n[1]))
      // The object's own extruder comes before its parts' metadata.
      const e = /<metadata\s+(?:type="object"\s+)?key="extruder"\s+value="(\d+)"/.exec(m[2])
      if (e) extruders.set(m[1], Number(e[1]))
    }
  }
  let filaments: string[] = []
  if (files.has('Metadata/project_settings.config')) {
    try {
      const cfg = JSON.parse(await text('Metadata/project_settings.config')) as { filament_colour?: string[] }
      if (Array.isArray(cfg.filament_colour)) filaments = cfg.filament_colour.map(String)
    } catch {
      // Not JSON (older Prusa): no colors.
    }
  }

  if (!items.length) throw new Error('the 3MF has no build items (nothing to print)')
  const objects = items.map((it) => ({ id: it.id, name: names.get(it.id) ?? rootObjects.get(it.id)?.name ?? `object ${it.id}`, ...(extruders.has(it.id) ? { filament: extruders.get(it.id) } : {}) }))

  const meshes = new Map<string, TriMesh>()

  return {
    objects,
    filaments,
    raw: buf instanceof Uint8Array ? buf : new Uint8Array(buf),
    async mesh(id: string) {
      const item = items.find((it) => it.id === id)
      if (!item) throw new Error(`the 3MF has no build item for object ${id}`)
      const list = await partsOf(item.path, item.id, item.transform)
      if (!list.length) throw new Error(`object ${id} of the 3MF has no mesh`)
      const pieces: TriMesh[] = []
      for (const p of list) {
        const key = `${p.path}#${p.id}`
        let m = meshes.get(key)
        if (!m) {
          const { xml, objects: defs } = await model(p.path)
          const r = defs.get(p.id)!.mesh!
          m = parseMesh(xml, r.start, r.end)
          meshes.set(key, m)
        }
        pieces.push(transformMesh(m, p.transform, unit))
      }
      return mergeMeshes(pieces)
    },
  }
}

function transformMesh(m: TriMesh, t: number[], unit: number): TriMesh {
  const p = m.positions
  const out = new Float32Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2]
    out[i] = (x * t[0] + y * t[3] + z * t[6] + t[9]) * unit
    out[i + 1] = (x * t[1] + y * t[4] + z * t[7] + t[10]) * unit
    out[i + 2] = (x * t[2] + y * t[5] + z * t[8] + t[11]) * unit
  }
  // A mirroring transform turns the triangles inside out.
  const det = t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6])
  let tri = m.triangles
  if (det < 0) {
    tri = tri.slice()
    for (let i = 0; i < tri.length; i += 3) [tri[i + 1], tri[i + 2]] = [tri[i + 2], tri[i + 1]]
  }
  return { positions: out, triangles: tri, paint: m.paint, paints: m.paints }
}

export function mergeMeshes(list: TriMesh[]): TriMesh {
  if (list.length === 1) return list[0]
  const positions = new Float32Array(list.reduce((s, m) => s + m.positions.length, 0))
  const triangles = new Uint32Array(list.reduce((s, m) => s + m.triangles.length, 0))
  const painted = list.some((m) => m.paint)
  const paints = ['']
  const index = new Map<string, number>([['', 0]])
  const paint = painted ? new Uint32Array(triangles.length / 3) : undefined
  let pv = 0
  let pt = 0
  for (const m of list) {
    positions.set(m.positions, pv * 3)
    for (let i = 0; i < m.triangles.length; i++) triangles[pt + i] = m.triangles[i] + pv
    if (paint && m.paint && m.paints) {
      const remap = m.paints.map((p) => {
        let k = index.get(p)
        if (k === undefined) {
          k = paints.length
          paints.push(p)
          index.set(p, k)
        }
        return k
      })
      for (let i = 0; i < m.paint.length; i++) paint[pt / 3 + i] = remap[m.paint[i]]
    }
    pv += m.positions.length / 3
    pt += m.triangles.length
  }
  return painted ? { positions, triangles, paint, paints } : { positions, triangles }
}

/** Picks the build item a #fragment names: an object id, or a name that is unique. */
export function pickObject(f: ThreeMF, fragment: string, file: string): ThreeMFObject {
  const list = f.objects.map((o) => `#${o.id} (${o.name})`).join(', ')
  if (!fragment) {
    if (f.objects.length === 1) return f.objects[0]
    throw new Error(`${file} holds ${f.objects.length} objects: add #<id> to the url to pick one: ${list}`)
  }
  const byId = f.objects.find((o) => o.id === fragment)
  if (byId) return byId
  const byName = f.objects.filter((o) => o.name === fragment)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new Error(`${byName.length} objects of ${file} are named "${fragment}": pick one by id: ${byName.map((o) => `#${o.id}`).join(', ')}`)
  throw new Error(`${file} has no object "${fragment}"; it holds ${list}`)
}

export interface Write3MFObject {
  name: string
  mesh: TriMesh
  color?: string
}

/** A plain 3MF (core spec) with one object per body, placed as built. */
export async function write3MF(objects: Write3MFObject[]): Promise<Blob> {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const colors = [...new Set(objects.flatMap((o) => (o.color ? [toColor(o.color)] : [])))]
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    ' <metadata name="Application">Ket</metadata>\n <resources>\n',
  ]
  if (colors.length) out.push(`  <basematerials id="1">\n${colors.map((c, i) => `   <base name="color${i}" displaycolor="${c}"/>\n`).join('')}  </basematerials>\n`)
  objects.forEach((o, i) => {
    const id = i + 2
    const color = o.color ? colors.indexOf(toColor(o.color)) : -1
    out.push(`  <object id="${id}" name="${esc(o.name)}" type="model"${color >= 0 ? ` pid="1" pindex="${color}"` : ''}>\n   <mesh>\n    <vertices>\n`)
    const p = o.mesh.positions
    const chunk: string[] = []
    for (let k = 0; k < p.length; k += 3) {
      chunk.push(`     <vertex x="${num(p[k])}" y="${num(p[k + 1])}" z="${num(p[k + 2])}"/>\n`)
      if (chunk.length >= 4096) out.push(chunk.splice(0).join(''))
    }
    out.push(chunk.splice(0).join(''), '    </vertices>\n    <triangles>\n')
    const t = o.mesh.triangles
    for (let k = 0; k < t.length; k += 3) {
      chunk.push(`     <triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>\n`)
      if (chunk.length >= 4096) out.push(chunk.splice(0).join(''))
    }
    out.push(chunk.join(''), '    </triangles>\n   </mesh>\n  </object>\n')
  })
  out.push(' </resources>\n <build>\n')
  objects.forEach((_, i) => out.push(`  <item objectid="${i + 2}"/>\n`))
  out.push(' </build>\n</model>\n')
  const enc = new TextEncoder()
  const model = enc.encode(out.join(''))
  return zipFiles({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n',
    '3D/3dmodel.model': model,
  })
}

function num(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toPrecision(9).replace(/\.?0+$/, '')
}

function toColor(c: string): string {
  const s = c.trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase()
  if (/^#[0-9a-f]{3}$/i.test(s)) return ('#' + s.slice(1).split('').map((x) => x + x).join('')).toUpperCase()
  return '#C8C8C8'
}

// ── Writing back into a slicer project ──────────────────────────────────

/** A new mesh for one build item of a 3MF, in plate coordinates (as read). */
export interface Replace3MF {
  /** Object id of the build item (#id). */
  id: string
  mesh: TriMesh
}

/**
 * The original 3MF with the meshes of some build items replaced: slicer
 * settings, plates, other objects, thumbnails and per-object settings stay
 * as they were. Each replaced item's mesh part is rewritten in its own
 * frame (the item and component transforms are undone), so the object
 * stays where it was on its plate; mesh counts in Bambu/Orca/Prusa configs
 * are updated. Item mesh parts shared with an item that is not replaced
 * (two plates printing the same mesh) are rewritten for both: the caller
 * is told which ids that touched.
 */
export async function update3MF(original: ArrayBuffer | Uint8Array, replace: Replace3MF[]): Promise<{ blob: Blob; touched: string[] }> {
  const { files, text, unit, items, model, partsOf } = await openArchive(original)
  const enc = new TextEncoder()

  const edits = new Map<string, { path: string; id: string; mesh: TriMesh }>()
  for (const r of replace) {
    const item = items.find((it) => it.id === r.id)
    if (!item) throw new Error(`the 3MF has no build item for object ${r.id}`)
    const parts = await partsOf(item.path, item.id, item.transform)
    if (parts.length !== 1) throw new Error(`object ${r.id} is made of ${parts.length} mesh parts; only objects with one mesh can be written back (export a new 3MF instead)`)
    const p = parts[0]
    // plate = (local · T) · unit, so local = (plate / unit) · T⁻¹.
    const scaled = unit === 1 ? r.mesh : { ...r.mesh, positions: r.mesh.positions.map((v) => v / unit) }
    edits.set(`${p.path}#${p.id}`, { path: p.path, id: p.id, mesh: transformMesh(scaled, invert(p.transform), 1) })
  }

  // Which items use the rewritten mesh parts (also ones not asked for).
  const touched: string[] = []
  const partsByItem = new Map<string, MeshPart[]>()
  for (const it of items) {
    const parts = await partsOf(it.path, it.id, it.transform)
    partsByItem.set(it.id, parts)
    if (parts.some((p) => edits.has(`${p.path}#${p.id}`))) touched.push(it.id)
  }

  const out: Record<string, string | Uint8Array> = {}
  const counts = new Map<string, number>()
  for (const path of new Set([...edits.values()].map((e) => e.path))) {
    const mine = [...edits.values()].filter((e) => e.path === path)
    let next = (await model(path)).xml
    for (const e of mine) {
      const def = scanObjects(next).get(e.id)!
      const meshEnd = next.indexOf('</mesh>', def.mesh!.start) + '</mesh>'.length
      next = next.slice(0, def.mesh!.start) + meshXml(e.mesh) + next.slice(meshEnd)
    }
    out[path.replace(/^\//, '')] = enc.encode(next)
  }
  for (const [key, e] of edits) counts.set(key, e.mesh.triangles.length / 3)

  // Slicer configs keep a face count per object and part; keep them true.
  for (const cfg of ['Metadata/model_settings.config', 'Metadata/Slic3r_PE_model.config']) {
    if (!files.has(cfg)) continue
    let x = await text(cfg)
    const faces = new Map<string, number>()
    for (const id of touched) faces.set(id, partsByItem.get(id)!.reduce((s, p) => s + (counts.get(`${p.path}#${p.id}`) ?? 0), 0))
    x = x.replace(/<object\s+id="([^"]+)"[^>]*>[\s\S]*?<\/object>/g, (block, id: string) => {
      const n = faces.get(id)
      if (n === undefined) return block
      return block.replace(/face_count="\d+"/g, `face_count="${n}"`)
    })
    out[cfg] = x
  }

  const all: Record<string, string | Uint8Array> = {}
  for (const name of files.keys()) all[name] = name in out ? out[name] : await files.get(name)!()
  return { blob: await zipFiles(all), touched }
}

/** The inverse of a row-vector affine 3MF transform. */
function invert(t: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = t
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-12) throw new Error('a 3MF transform cannot be undone (it flattens the object)')
  const m = [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ]
  const [tx, ty, tz] = [t[9], t[10], t[11]]
  return [...m, -(tx * m[0] + ty * m[3] + tz * m[6]), -(tx * m[1] + ty * m[4] + tz * m[7]), -(tx * m[2] + ty * m[5] + tz * m[8])]
}

function meshXml(m: TriMesh): string {
  const out: string[] = ['<mesh>\n    <vertices>\n']
  const p = m.positions
  for (let k = 0; k < p.length; k += 3) out.push(`     <vertex x="${num(p[k])}" y="${num(p[k + 1])}" z="${num(p[k + 2])}"/>\n`)
  out.push('    </vertices>\n    <triangles>\n')
  const t = m.triangles
  for (let k = 0, i = 0; k < t.length; k += 3, i++) {
    const extra = m.paint && m.paints ? m.paints[m.paint[i]] : ''
    out.push(`     <triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"${extra ? ' ' + extra : ''}/>\n`)
  }
  out.push('    </triangles>\n   </mesh>')
  return out.join('')
}

// ── Slicer paint ────────────────────────────────────────────────────────

/**
 * The filament a painted triangle mostly prints with. Bambu/Orca/Prusa write
 * paint_color as hex digits of a triangle subdivision tree, read from the
 * end: each node is 4 bits, the low 2 the number of children (0 = a leaf),
 * the high 2 the leaf state (0..2, 3 = state+3 in the next nibble). Children
 * split a triangle into equal areas, so a leaf at depth d covers 4^-d (a
 * split into 2 counts half each). The state is the filament (0 = the
 * object's own). Returns undefined for no paint_color.
 */
export function paintFilament(attrs: string): number | undefined {
  const m = /paint_color="([0-9A-Fa-f]+)"/.exec(attrs)
  if (!m) return undefined
  const hex = m[1]
  // The tree is written root-last: read nibbles from the end.
  let pos = hex.length - 1
  const next = () => (pos >= 0 ? parseInt(hex[pos--], 16) : 0)
  const share = new Map<number, number>()
  // Reads a subtree without recursion (for very deep trees).
  const skip = () => {
    let pending = 1
    while (pending > 0 && pos >= 0) {
      const code = next()
      pending--
      const split = code & 3
      if (split === 0) {
        if (code >> 2 === 3) next()
      } else pending += split + 1
    }
  }
  // Every node takes a nibble, so the walk ends with the string. Beyond 32
  // levels a node's share is nothing; it is still read so the rest stays in step.
  const walk = (weight: number, depth: number) => {
    if (pos < 0) return
    if (depth > 32) {
      skip()
      return
    }
    const code = next()
    const split = code & 3
    if (split === 0) {
      let state = code >> 2
      if (state === 3) state = next() + 3
      share.set(state, (share.get(state) ?? 0) + weight)
      return
    }
    const children = split + 1
    for (let i = 0; i < children; i++) walk(weight / children, depth + 1)
  }
  walk(1, 0)
  let best = 0
  let most = -1
  for (const [s, w] of share) if (w > most) [best, most] = [s, w]
  return best
}
