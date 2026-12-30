import { describe, expect, it } from 'vitest'

import { buildModel } from '../src/ar/model'
import { boxOf, footOffset, readPage } from '../src/ar/page-data'
import { toUSDZ } from '../src/ar/usdz'
import { gunzipBase64, gzipBase64, packMeshes, unpackPositions } from '../src/engine/mesh-pack'
import { viewerHtml } from '../src/engine/viewer-html'
import { phoneLink, qrPath } from '../src/lib/phone-link'

describe('AR page', () => {
  it('reads the design out of a published page', async () => {
    const vertices = new Float32Array([10, 20, 5, 110, 20, 5, 10, 60, 35])
    const { meta, buffer } = packMeshes([{ name: '</script>', color: '#fff', opacity: 1, metalness: 0, roughness: 0.5, vertices, triangles: new Uint32Array([0, 1, 2]) }])
    const d = readPage(viewerHtml({ title: 'A </script> clamp', bodies: meta, meshes: await gzipBase64(buffer), runtime: 'throw 1', callouts: [], tour: [] }))
    expect(d.title).toBe('A </script> clamp')
    const pos = unpackPositions(await gunzipBase64(d.meshes), d.bodies[0])
    expect(pos[3]).toBeCloseTo(110, 2)
    const box = boxOf(d.bodies)
    expect(box).toEqual({ min: [10, 20, 5], max: [110, 60, 35] })
    // The bottom centre (60, 40, 5) mm lands on the origin: x, z up, -y, in metres.
    const [x, y, z] = footOffset(box)
    expect([0.06 + x, 0.005 + y, -0.04 + z].every((v) => Math.abs(v) < 1e-9)).toBe(true)
  })

  it('refuses a page that is not a design', () => {
    expect(() => readPage('<html></html>')).toThrow(/does not hold a Ket design/)
    expect(() => readPage(viewerHtml({ title: 't', bodies: [], meshes: '', runtime: '', callouts: [], tour: [] }))).toThrow(/no bodies/)
  })

  it('writes the design and its motion as USDZ', async () => {
    const vertices = new Float32Array([0, 0, 0, 100, 0, 0, 0, 50, 0, 0, 0, 200])
    const { meta, buffer } = packMeshes([{ name: 'kol 1', color: '#ff0000', opacity: 1, metalness: 0, roughness: 0.5, vertices, triangles: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) }])
    const { model, groups } = buildModel(meta, buffer.buffer as ArrayBuffer)
    const file = await toUSDZ(model, groups, { fps: 30, values: [0, 1], labels: [], poses: { 'kol 1': [0, 0, 0, 0, 0, 0, 1, 0, 0, 10, 0, 0, 1, 0] } })
    const text = new TextDecoder().decode(file)
    expect(text.startsWith('PK')).toBe(true)
    expect(text).toContain('metersPerUnit = 1')
    expect(text).toMatch(/xformOp:translate\.timeSamples = \{\s*0\.000000: \(0\.000000, 0\.000000, 0\.000000\),\s*1\.000000: \(0\.000000, 0\.000000, 10\.00000\)/)
  })
})

describe('AR link for a phone', () => {
  it('uses the public URL when Ket is open as localhost', () => {
    expect(phoneLink('http://localhost:8080/share/t/ar', 'http://localhost:8080/mcp')).toEqual({ https: false })
    expect(phoneLink('http://localhost:8080/ket/share/t/ar', 'https://ket.example.com/ket/mcp')).toEqual({ url: 'https://ket.example.com/ket/share/t/ar', https: true })
    expect(phoneLink('http://192.168.1.5:8080/share/t/ar')).toEqual({ url: 'http://192.168.1.5:8080/share/t/ar', https: false })
  })

  it('draws the code with a quiet zone', () => {
    const { size, d } = qrPath('https://ket.example.com/share/t/ar')
    expect((size - 8 - 17) % 4).toBe(0)
    expect(d.startsWith('M4 4h1')).toBe(true)
  })
})
