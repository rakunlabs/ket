import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { type VoxelGrid, assembleFEA, lowestMode, nodeCount, nodeIndex, nodePosition, solveFEA } from '../src/engine/fea'
import { feaSlice, pictureAxis } from '../src/engine/fea-draw'
import { Kernel } from '../src/engine/kernel'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function query(doc: Doc, cmd: string, args: unknown, extra: Partial<Ctx> = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc), ...extra }, parseArgs(def, args) as never)
}

function barGrid(L: number, w: number, t: number, ex: number, ey: number, ez: number): VoxelGrid {
  return { n: [ex, ey, ez], h: [L / ex, w / ey, t / ez], origin: [0, -w / 2, 0], solid: new Uint8Array(ex * ey * ez).fill(1) }
}

/** Fix x = 0, spread force over the x = L end nodes (consistent weights on the face). */
function cantilever(g: VoxelGrid, F: [number, number, number]) {
  const NN = nodeCount(g)
  const fixed = new Uint8Array(3 * NN)
  const force = new Float64Array(3 * NN)
  const [nx, ny, nz] = g.n
  const weights: [number, number][] = []
  let total = 0
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j <= ny; j++) {
      fixed.fill(1, 3 * nodeIndex(g, 0, j, k), 3 * nodeIndex(g, 0, j, k) + 3)
      const wgt = (j === 0 || j === ny ? 0.5 : 1) * (k === 0 || k === nz ? 0.5 : 1)
      weights.push([nodeIndex(g, nx, j, k), wgt])
      total += wgt
    }
  for (const [n, wgt] of weights) for (let d = 0; d < 3; d++) force[3 * n + d] = (F[d] * wgt) / total
  return { fixed, force }
}

describe('voxel FEA solver', () => {
  it('bends a steel cantilever close to beam theory', () => {
    const E = 210000
    const g = barGrid(100, 10, 10, 40, 4, 4)
    const { fixed, force } = cantilever(g, [0, 0, -100])
    const t0 = performance.now()
    const s = solveFEA({ grid: g, E, nu: 0.3, fixed, force })
    const ms = performance.now() - t0
    const I = (10 * 10 ** 3) / 12
    const theory = (100 * 100 ** 3) / (3 * E * I)
    let tip = 0
    for (let k = 0; k <= 4; k++) for (let j = 0; j <= 4; j++) tip += s.u[3 * nodeIndex(g, 40, j, k) + 2] / 25
    console.log('cantilever', { tip, theory, ratio: -tip / theory, it: s.iterations, ms })
    expect(s.converged).toBe(true)
    expect(-tip / theory).toBeGreaterThan(0.9)
    expect(-tip / theory).toBeLessThan(1.1)
    let rz = 0
    for (let i = 2; i < s.reaction.length; i += 3) rz += s.reaction[i]
    expect(rz).toBeCloseTo(100, 3)
    // Bending stress at the root fibre: M c / I = 100·100·5 / I = 60 MPa; read at x = 25 mm (M = 75 N·m → 45 MPa).
    let at25 = 0
    for (let n = 0; n < nodeCount(g); n++) {
      const p = nodePosition(g, n)
      if (Math.abs(p[0] - 25) < 1e-6 && Math.abs(p[2] - 10) < 1e-6 && Math.abs(p[1]) < 1e-6) at25 = s.vonMises[n]
    }
    console.log('stress at x=25 top', at25, 'theory', (100 * 75 * 5) / I)
    expect(at25).toBeGreaterThan(45 * 0.85)
    expect(at25).toBeLessThan(45 * 1.15)
  })

  it('gives F/A in a bar under tension', () => {
    const g = barGrid(50, 10, 10, 10, 2, 2)
    const NN = nodeCount(g)
    const fixed = new Uint8Array(3 * NN)
    const force = new Float64Array(3 * NN)
    // Roller supports at x = 0 (x held), one node pinned for rigid motion.
    for (let k = 0; k <= 2; k++) for (let j = 0; j <= 2; j++) fixed[3 * nodeIndex(g, 0, j, k)] = 1
    const c = nodeIndex(g, 0, 1, 1)
    fixed[3 * c + 1] = fixed[3 * c + 2] = 1
    fixed[3 * nodeIndex(g, 0, 0, 1) + 1 + 1] = 1
    for (let k = 0; k <= 2; k++) for (let j = 0; j <= 2; j++) force[3 * nodeIndex(g, 10, j, k)] = (1000 * (j === 1 ? 1 : 0.5) * (k === 1 ? 1 : 0.5)) / 4
    const s = solveFEA({ grid: g, E: 70000, nu: 0.33, fixed, force })
    const mid = s.vonMises[nodeIndex(g, 5, 1, 1)]
    expect(mid).toBeCloseTo(10, 3)
    expect(s.u[3 * nodeIndex(g, 10, 1, 1)]).toBeCloseTo((1000 * 50) / (100 * 70000), 5)
  })
})

describe('fea query', () => {
  // 100 × 10 × 10 steel bar along X from x = 0, fixed at x = 0, 100 N down at x = 100.
  const bar = () => run(emptyDoc(), 'box', { name: 'bar', size: [100, 10, 10], translate: [50, 0, 0] })
  const I = (10 * 10 ** 3) / 12
  const E = 210000

  it('matches beam theory for a cantilever and balances the load', async () => {
    const r = await query(bar(), 'fea', {
      target: 'bar',
      material: 'steel_s235',
      fixed: [{ where: '<X' }],
      loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }],
      resolution: 2.5,
    })
    console.log('fea cantilever', JSON.stringify({ mesh: r.mesh, d: r.max_displacement_mm, vm: r.max_von_mises_MPa, far: r.max_von_mises_away_from_supports_and_loads_MPa, sf: r.safety_factor, solver: r.solver, eq: r.equilibrium_error_pct, w: r.warnings }))
    const d = (100 * 100 ** 3) / (3 * E * I)
    expect(r.mesh.elements).toBe(40 * 4 * 4)
    expect(r.max_displacement_mm / d).toBeGreaterThan(0.88)
    expect(r.max_displacement_mm / d).toBeLessThan(1.15)
    expect(r.max_displacement_at[0]).toBeCloseTo(100, 3)
    expect(r.reaction_N[2]).toBeCloseTo(100, 2)
    expect(r.equilibrium_error_pct).toBeLessThan(0.1)
    // Root bending stress F L c / I = 60 MPa; the clamp corner overshoots, away from it the stress is lower but of that size.
    expect(r.max_von_mises_MPa).toBeGreaterThan(50)
    expect(r.max_von_mises_MPa).toBeLessThan(110)
    expect(r.max_von_mises_away_from_supports_and_loads_MPa).toBeGreaterThan(40)
    expect(r.max_von_mises_away_from_supports_and_loads_MPa).toBeLessThan(60)
    expect(r.safety_factor).toBeCloseTo(235 / r.max_von_mises_MPa, 2)
    expect(r.ok).toBe(true)
    expect(r.hot_spots.length).toBeGreaterThan(0)
  })

  it('gives F/A for a bar in tension and fails limits', async () => {
    const r = await query(bar(), 'fea', {
      target: 'bar',
      material: { E: 70, yield: 20, nu: 0.33 },
      fixed: [{ where: '<X' }],
      loads: [{ type: 'force', face: { where: '>X' }, force: [1000, 0, 0] }],
      resolution: 2.5,
      max_displacement: 0.01,
    })
    // 10 MPa mid-bar; elongation F L / (E A) = 1000·100 / (70000·100).
    expect(r.max_von_mises_away_from_supports_and_loads_MPa).toBeGreaterThan(9.5)
    expect(r.max_von_mises_away_from_supports_and_loads_MPa).toBeLessThan(11)
    expect(r.max_displacement_mm).toBeGreaterThan(0.0143 * 0.95)
    expect(r.max_displacement_mm).toBeLessThan(0.0143 * 1.1)
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toMatch(/displacement/)
  })

  it('applies gravity and pressure, and works as a check', async () => {
    let doc = bar()
    const g = await query(doc, 'fea', { target: 'bar', material: 'steel_s235', fixed: [{ where: '<X' }], loads: [{ type: 'gravity' }], resolution: 2.5 })
    // 10 000 mm³ × 7.85e-6 kg/mm³ × 9.81
    expect(g.applied_N[2]).toBeCloseTo(-0.77, 2)
    expect(g.reaction_N[2]).toBeCloseTo(0.77, 2)
    const pr = await query(doc, 'fea', { target: 'bar', material: 'steel_s235', fixed: [{ where: '<X' }], loads: [{ type: 'pressure', face: { where: '>Z' }, pressure: 0.1 }], resolution: 2.5 })
    expect(pr.applied_N[2]).toBeCloseTo(-100, 1)
    doc = run(doc, 'set_checks', {
      checks: [{ name: 'bar_fea', kind: 'fea', target: 'bar', material: 'steel_s235', fixed: [{ where: '<X' }], loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }], resolution: 2.5, max_displacement: 0.1 }],
    })
    const c = (await query(doc, 'run_checks', {})).checks.find((x: { name: string }) => x.name === 'bar_fea')
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/displacement/)
  })

  it('says what to do with a selector that picks nothing', async () => {
    await expect(query(bar(), 'fea', { target: 'bar', material: 'pla', fixed: [{ where: '<X', type: 'cylinder' }], loads: [{ type: 'gravity' }] })).rejects.toThrow(/list_faces/)
  })
})

describe('fea on a bracket', () => {
  it('runs a default mesh of an L-bracket with a hole in a few seconds and finds the inside corner', async () => {
    // Wall plate (x 0..4, screwed to the wall at x = 0) and a shelf arm (z 0..4, x 0..60), 30 wide, a Ø6 hole in the arm.
    let doc = run(emptyDoc(), 'box', { name: 'wall', size: [4, 30, 50], translate: [2, 0, 0] })
    doc = run(doc, 'box', { name: 'arm', size: [60, 30, 4], translate: [30, 0, 0] })
    doc = run(doc, 'cylinder', { name: 'pin', r: 3, h: 10, translate: [40, 0, -2] })
    doc = run(doc, 'boolean', { name: 'l', op: 'union', target: 'wall', tools: ['arm'] })
    doc = run(doc, 'boolean', { name: 'bracket', op: 'cut', target: 'l', tools: ['pin'] })
    const t0 = performance.now()
    const r = await query(doc, 'fea', {
      target: 'bracket',
      material: 'petg',
      fixed: [{ where: '<X' }],
      loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -20] }],
    })
    const ms = performance.now() - t0
    console.log('bracket', JSON.stringify({ ms: Math.round(ms), mesh: r.mesh, vm: r.max_von_mises_MPa, at: r.max_von_mises_at, far: r.max_von_mises_away_from_supports_and_loads_MPa, farAt: r.max_von_mises_away_from_supports_and_loads_at, d: r.max_displacement_mm, sf: r.safety_factor, hot: r.hot_spots, solver: r.solver, w: r.warnings }))
    expect(r.mesh.elements).toBeGreaterThan(5000)
    expect(r.mesh.elements).toBeLessThan(20000)
    expect(Math.abs(r.mesh.volume_error_pct)).toBeLessThan(10)
    expect(r.reaction_N[2]).toBeCloseTo(20, 1)
    // The arm bends most at its root (the inside corner of the L), not at the free end.
    expect(r.max_von_mises_away_from_supports_and_loads_at[0]).toBeLessThan(15)
    expect(r.max_displacement_at[0]).toBeGreaterThan(55)
    expect(ms).toBeLessThan(15000)
  }, 30000)
})

describe('fea load cases, combinations and pictures', () => {
  const bar = () => run(emptyDoc(), 'box', { name: 'bar', size: [100, 10, 10], translate: [50, 0, 0] })
  const base = { target: 'bar', material: 'steel_s235', fixed: [{ where: '<X' }], resolution: 2.5 }

  it('reports each case, picks the governing one and scales combinations linearly', async () => {
    const r = await query(bar(), 'fea', {
      ...base,
      cases: [
        { name: 'small', loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -20] }] },
        { name: 'big', loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }] },
      ],
      combinations: [
        { name: 'double_small', factors: { small: 2 } },
        { name: 'uls', factors: { small: 1.35, big: 1.5 } },
      ],
    })
    const c = Object.fromEntries(r.cases.map((x: { name: string }) => [x.name, x]))
    expect(Object.keys(c)).toEqual(['small', 'big', 'double_small', 'uls'])
    // Linear: stress and displacement scale with the load.
    expect(c.big.max_von_mises_MPa / c.small.max_von_mises_MPa).toBeCloseTo(5, 2)
    expect(c.double_small.max_von_mises_MPa / c.small.max_von_mises_MPa).toBeCloseTo(2, 2)
    expect(c.uls.max_von_mises_MPa / c.small.max_von_mises_MPa).toBeCloseTo(1.35 + 7.5, 1)
    expect(c.uls.applied_N[2]).toBeCloseTo(-(1.35 * 20 + 1.5 * 100), 1)
    expect(c.uls.reaction_N[2]).toBeCloseTo(1.35 * 20 + 1.5 * 100, 1)
    expect(r.governing_case).toBe('uls')
    expect(r.max_von_mises_MPa).toBe(c.uls.max_von_mises_MPa)
    expect(r.safety_factor).toBe(c.uls.safety_factor)
  })

  it('fails on the governing case only, names it, and keeps it as a check', async () => {
    let doc = bar()
    const spec = {
      ...base,
      max_displacement: 0.5,
      cases: [
        { name: 'light', loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -10] }] },
        { name: 'heavy', loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -300] }] },
      ],
    }
    const r = await query(doc, 'fea', spec)
    expect(r.governing_case).toBe('heavy')
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toMatch(/case heavy: displacement/)
    expect(r.cases[0].ok).toBe(true)
    doc = run(doc, 'set_checks', { checks: [{ name: 'bar_cases', kind: 'fea', ...spec }] })
    const ck = (await query(doc, 'run_checks', {})).checks.find((x: { name: string }) => x.name === 'bar_cases')
    expect(ck.ok).toBe(false)
    expect(ck.detail).toMatch(/governing heavy/)
  })

  it('says what to do with bad cases and combinations', async () => {
    const f = [{ type: 'force', face: { where: '>X' }, force: [0, 0, -10] }]
    await expect(query(bar(), 'fea', { ...base, loads: f, cases: [{ name: 'a', loads: f }] })).rejects.toThrow(/not both/)
    await expect(query(bar(), 'fea', { ...base, cases: [{ name: 'a', loads: f }], combinations: [{ name: 'c', factors: { b: 1 } }] })).rejects.toThrow(/no case "b"/)
    await expect(query(bar(), 'fea', { ...base, cases: [{ name: 'a', loads: f }, { name: 'b', loads: f, fixed: [{ where: '<Z' }] }], combinations: [{ name: 'c', factors: { a: 1, b: 1 } }] })).rejects.toThrow(/different supports/)
  })

  it('returns a stress picture where a canvas exists, else the numbers and a note', async () => {
    const r = await query(bar(), 'fea', { ...base, loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }], view: { deformed: true } })
    // Bending in XZ: the picture looks along Y through the hottest spot.
    expect(r.view.axis).toBe('Y')
    expect(r.view.case).toBe('loads')
    expect(r.view.deformed_scale).toBeGreaterThan(0)
    if (typeof OffscreenCanvas === 'undefined') {
      expect(r.images).toBeUndefined()
      expect(r.image_note).toMatch(/canvas/)
    } else {
      expect(r.images[0].mime).toBe('image/png')
      expect(r.images[0].data.length).toBeGreaterThan(1000)
    }
    const off = await query(bar(), 'fea', { ...base, loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }], image: false })
    expect(off.view).toBeUndefined()
  })

  it('draws the picture on a canvas (a recording stand-in for OffscreenCanvas in Node)', async () => {
    const calls: string[] = []
    class Ctx2D {
      fillStyle = ''
      strokeStyle = ''
      lineWidth = 1
      font = ''
      createImageData(w: number, h: number) {
        return { width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }
      }
      measureText(t: string) {
        return { width: 6 * t.length }
      }
      putImageData(img: { data: Uint8ClampedArray }) {
        let colored = 0
        for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) colored++
        calls.push(`pixels:${colored}`)
      }
      fillText(t: string) {
        calls.push(`text:${t}`)
      }
    }
    const noop = () => {}
    for (const m of ['fillRect', 'strokeRect', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke', 'arc', 'setLineDash', 'drawImage']) (Ctx2D.prototype as any)[m] = noop
    class FakeCanvas {
      constructor(public width: number, public height: number) {}
      getContext() {
        return new Ctx2D()
      }
      async convertToBlob() {
        return new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])])
      }
    }
    ;(globalThis as any).OffscreenCanvas = FakeCanvas
    try {
      const r = await query(bar(), 'fea', { ...base, loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }] })
      expect(r.images[0].mime).toBe('image/png')
      expect(atob(r.images[0].data).charCodeAt(1)).toBe(80)
      expect(Number(calls.find((c) => c.startsWith('pixels:'))!.slice(7))).toBeGreaterThan(1000)
      expect(calls.some((c) => /^text:max \d/.test(c))).toBe(true)
      expect(calls.some((c) => c === 'text:MPa')).toBe(true)
      const d = await query(bar(), 'fea', { ...base, loads: [{ type: 'force', face: { where: '>X' }, force: [0, 0, -100] }], view: { deformed: 50, axis: 'Y', at: 0 } })
      expect(d.view.deformed_scale).toBe(50)
      expect(d.images.length).toBe(1)
    } finally {
      delete (globalThis as any).OffscreenCanvas
    }
  })

  it('slices the field through the hottest spot', () => {
    const E = 210000
    const g = barGrid(100, 10, 10, 40, 4, 4)
    const { fixed, force } = cantilever(g, [0, 0, -100])
    const s = solveFEA({ grid: g, E, nu: 0.3, fixed, force })
    expect(pictureAxis(g, [0, 0, -1])).toBe('Y')
    const sl = feaSlice(g, s.vonMises, s.u, 'Y', 0)
    expect(sl.axes).toEqual(['X', 'Z'])
    expect(sl.n).toEqual([40, 4])
    expect(sl.solid.every((x) => x === 1)).toBe(true)
    // Highest near the root, the tip moves down.
    expect(sl.sliceMax.at[0]).toBeLessThan(10)
    expect(sl.dv[40]).toBeLessThan(0)
  })
})

describe('fea modal', () => {
  it('finds the first bending frequency of a cantilever near beam theory', () => {
    // Aluminium 100 × 10 × 5 mm (thin along Z, so the first mode bends in Z).
    const E = 70000
    const rho = 2.7e-9 // t/mm³
    const g = barGrid(100, 10, 5, 40, 4, 4)
    const { fixed } = cantilever(g, [0, 0, 0])
    const sys = assembleFEA(g, E, 0.33)
    const mass = new Float64Array(nodeCount(g))
    const me = rho * g.h[0] * g.h[1] * g.h[2]
    for (let k = 0; k < 4; k++) for (let j = 0; j < 4; j++) for (let i = 0; i < 40; i++) for (let a = 0; a < 8; a++) mass[nodeIndex(g, i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1))] += me / 8
    const mode = lowestMode(sys, fixed, mass)
    const I = (10 * 5 ** 3) / 12
    const A = 50
    const theory = (1.875 ** 2 / (2 * Math.PI)) * Math.sqrt((E * I) / (rho * A * 100 ** 4))
    console.log('modal', { f: mode.frequency, theory, it: mode.iterations })
    expect(mode.converged).toBe(true)
    expect(mode.frequency / theory).toBeGreaterThan(0.9)
    expect(mode.frequency / theory).toBeLessThan(1.1)
    // Mode shape: the tip moves along Z.
    const tip = nodeIndex(g, 40, 2, 2)
    expect(Math.abs(mode.shape[3 * tip + 2])).toBeGreaterThan(0.9)
  })

  it('reports the frequency in the fea query and checks min_frequency', async () => {
    const doc = run(emptyDoc(), 'box', { name: 'bar', size: [100, 10, 5], translate: [50, 0, 0] })
    const r = await query(doc, 'fea', { target: 'bar', material: 'aluminium_6061', fixed: [{ where: '<X' }], loads: [{ type: 'gravity' }], resolution: 2.5, modal: true, min_frequency: 2000, image: false })
    const E = r.material.E_GPa * 1000
    const rho = r.material.density * 1e-9
    const theory = (1.875 ** 2 / (2 * Math.PI)) * Math.sqrt((E * ((10 * 5 ** 3) / 12)) / (rho * 50 * 100 ** 4))
    console.log('modal query', r.modal, theory)
    expect(r.modal.frequency_Hz / theory).toBeGreaterThan(0.9)
    expect(r.modal.frequency_Hz / theory).toBeLessThan(1.1)
    expect(r.modal.mass_g).toBeCloseTo(13.5, 0)
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toMatch(/natural frequency/)
  })
})
