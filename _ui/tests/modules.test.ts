import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { IMU_CHIPS, MODULES } from '../src/engine/modules'
import { stdCatalog, stdSpec } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

describe('electronics module specs', () => {
  it('Pi 5: outline, 58 × 49 M2.5 holes, ports and mass', () => {
    const s = stdSpec('sbc', 'rpi5')
    expect(s.size).toBe('RPi5')
    expect(s.mass_g).toBe(46)
    const holes = s.connectors.filter((c) => c.name.startsWith('hole_'))
    expect(holes).toHaveLength(4)
    const xs = holes.map((h) => h.origin[0])
    const ys = holes.map((h) => h.origin[1])
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(58, 6)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(49, 6)
    expect(holes[0].radius).toBeCloseTo(1.35, 6)
    expect(s.connectors.map((c) => c.name)).toEqual(expect.arrayContaining(['usb3', 'usb2', 'ethernet', 'usb_c_power', 'cam_disp_0', 'cam_disp_1', 'fan', 'gpio', 'pcie']))
    expect(String(s.module!.power_in)).toMatch(/5 V 5 A/)
    expect(() => stdSpec('sbc', 'nope')).toThrow(/sizes: .*RPi5/)
  })

  it('cameras: Pi camera hole pattern, cased cameras with threaded mounts', () => {
    const c = stdSpec('camera_module', 'PiCam3')
    const holes = c.connectors.filter((x) => x.name.startsWith('hole_'))
    expect(holes).toHaveLength(4)
    expect(Math.max(...holes.map((h) => h.origin[0])) - Math.min(...holes.map((h) => h.origin[0]))).toBeCloseTo(21, 6)
    expect(Math.max(...holes.map((h) => h.origin[1])) - Math.min(...holes.map((h) => h.origin[1]))).toBeCloseTo(12.5, 6)
    expect(c.connectors.map((x) => x.name)).toEqual(expect.arrayContaining(['lens', 'ffc']))
    const d405 = stdSpec('camera_module', 'D405')
    expect(d405.mass_g).toBe(60)
    expect(d405.connectors.map((x) => x.name)).toEqual(expect.arrayContaining(['mount_1', 'mount_2', 'tripod', 'lens', 'usb_c']))
    const d435 = stdSpec('camera_module', 'D435')
    const m = d435.connectors.filter((x) => x.name.startsWith('mount_'))
    expect(Math.abs(m[1].origin[0] - m[0].origin[0])).toBeCloseTo(45, 6)
    const oak = stdSpec('camera_module', 'OAK-D-Lite')
    const om = oak.connectors.filter((x) => x.name.startsWith('mount_'))
    expect(Math.abs(om[1].origin[0] - om[0].origin[0])).toBeCloseTo(75, 6)
    expect(oak.mass_g).toBe(61)
  })

  it('IMUs and catalogue', () => {
    expect(stdSpec('imu', 'Adafruit-BNO085').connectors.some((c) => c.name === 'sensor')).toBe(true)
    expect(stdCatalog('imu').length).toBeGreaterThanOrEqual(4)
    expect(stdCatalog('sbc').length).toBeGreaterThanOrEqual(5)
    expect(IMU_CHIPS['ICM-42688-P'].lcsc).toBe('C1850418')
    for (const [k, m] of Object.entries(MODULES)) expect(m.mass, k).toBeGreaterThan(0)
  })

  it('XM430-W350 and the LeRobot servos are in the servo list', () => {
    const xm = stdSpec('servo', 'XM430-W350')
    expect(xm.dims.mass).toBe(82)
    expect(stdSpec('servo', 'STS3215').dims.mass).toBe(55)
    expect(stdSpec('servo', 'XL330-M288')).toBeDefined()
    expect(stdSpec('servo', 'XL430-W250')).toBeDefined()
  })
})

describe('electronics modules as solids', () => {
  it('builds every kind with the right size, mates a Pi on standoffs, weighs by catalogue', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'plate', size: [120, 90, 3] })
    doc = run(doc, 'std_part', { name: 'so', kind: 'standoff', size: 'M2.5', length: 6, translate: [-29, -24.5, 3] })
    doc = run(doc, 'std_part', { name: 'pi', kind: 'sbc', size: 'RPi5', mate: { to: 'so', to_connector: { name: 'top' }, connector: { name: 'hole_1' }, kind: 'fastened' } })
    doc = run(doc, 'std_part', { name: 'cam', kind: 'camera_module', size: 'PiCam3', translate: [100, 0, 0] })
    doc = run(doc, 'std_part', { name: 'wrist', kind: 'camera_module', size: 'D405', translate: [0, 100, 0] })
    doc = run(doc, 'std_part', { name: 'imu', kind: 'imu', size: 'Adafruit-BNO085', translate: [-100, 0, 0] })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const bb = (n: string) => b.features.find((f) => f.name === n)!.bbox!
    const pi = bb('pi')
    // Board on the standoff top (z = 9), USB overhang past the 85 mm edge.
    expect(pi[0][2]).toBeCloseTo(9, 3)
    expect(pi[1][0] - pi[0][0]).toBeGreaterThan(85 + 3)
    expect(pi[1][2] - pi[0][2]).toBeCloseTo(1.4 + 16.78, 2)
    const cam = bb('cam')
    expect(cam[1][0] - cam[0][0]).toBeCloseTo(25, 3)
    expect(cam[1][1] - cam[0][1]).toBeCloseTo(24, 3)
    const w = bb('wrist')
    expect(w[1][2] - w[0][2]).toBeCloseTo(23, 3)
    const imu = bb('imu')
    expect(imu[1][0] - imu[0][0]).toBeCloseTo(25.6, 3)
    const m = await query(doc, 'mass_properties', {}, k)
    const by = Object.fromEntries(m.bodies.map((x: { name: string; mass: number }) => [x.name, x.mass]))
    expect(by.pi).toBe(46)
    expect(by.wrist).toBe(60)
    const f = await query(doc, 'find_std_parts', { kind: 'camera_module', text: 'realsense' })
    expect(f.parts.length).toBe(2)
    expect(f.parts[0].module.interface).toMatch(/USB/)
    const bom = await query(doc, 'get_bom', {}, k)
    expect(bom.standard_parts.some((x: { kind: string }) => x.kind === 'sbc')).toBe(true)
  })

  it('handbook has the sensing topic', async () => {
    const t = await query(emptyDoc(), 'handbook', { topic: 'sensing' })
    expect(JSON.stringify(t)).toMatch(/hand-eye/i)
  })
})
