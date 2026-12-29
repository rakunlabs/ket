// Presentation: callouts with live values, the tour's timing (pure in t),
// play values, and the commands' checks and answers.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc, type RenderOptions } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { calloutText, playValue, readTime, tourAt, tourFrame, tourSlots, TOUR_MOVE } from '../src/engine/presentation'
import { viewerHtml } from '../src/engine/viewer-html'
import { sampleMotion } from '../src/engine/presentation-commands'
import { packMeshes, unpackIndices, unpackPositions } from '../src/engine/mesh-pack'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

function design(): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'stroke', expr: 40 }, { name: 'angle', expr: 30 }] })
  doc = run(doc, 'box', { name: 'case', size: [40, 30, 20] })
  doc = run(doc, 'box', { name: 'lid', size: [40, 30, 2], translate: [0, 0, 25] })
  return doc
}

async function query(doc: Doc, cmd: string, args: unknown, extra: Partial<Ctx> = {}) {
  const ctx: Ctx = { doc, kernel: localKernel(new Kernel(), doc), ...extra }
  const def = command(cmd)!
  return def.run!(ctx, parseArgs(def, args) as never)
}

describe('callout text', () => {
  it('fills {expr} with values and marks the bad ones', () => {
    const p = new Map([['stroke', 40], ['angle', 30.25]])
    expect(calloutText({ text: 'stroke {stroke} mm' }, p)).toBe('stroke 40.0 mm')
    expect(calloutText({ text: '{angle * 2}°', decimals: 0 }, p)).toBe('61°')
    expect(calloutText({ text: 'x {nope}' }, p)).toBe('x {?nope}')
  })
})

describe('tour timing', () => {
  const steps = [{ hold: 2 }, { hold: 3 }, { hold: 1 }]

  it('lays the steps out with a camera move between them', () => {
    const { slots, duration } = tourSlots(steps)
    expect(slots.map((s) => s.start)).toEqual([0, 2, 2 + TOUR_MOVE + 3])
    expect(duration).toBeCloseTo(2 + TOUR_MOVE + 3 + TOUR_MOVE + 1)
  })

  it('is a pure function of time and loops', () => {
    const { duration } = tourSlots(steps)
    const a = tourAt(steps, 2 + TOUR_MOVE / 2)!
    expect(a.index).toBe(1)
    expect(a.prev).toBe(0)
    expect(a.k).toBeCloseTo(0.5)
    expect(tourAt(steps, 2 + TOUR_MOVE / 2 + duration)).toEqual(a)
  })

  it('shows the previous state during the first half of a move, then the new one', () => {
    const s = [{ isolate: ['case'], view: 'iso' as const }, { isolate: ['lid'], view: 'top' as const, caption: 'the lid' }]
    expect(tourFrame(s, 3 + TOUR_MOVE * 0.25)!.state.isolate).toEqual(['case'])
    const late = tourFrame(s, 3 + TOUR_MOVE * 0.9)!
    expect(late.state.isolate).toEqual(['lid'])
    expect(late.caption).toBe('the lid')
    // Arrived: looking straight down.
    expect(tourFrame(s, 3 + TOUR_MOVE + 0.5)!.dir[2]).toBeCloseTo(1, 3)
  })

  it('wants a caption held long enough to read', () => {
    expect(readTime('one two three')).toBe(1)
    expect(readTime('one two three four five')).toBe(1.5)
  })
})

describe('play value', () => {
  it('loops and bounces in the range like the player', () => {
    const plan = { base: 0, speed: 10, mode: 'loop' as const, range: [0, 30] as [number, number] }
    expect(playValue(plan, 1)).toBe(10)
    expect(playValue(plan, 4)).toBe(10)
    expect(playValue({ ...plan, mode: 'bounce' }, 4)).toBe(20)
    expect(playValue({ ...plan, mode: 'forever' }, 4)).toBe(40)
  })
})

describe('set_callouts and set_tour', () => {
  it('stores callouts and a tour and reports them with live text', async () => {
    let doc = run(design(), 'set_callouts', { callouts: [{ name: 'lid', body: 'lid', text: 'lid stroke {stroke}' }] })
    doc = run(doc, 'set_tour', { steps: [{ caption: 'The box', hold: 2 }, { caption: 'Its lid opens', isolate: ['lid'], callouts: ['lid'] }], auto_play: true })
    const r = (await query(doc, 'get_presentation', {})) as { callouts: { text: string }[]; tour: { start: number }[]; loop_seconds: number; auto_play: boolean; problems: string[] }
    expect(r.callouts[0].text).toBe('lid stroke 40.0')
    expect(r.tour.map((s) => s.start)).toEqual([0, 2])
    expect(r.loop_seconds).toBeCloseTo(2 + TOUR_MOVE + 3)
    // Replaying older set_tour operations must keep the tour manual.
    expect(doc.presentation?.auto_play).toBeUndefined()
    expect(r.auto_play).toBe(false)
    expect(r.problems).toEqual([])
  }, 60_000)

  it('refuses unknown bodies and callouts, and explode without an exploded view', () => {
    expect(() => run(design(), 'set_callouts', { callouts: [{ name: 'x', body: 'nope', text: 'x' }] })).toThrow(/no body "nope"; bodies are .*case/)
    expect(() => run(design(), 'set_tour', { steps: [{ callouts: ['missing'] }] })).toThrow(/no callout "missing".*set_callouts/)
    expect(() => run(design(), 'set_tour', { steps: [{ explode: 1 }] })).toThrow(/set_explode/)
  })

  it('follows a rename and reports a deleted body', async () => {
    let doc = run(design(), 'set_callouts', { callouts: [{ name: 'lid', body: 'lid', text: 'lid' }] })
    doc = run(doc, 'set_tour', { steps: [{ focus: ['lid'] }] })
    doc = run(doc, 'rename_feature', { name: 'lid', to: 'cover' })
    expect(doc.presentation!.callouts![0].body).toBe('cover')
    expect(doc.presentation!.tour![0].focus).toEqual(['cover'])
    doc = run(doc, 'delete_features', { names: ['cover'] })
    const r = (await query(doc, 'get_presentation', {})) as { problems: string[] }
    expect(r.problems.join('\n')).toMatch(/callout lid: body "cover" is not a visible body/)
  }, 60_000)

  it('warns when a caption holds too short to read', () => {
    const op = applyOp(design(), { cmd: 'set_tour', args: parseArgs(command('set_tour')!, { steps: [{ caption: 'a long caption with many words that takes a while to read', hold: 1 }] }) })
    expect(op.summary).toMatch(/step 1 holds too short/)
  })
})

describe('review_sheet', () => {
  it('renders one tile per tour step with its caption and callouts', async () => {
    let doc = run(design(), 'set_callouts', { callouts: [{ name: 'lid', body: 'lid', text: 'lid' }] })
    doc = run(doc, 'set_tour', { steps: [{ caption: 'The box' }, { caption: 'Cut open', section: { axis: 'Y', at: 'stroke / 4' }, callouts: [] }] })
    let tiles: RenderOptions[] = []
    const r = (await query(doc, 'review_sheet', {}, {
      renderSheet: async (t) => {
        tiles = t
        return { mime: 'image/png', data: '' }
      },
    })) as { text: string; images: unknown[] }
    expect(tiles).toHaveLength(2)
    expect(tiles[0].caption).toBe('The box')
    expect(tiles[0].callouts?.[0].text).toBe('lid')
    expect(tiles[1].section).toEqual({ axis: 'Y', at: 10 })
    // The iso camera looks from −Y: the half toward it is cut away.
    expect(tiles[1].sectionFlip).toBe(true)
    expect(tiles[1].callouts).toBeUndefined()
    expect(r.text).toMatch(/2 tiles/)
    expect(r.images).toHaveLength(1)
  }, 60_000)

  it('says what to do when nothing moves', async () => {
    await expect(query(design(), 'review_sheet', { of: 'motion' }, { renderSheet: async () => ({ mime: 'image/png', data: '' }) })).rejects.toThrow(/nothing moves yet.*set_motion/)
  }, 60_000)
})

describe('export_viewer page', () => {
  it('inlines the data and the script safely', () => {
    const html = viewerHtml({ title: 'A <box>', bodies: [], meshes: '', runtime: 'console.log("</script>")', callouts: [{ name: 'a', body: 'b', text: '</script>', template: 'x' }], tour: [] })
    expect(html).toContain('<title>A &lt;box&gt;</title>')
    // Neither the data nor the script can close their tag early.
    expect(html.match(/<\/script>/g)).toHaveLength(2)
    expect(html).toContain('\\u003c/script>')
  })
})

/** A crank: an arm turning about Z at the origin, driven by crank (0..360, loop). */
function crank(): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'crank', expr: 0 }] })
  doc = run(doc, 'box', { name: 'base', size: [80, 80, 4], translate: [0, 0, -6] })
  doc = run(doc, 'box', { name: 'arm', size: [40, 6, 4], translate: [20, 0, 0] })
  doc = run(doc, 'set_motion', { drive: { param: 'crank', speed: 90, mode: 'loop', range: [0, 360] }, joints: [{ body: 'arm', kind: 'rotate', axis: [0, 0, 1], origin: [0, 0, 0], rate: 1 }] })
  return doc
}

describe('traces', () => {
  it('samples the path of a point on a moving body and reports its extent', async () => {
    const doc = run(crank(), 'set_traces', { traces: [{ name: 'tip', body: 'arm', at: [40, 0, 0] }] })
    const r = (await query(doc, 'get_presentation', {})) as { traces: { name: string; extent: { size: number[] }; samples: number }[]; problems: string[] }
    expect(r.problems).toEqual([])
    // A circle of radius 40 about the origin.
    expect(r.traces[0].extent.size[0]).toBeCloseTo(80, 0)
    expect(r.traces[0].extent.size[1]).toBeCloseTo(80, 0)
    expect(r.traces[0].samples).toBeGreaterThan(100)
  }, 60_000)

  it('says when the traced body does not move', async () => {
    const doc = run(crank(), 'set_traces', { traces: [{ name: 'still', body: 'base', at: [0, 0, 0] }] })
    const r = (await query(doc, 'get_presentation', {})) as { problems: string[] }
    expect(r.problems.join('\n')).toMatch(/trace still: base does not move in Play/)
  }, 60_000)

  it('keeps a presentation that only has traces, and refuses unknown bodies', () => {
    const doc = run(crank(), 'set_traces', { traces: [{ name: 'tip', body: 'arm', at: [40, 0, 0] }] })
    expect(doc.presentation?.traces).toHaveLength(1)
    expect(() => run(crank(), 'set_traces', { traces: [{ name: 'x', body: 'nope', at: [0, 0, 0] }] })).toThrow(/no body "nope"/)
  })

  it('draws the traces in motion review tiles with the dot on the posed point', async () => {
    const doc = run(crank(), 'set_traces', { traces: [{ name: 'tip', body: 'arm', at: [40, 0, 0] }] })
    let tiles: RenderOptions[] = []
    await query(doc, 'review_sheet', { of: 'motion', values: [90] }, { renderSheet: async (t) => ((tiles = t), { mime: 'image/png', data: '' }) })
    const t = tiles[0].traces![0]
    expect(t.points.length).toBeGreaterThan(100)
    // At crank 90 the tip is at (0, 40).
    expect(t.at![0]).toBeCloseTo(0, 3)
    expect(t.at![1]).toBeCloseTo(40, 3)
  }, 60_000)
})

describe('motion for the offline page', () => {
  it('samples poses per frame like Play', async () => {
    const doc = crank()
    const plan = (await query(doc, 'get_motion', {})) as import('../src/engine/motion').MotionPlan
    const m = sampleMotion(plan, ['base', 'arm'], 2)
    expect(m.fps).toBe(30)
    expect(m.values).toHaveLength(60)
    // 90 per second: after 1 s the crank is at 90.
    expect(m.values[30]).toBeCloseTo(90, 6)
    expect(m.poses.arm).toHaveLength(60 * 7)
    expect(m.poses.base).toBeUndefined()
  }, 60_000)
})

describe('mesh packing for the offline page', () => {
  it('quantizes positions to well under 0.01 mm on a 600 mm part and keeps indices', () => {
    const vertices = new Float32Array([0, 0, 0, 600, 0, 0, 0, 300, 0, 123.456, 78.9, 45.6])
    const triangles = new Uint32Array([0, 1, 2, 1, 3, 2])
    const { meta, buffer } = packMeshes([{ name: 'a', color: '#fff', opacity: 1, metalness: 0, roughness: 0.5, vertices, triangles }])
    const pos = unpackPositions(buffer.buffer as ArrayBuffer, meta[0])
    for (let i = 0; i < vertices.length; i++) expect(Math.abs(pos[i] - vertices[i])).toBeLessThan(0.01)
    expect(Array.from(unpackIndices(buffer.buffer as ArrayBuffer, meta[0]))).toEqual([0, 1, 2, 1, 3, 2])
    // 4 vertices × 6 bytes + 6 indices × 2 bytes, aligned.
    expect(buffer.length).toBe(24 + 12)
  })
})

/** A slider-crank-like pair: the arm turns, a slider slides 0.5 mm per degree. */
function slider(): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'crank', expr: 0 }, { name: 'r', expr: 20 }, { name: 'lift', expr: 'r * sin(crank)' }] })
  doc = run(doc, 'box', { name: 'arm', size: [40, 6, 4], translate: [20, 0, 0] })
  doc = run(doc, 'box', { name: 'block', size: [10, 10, 10], translate: [0, 50, 0] })
  doc = run(doc, 'set_motion', {
    drive: { param: 'crank', speed: 90, mode: 'loop', range: [0, 360] },
    joints: [
      { body: 'arm', kind: 'rotate', axis: [0, 0, 1], origin: [0, 0, 0], rate: 1 },
      { body: 'block', kind: 'slide', axis: [1, 0, 0], rate: 0.5 },
    ],
  })
  return doc
}

describe('charts', () => {
  it('samples joint values, trace coordinates and expressions over the drive', async () => {
    let doc = run(slider(), 'set_traces', { traces: [{ name: 'tip', body: 'arm', at: [40, 0, 0] }] })
    doc = run(doc, 'set_charts', {
      charts: [
        { name: 'joints', series: [{ body: 'arm', of: 'angle' }, { body: 'block', of: 'offset' }] },
        { name: 'tip', series: [{ trace: 'tip', axis: 'y' }, { expr: 'lift', unit: 'mm' }] },
      ],
    })
    const r = (await query(doc, 'chart', {})) as { charts: { name: string; series: { label: string; min: number; max: number; span: number; unit: string }[] }[] }
    const [joints, tip] = r.charts
    expect(joints.series[0]).toMatchObject({ unit: '°', min: 0, max: 360 })
    // 0.5 mm per degree over a full turn: a 180 mm stroke.
    expect(joints.series[1].span).toBeCloseTo(180, 3)
    // The tip goes round a 40 mm circle; the derived parameter lift follows the drive.
    expect(tip.series[0].span).toBeCloseTo(80, 1)
    expect(tip.series[1].max).toBeCloseTo(20, 2)
    expect(tip.series[1].min).toBeCloseTo(-20, 2)
  }, 60_000)

  it('says which body does not move or turns instead of sliding', async () => {
    let doc = run(slider(), 'box', { name: 'still', size: [5, 5, 5], translate: [0, -50, 0] })
    doc = run(doc, 'set_charts', { charts: [{ name: 'a', series: [{ body: 'still', of: 'angle' }] }, { name: 'b', series: [{ body: 'arm', of: 'offset' }] }] })
    const r = (await query(doc, 'chart', {})) as { charts: { name: string; error?: string }[] }
    expect(r.charts[0].error).toMatch(/still does not move in Play/)
    expect(r.charts[1].error).toMatch(/arm turns, so chart its angle/)
  }, 60_000)

  it('refuses unknown traces and lets tour steps show charts', () => {
    expect(() => run(slider(), 'set_charts', { charts: [{ name: 'x', series: [{ trace: 'nope', axis: 'z' }] }] })).toThrow(/no trace "nope".*set_traces/)
    let doc = run(slider(), 'set_charts', { charts: [{ name: 'stroke', series: [{ body: 'block', of: 'offset' }] }] })
    doc = run(doc, 'set_tour', { steps: [{ play: true, charts: ['stroke'] }] })
    expect(doc.presentation!.tour![0].charts).toEqual(['stroke'])
    expect(() => run(doc, 'set_tour', { steps: [{ charts: ['nope'] }] })).toThrow(/no chart "nope"/)
  })

  it('draws charts in tour tiles with the cursor at the playing value', async () => {
    let doc = run(slider(), 'set_charts', { charts: [{ name: 'stroke', series: [{ body: 'block', of: 'offset' }] }] })
    doc = run(doc, 'set_tour', { steps: [{ play: true, charts: ['stroke'], hold: 4 }] })
    let tiles: RenderOptions[] = []
    await query(doc, 'review_sheet', {}, { renderSheet: async (t) => ((tiles = t), { mime: 'image/png', data: '' }) })
    expect(tiles[0].charts?.[0].name).toBe('stroke')
    // The tile is taken 1.5 s after the camera arrives: 135° of crank.
    expect(tiles[0].chartCursor).toBeCloseTo(135, 3)
  }, 60_000)
})
