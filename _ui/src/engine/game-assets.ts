// game_asset: parametric starting points for game props, built from Ket's
// own commands so the result stays an ordinary, editable design: named
// parameters (change one and the asset follows), bodies with materials,
// and the moving parts (wheels, doors, drawers) already set up as motion,
// so Play shows them and export_game bakes them. Pure: it composes ops.

import { z } from 'zod'

import { type Doc } from './doc'
import { applyOp, define } from './registry'
import { ident } from './schema'

type Step = { cmd: string; args: Record<string, unknown> }

interface Kit {
  /** What it is, for the description. */
  about: string
  /** Parameters: name (without prefix) → default and description. */
  params: Record<string, [number, string]>
  /** The ops, with p(name) for a prefixed parameter and n(name) for a prefixed feature. */
  build(p: (x: string) => string, n: (x: string) => string): Step[]
  /** Bodies that move, for the summary. */
  moving: string[]
}

const mat = (name: string, preset: string, extra: Record<string, unknown> = {}): Step => ({ cmd: 'set_material', args: { name, preset, ...extra } })
const assign = (names: string[], material: string): Step => ({ cmd: 'assign_material', args: { names, material } })

const KITS: Record<string, Kit> = {
  car: {
    about: 'a car: a shaped body (side profile with bonnet, windscreen, roof and boot, rounded edges), separate glass, head and tail lights, and four wheels with rim and tyre that turn with the drive parameter (export_game animate rolls them)',
    params: {
      length: [4200, 'Body length, mm'],
      width: [1800, 'Body width, mm'],
      height: [1450, 'Overall height to the roof, mm'],
      wheel_r: [330, 'Wheel radius (tyre outside), mm'],
      wheel_w: [215, 'Tyre width, mm'],
      wheelbase: [2600, 'Front to rear axle, mm'],
      clearance: [150, 'Body underside above the ground, mm'],
      round: [40, 'Edge rounding of the body, mm'],
      drive: [0, 'Wheel turn, degrees (Play advances it)'],
    },
    moving: ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'],
    build(p, n) {
      const L = p('length')
      const W = p('width')
      const H = p('height')
      const z0 = p('clearance')
      // Side profile in X (front +) and Z, as fractions of length and height; the body is extruded across Y.
      const belt = `${z0} + (${H} - ${z0}) * 0.52`
      const prof = (pts: [number, string][]) => pts.map(([fx, z]) => [`${L} * ${fx}`, z])
      const side = prof([
        [-0.5, `${z0} + 120`],
        [-0.48, z0],
        [0.47, z0],
        [0.5, `${z0} + 140`],
        [0.49, `${belt} - 60`],
        [0.44, belt],
        [0.18, `${belt} + 40`],
        [-0.42, `${belt} + 40`],
        [-0.5, `${belt} - 40`],
      ])
      const cabin = prof([
        [0.17, `${belt} + 30`],
        [0.02, `${H} - 30`],
        [-0.28, H],
        [-0.43, `${belt} + 40`],
      ])
      const glassIn = `${p('round')} + 15`
      const steps: Step[] = [
        { cmd: 'extrude', args: { name: n('lower'), plane: 'XZ', offset: `${W} / 2`, profile: { kind: 'polygon', points: side }, distance: `-${W}` } },
        { cmd: 'extrude', args: { name: n('cabin_raw'), plane: 'XZ', offset: `${W} / 2 - ${W} * 0.06`, profile: { kind: 'polygon', points: cabin }, distance: `-${W} * 0.88` } },
        // Round the silhouettes before joining and cutting: their edges along Y are the profile corners.
        { cmd: 'fillet', args: { name: n('lower_r'), target: n('lower'), r: p('round'), edges: { where: '|Y' } } },
        { cmd: 'fillet', args: { name: n('cabin_r'), target: n('cabin_raw'), r: `${p('round')} * 1.5`, edges: { where: '|Y' } } },
        { cmd: 'boolean', args: { name: n('shell_raw'), op: 'union', target: n('lower_r'), tools: [n('cabin_r')] } },
      ]
      // Wheel arches.
      const arches: string[] = []
      for (const [tag, sx] of [['f', 1], ['r', -1]] as const) {
        const nm = n(`arch_${tag}`)
        arches.push(nm)
        steps.push({ cmd: 'cylinder', args: { name: nm, r: `${p('wheel_r')} * 1.1`, h: `${W} + 20`, axis: 'Y', translate: [`${sx} * ${p('wheelbase')} / 2`, `-${W} / 2 - 10`, `${p('wheel_r')} + 10`] } })
      }
      steps.push(
        { cmd: 'boolean', args: { name: n('body'), op: 'cut', target: n('shell_raw'), tools: arches } },
        // Glass: the cabin outline set in, a little proud of each side and the screens.
        {
          cmd: 'extrude',
          args: {
            name: n('glass'),
            plane: 'XZ',
            offset: `${W} / 2 - ${W} * 0.06 + 8`,
            profile: { kind: 'polygon', points: cabin, inset: glassIn },
            distance: `-${W} * 0.88 - 16`,
            opacity: 0.6,
          },
        },
      )
      // Lights: thin pads on the nose and tail, both sides.
      const lights = (tag: string, fx: number, zf: string, mat0: string) => {
        const names: string[] = []
        for (const sy of [1, -1]) {
          const nm = n(`${tag}_${sy > 0 ? 'l' : 'r'}`)
          names.push(nm)
          steps.push({ cmd: 'box', args: { name: nm, size: [30, `${W} * 0.16`, 70], center: true, translate: [`${L} * ${fx}`, `${sy} * ${W} * 0.36`, zf] } })
        }
        steps.push(assign(names, n(mat0)))
      }
      steps.push(mat(n('paint'), 'painted_metal', { color: '#b3262e', roughness: 0.35, clearcoat: 0.8 }), mat(n('glass_m'), 'glass', { color: '#20262c', opacity: 0.55 }), mat(n('lamp'), 'screen', { color: '#fff4d6', emissive: 0.9 }), mat(n('tail'), 'screen', { color: '#d11a1a', emissive: 0.7 }))
      lights('headlight', 0.497, `${belt} - 110`, 'lamp')
      lights('taillight', -0.499, `${belt} - 90`, 'tail')
      steps.push(assign([n('body')], n('paint')), assign([n('glass')], n('glass_m')))
      // Wheels: a revolved tyre (rounded shoulders) and rim, one body per wheel so it can turn.
      const tr = p('wheel_r')
      const tw = p('wheel_w')
      const rimR = `${tr} * 0.62`
      const tyreProfile = [
        [rimR, 0],
        [`${tr} - 35`, 0],
        [tr, 35],
        [tr, `${tw} - 35`],
        [`${tr} - 35`, tw],
        [rimR, tw],
      ]
      const rimProfile = [
        [0, `${tw} * 0.15`],
        [`${rimR} + 2`, `${tw} * 0.08`],
        [`${rimR} + 2`, `${tw} * 0.92`],
        [`${rimR} * 0.3`, `${tw} * 0.8`],
        [0, `${tw} * 0.8`],
      ]
      steps.push(mat(n('tyre'), 'rubber'), mat(n('rim'), 'chrome', { color: '#c9ccd1', roughness: 0.25 }))
      const joints: Record<string, unknown>[] = []
      for (const [tag, sx, sy] of [['fl', 1, 1], ['fr', 1, -1], ['rl', -1, 1], ['rr', -1, -1]] as const) {
        const cx = `${sx} * ${p('wheelbase')} / 2`
        // Revolved about Z, then laid on its side (axis along Y), outer face out.
        const yOut = `${sy} * (${W} / 2 - 10)`
        const place = { rotate: [sy > 0 ? 90 : -90, 0, 0], translate: [cx, yOut, tr] }
        steps.push(
          { cmd: 'revolve', args: { name: n(`tyre_${tag}`), plane: 'XZ', axis: 'Z', profile: { kind: 'polygon', points: tyreProfile }, ...place } },
          { cmd: 'revolve', args: { name: n(`rim_${tag}`), plane: 'XZ', axis: 'Z', profile: { kind: 'polygon', points: rimProfile }, ...place } },
          { cmd: 'boolean', args: { name: n(`wheel_${tag}`), op: 'union', target: n(`tyre_${tag}`), tools: [n(`rim_${tag}`)] } },
        )
        joints.push({ body: n(`wheel_${tag}`), kind: 'rotate', axis: [0, 1, 0], origin: [cx, 0, tr] })
      }
      steps.push(assign(['fl', 'fr', 'rl', 'rr'].map((t) => n(`wheel_${t}`)), n('tyre')))
      steps.push({ cmd: 'set_motion', args: { drive: { param: p('drive'), speed: 360 }, joints } })
      return steps
    },
  },
  house: {
    about: 'a small house: plastered walls with a door and windows (glass and sills), a gable roof with thickness and overhang, a door in a frame that swings on its hinge with the drive parameter',
    params: {
      length: [8000, 'Along X, mm'],
      depth: [6000, 'Along Y, mm'],
      wall_h: [2800, 'Wall height, mm'],
      wall_t: [200, 'Wall thickness, mm'],
      roof_h: [2200, 'Roof ridge above the walls, mm'],
      roof_t: [180, 'Roof thickness, mm'],
      overhang: [400, 'Roof overhang, mm'],
      door_w: [1000, 'Door width, mm'],
      door_h: [2100, 'Door height, mm'],
      window_w: [1200, 'Window width, mm'],
      window_h: [1200, 'Window height, mm'],
      sill_h: [900, 'Window sill above the floor, mm'],
      swing: [0, 'Door opening, degrees (Play swings it 0..90)'],
    },
    moving: ['door'],
    build(p, n) {
      const halfY = `${p('depth')} / 2`
      const halfX = `${p('length')} / 2`
      const t = p('wall_t')
      const roofIn = (o: string) => [[`-${halfY} - ${p('overhang')} + ${o}`, `${p('wall_h')} - ${p('overhang')} * ${p('roof_h')} / (${halfY})`], [`${halfY} + ${p('overhang')} - ${o}`, `${p('wall_h')} - ${p('overhang')} * ${p('roof_h')} / (${halfY})`], [0, `${p('wall_h')} + ${p('roof_h')}`]]
      // Windows: two on the front (either side of the door), one on each other wall.
      const front = `-${halfY}`
      const wins: { x: string; y: string; along: 'X' | 'Y' }[] = [
        { x: `-${halfX} / 2`, y: front, along: 'X' },
        { x: `${halfX} / 2`, y: front, along: 'X' },
        { x: '0', y: halfY, along: 'X' },
        { x: `-${halfX}`, y: '0', along: 'Y' },
        { x: halfX, y: '0', along: 'Y' },
      ]
      const steps: Step[] = [
        { cmd: 'box', args: { name: n('block'), size: [p('length'), p('depth'), p('wall_h')] } },
        { cmd: 'shell', args: { name: n('walls_raw'), target: n('block'), thickness: t, open: { where: '>Z' } } },
        { cmd: 'box', args: { name: n('door_hole'), size: [p('door_w'), `${t} * 3`, p('door_h')], translate: [0, front, 0] } },
      ]
      const holes = [n('door_hole')]
      const glass: string[] = []
      const sills: string[] = []
      wins.forEach((w, i) => {
        const big = (s: string) => (w.along === 'X' ? [p('window_w'), s, p('window_h')] : [s, p('window_w'), p('window_h')])
        holes.push(n(`win${i + 1}_hole`))
        steps.push({ cmd: 'box', args: { name: n(`win${i + 1}_hole`), size: big(`${t} * 3`), translate: [w.x, w.y, p('sill_h')] } })
        steps.push({ cmd: 'box', args: { name: n(`win${i + 1}_glass`), size: big('12'), translate: [w.x, w.y, p('sill_h')], opacity: 0.5 } })
        glass.push(n(`win${i + 1}_glass`))
        // Sill: proud of the wall, under the opening.
        const out = w.along === 'X' ? (w.y === front ? -1 : 1) : w.x === halfX ? 1 : -1
        const sillSize = w.along === 'X' ? [`${p('window_w')} + 160`, `${t} + 80`, 50] : [`${t} + 80`, `${p('window_w')} + 160`, 50]
        const sx = w.along === 'X' ? w.x : `${w.x} + ${out} * 40`
        const sy = w.along === 'X' ? `${w.y} + ${out} * 40` : w.y
        steps.push({ cmd: 'box', args: { name: n(`win${i + 1}_sill`), size: sillSize, translate: [sx, sy, `${p('sill_h')} - 50`] } })
        sills.push(n(`win${i + 1}_sill`))
      })
      steps.push(
        { cmd: 'boolean', args: { name: n('walls'), op: 'cut', target: n('walls_raw'), tools: holes } },
        { cmd: 'boolean', args: { name: n('sills'), op: 'union', target: sills[0], tools: sills.slice(1), separate: true } },
        { cmd: 'boolean', args: { name: n('glass'), op: 'union', target: glass[0], tools: glass.slice(1), separate: true } },
        // Roof: the gable outline minus the same outline set in by its thickness, from eave to eave.
        { cmd: 'extrude', args: { name: n('roof_outer'), plane: 'YZ', offset: `-${halfX} - ${p('overhang')}`, profile: { kind: 'polygon', points: roofIn('0') }, distance: `${p('length')} + 2 * ${p('overhang')}` } },
        { cmd: 'extrude', args: { name: n('roof_inner'), plane: 'YZ', offset: `-${halfX} - ${p('overhang')} - 10`, profile: { kind: 'polygon', points: roofIn('0'), inset: p('roof_t') }, distance: `${p('length')} + 2 * ${p('overhang')} + 20` } },
        { cmd: 'boolean', args: { name: n('roof'), op: 'cut', target: n('roof_outer'), tools: [n('roof_inner')] } },
        // Gables: the wall triangles under the roof.
        { cmd: 'extrude', args: { name: n('gables_raw'), plane: 'YZ', offset: `-${halfX}`, profile: { kind: 'polygon', points: [[`-${halfY}`, p('wall_h')], [halfY, p('wall_h')], [0, `${p('wall_h')} + ${p('roof_h')} - ${p('roof_t')}`]] }, distance: p('length') } },
        { cmd: 'extrude', args: { name: n('gables_cut'), plane: 'YZ', offset: `-${halfX} + ${t}`, profile: { kind: 'polygon', points: [[`-${halfY} - 10`, `${p('wall_h')} - 10`], [`${halfY} + 10`, `${p('wall_h')} - 10`], [0, `${p('wall_h')} + ${p('roof_h')}`]] }, distance: `${p('length')} - 2 * ${t}` } },
        { cmd: 'boolean', args: { name: n('gables'), op: 'cut', target: n('gables_raw'), tools: [n('gables_cut')] } },
        { cmd: 'boolean', args: { name: n('house'), op: 'union', target: n('walls'), tools: [n('gables')] } },
        // Door frame proud of the wall, and the door in it, hinged on its left edge.
        { cmd: 'box', args: { name: n('frame_o'), size: [`${p('door_w')} + 160`, `${t} + 40`, `${p('door_h')} + 80`], translate: [0, front, 0] } },
        { cmd: 'box', args: { name: n('frame_i'), size: [p('door_w'), `${t} + 100`, p('door_h')], translate: [0, front, -1] } },
        { cmd: 'boolean', args: { name: n('door_frame'), op: 'cut', target: n('frame_o'), tools: [n('frame_i')] } },
        { cmd: 'box', args: { name: n('door'), size: [`${p('door_w')} - 10`, 50, `${p('door_h')} - 10`], center: [false, true, false], translate: [`-${p('door_w')} / 2 + 5`, `${front} + ${t} / 2`, 0] } },
        mat(n('plaster'), 'plastic_matte', { color: '#e9e1d3', uv: { projection: 'box', scale: 400 }, maps: { normal: { pattern: 'noise', strength: 0.25 }, albedo: { pattern: 'noise', strength: 0.08 } } }),
        mat(n('tiles'), 'plastic_matte', { color: '#8c3b2a', uv: { projection: 'box', scale: 600 }, maps: { normal: { pattern: 'grid', strength: 0.6 }, albedo: { pattern: 'grid', strength: 0.2 } } }),
        mat(n('trim'), 'painted_metal', { color: '#f4f1ea', roughness: 0.5, clearcoat: 0 }),
        mat(n('oak'), 'wood'),
        mat(n('pane'), 'glass'),
        assign([n('house')], n('plaster')),
        assign([n('roof')], n('tiles')),
        assign([n('sills'), n('door_frame')], n('trim')),
        assign([n('door')], n('oak')),
        assign([n('glass')], n('pane')),
        {
          cmd: 'set_motion',
          args: { drive: { param: p('swing'), speed: 45, mode: 'bounce', range: [0, 90] }, joints: [{ body: n('door'), kind: 'rotate', axis: [0, 0, -1], origin: [`-${p('door_w')} / 2 + 5`, `${front} + ${t} / 2`, 0] }] },
        },
      )
      return steps
    },
  },
  table: {
    about: 'a table: top and four legs',
    params: {
      length: [1400, 'Top length, mm'],
      width: [800, 'Top width, mm'],
      height: [750, 'Height to the top surface, mm'],
      top_t: [35, 'Top thickness, mm'],
      leg: [60, 'Leg section, mm'],
      inset: [50, 'Legs in from the edges, mm'],
    },
    moving: [],
    build(p, n) {
      const legs = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy], i) => ({
        cmd: 'box',
        args: { name: n(`leg${i + 1}`), size: [p('leg'), p('leg'), `${p('height')} - ${p('top_t')}`], translate: [`${sx} * (${p('length')} / 2 - ${p('inset')} - ${p('leg')} / 2)`, `${sy} * (${p('width')} / 2 - ${p('inset')} - ${p('leg')} / 2)`, 0] },
      }))
      return [
        { cmd: 'box', args: { name: n('top_raw'), size: [p('length'), p('width'), p('top_t')], translate: [0, 0, `${p('height')} - ${p('top_t')}`] } },
        { cmd: 'fillet', args: { name: n('top'), target: n('top_raw'), r: `min(${p('top_t')} * 0.3, 10)`, edges: { where: '>Z' } } },
        ...legs,
        { cmd: 'boolean', args: { name: n('table'), op: 'union', target: n('top'), tools: legs.map((l) => l.args.name as string) } },
        mat(n('oak'), 'wood'),
        assign([n('table')], n('oak')),
      ]
    },
  },
  chair: {
    about: 'a chair: seat, four legs and a back',
    params: {
      seat_w: [450, 'Seat width, mm'],
      seat_d: [450, 'Seat depth, mm'],
      seat_h: [450, 'Seat height, mm'],
      back_h: [450, 'Back above the seat, mm'],
      leg: [40, 'Leg section, mm'],
      seat_t: [30, 'Seat thickness, mm'],
    },
    moving: [],
    build(p, n) {
      const legs = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy], i) => ({
        cmd: 'box',
        args: { name: n(`leg${i + 1}`), size: [p('leg'), p('leg'), `${p('seat_h')} - ${p('seat_t')}`], translate: [`${sx} * (${p('seat_w')} / 2 - ${p('leg')} / 2)`, `${sy} * (${p('seat_d')} / 2 - ${p('leg')} / 2)`, 0] },
      }))
      return [
        { cmd: 'box', args: { name: n('seat'), size: [p('seat_w'), p('seat_d'), p('seat_t')], translate: [0, 0, `${p('seat_h')} - ${p('seat_t')}`] } },
        { cmd: 'box', args: { name: n('back'), size: [p('seat_w'), p('seat_t'), p('back_h')], translate: [0, `${p('seat_d')} / 2 - ${p('seat_t')} / 2`, p('seat_h')] } },
        ...legs,
        { cmd: 'boolean', args: { name: n('chair'), op: 'union', target: n('seat'), tools: [n('back'), ...legs.map((l) => l.args.name as string)] } },
        mat(n('oak'), 'wood'),
        assign([n('chair')], n('oak')),
      ]
    },
  },
  crate: {
    about: 'a wooden crate with a lid that opens on a hinge with the drive parameter',
    params: {
      size: [600, 'Outer size (a cube), mm'],
      wall_t: [25, 'Wall thickness, mm'],
      lid_t: [25, 'Lid thickness, mm'],
      open: [0, 'Lid opening, degrees (Play opens it 0..110)'],
    },
    moving: ['lid'],
    build(p, n) {
      const half = `${p('size')} / 2`
      return [
        { cmd: 'box', args: { name: n('block'), size: [p('size'), p('size'), `${p('size')} - ${p('lid_t')}`] } },
        { cmd: 'shell', args: { name: n('box'), target: n('block'), thickness: p('wall_t'), open: { where: '>Z' } } },
        { cmd: 'box', args: { name: n('lid'), size: [p('size'), p('size'), p('lid_t')], translate: [0, 0, `${p('size')} - ${p('lid_t')}`] } },
        mat(n('pine'), 'wood', { color: '#c49a63' }),
        assign([n('box'), n('lid')], n('pine')),
        {
          cmd: 'set_motion',
          args: { drive: { param: p('open'), speed: 55, mode: 'bounce', range: [0, 110] }, joints: [{ body: n('lid'), kind: 'rotate', axis: [-1, 0, 0], origin: [0, half, `${p('size')} - ${p('lid_t')}`] }] },
        },
      ]
    },
  },
  barrel: {
    about: 'a barrel: a revolved bulging stave body with metal hoops',
    params: {
      height: [900, 'Height, mm'],
      r_end: [280, 'Radius at the ends, mm'],
      r_mid: [330, 'Radius at the middle (bulge), mm'],
    },
    moving: [],
    build(p, n) {
      const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => {
        const r = `${p('r_end')} + (${p('r_mid')} - ${p('r_end')}) * ${(4 * t * (1 - t)).toFixed(4)}`
        return [r, `${p('height')} * ${t}`]
      })
      const steps: Step[] = [
        { cmd: 'revolve', args: { name: n('body'), plane: 'XZ', axis: 'Z', profile: { kind: 'polygon', points: [[0, 0], ...pts, [0, p('height')]] } } },
        mat(n('oak'), 'wood', { uv: { projection: 'cylindrical', axis: 'Z', scale: 80 } }),
        mat(n('iron'), 'cast_iron'),
        assign([n('body')], n('oak')),
      ]
      const hoops: string[] = []
      for (const [i, t] of [0.1, 0.9].entries()) {
        const r = `${p('r_end')} + (${p('r_mid')} - ${p('r_end')}) * ${(4 * t * (1 - t)).toFixed(4)} + 6`
        steps.push({ cmd: 'cylinder', args: { name: n(`hoop${i + 1}_o`), r, h: 40, translate: [0, 0, `${p('height')} * ${t} - 20`] } })
        steps.push({ cmd: 'cylinder', args: { name: n(`hoop${i + 1}_i`), r: `${r} - 12`, h: 42, translate: [0, 0, `${p('height')} * ${t} - 21`] } })
        steps.push({ cmd: 'boolean', args: { name: n(`hoop${i + 1}`), op: 'cut', target: n(`hoop${i + 1}_o`), tools: [n(`hoop${i + 1}_i`)] } })
        hoops.push(n(`hoop${i + 1}`))
      }
      steps.push(assign(hoops, n('iron')))
      return steps
    },
  },
}

export const GAME_KITS = Object.keys(KITS)

define({
  name: 'game_asset',
  group: 'cad',
  kind: 'mutate',
  description:
    'Start a game prop from a parametric kit: ' +
    Object.entries(KITS)
      .map(([k, v]) => `${k} (${v.about})`)
      .join('; ') +
    '. It adds ordinary Ket features under a prefix (prefix_body, prefix_length...), so it can go in more than once: named parameters you change with set_parameters (the asset follows), materials, and the moving parts set up as motion (Play shows them; export_game animate bakes them). Then refine it like any design (fillets, cuts, decals) and export it with export_game. Fails on a name clash, naming it. at moves the whole asset.',
  args: z.object({
    kind: z.enum(GAME_KITS as [string, ...string[]]),
    prefix: ident.describe('Prefix for every name, e.g. "car1": features car1_body, parameters car1_length'),
    params: z.record(z.string(), z.number()).optional().describe('Override defaults by parameter name without the prefix, e.g. { length: 4600, wheel_r: 360 }'),
  }),
  examples: [
    { kind: 'car', prefix: 'car', params: { length: 4600 } },
    { kind: 'house', prefix: 'house' },
    { kind: 'crate', prefix: 'crate1', params: { size: 500 } },
  ],
  apply(doc, a) {
    const kit = KITS[a.kind]
    const unknown = Object.keys(a.params ?? {}).filter((k) => !(k in kit.params))
    if (unknown.length) throw new Error(`${a.kind} has no parameter ${unknown.join(', ')}; its parameters are: ${Object.entries(kit.params).map(([k, [v, d]]) => `${k} (${d}, default ${v})`).join('; ')}`)
    const p = (x: string) => `${a.prefix}_${x}`
    const n = p
    const params = Object.entries(kit.params).map(([k, [v, d]]) => ({ name: p(k), expr: a.params?.[k] ?? v, description: `${a.kind}: ${d}` }))
    const clash = params.filter((x) => doc.parameters.some((y) => y.name === x.name)).map((x) => x.name)
    if (clash.length) throw new Error(`parameter${clash.length > 1 ? 's' : ''} ${clash.join(', ')} already exist${clash.length > 1 ? '' : 's'}: give another prefix`)
    // Motion is one plan per design: a second moving asset would replace the first one's drive.
    const steps = kit.build(p, n)
    const motion = steps.find((s) => s.cmd === 'set_motion')
    let next: Doc = applyOp(doc, { cmd: 'set_parameters', args: { parameters: params } }).doc
    const notes: string[] = []
    for (const s of steps) {
      if (s === motion) continue
      try {
        next = applyOp(next, s).doc
      } catch (e) {
        const msg = (e as Error).message
        if (/already exists|exists/i.test(msg)) throw new Error(`${a.kind} ${a.prefix}: ${msg}; give another prefix`)
        throw new Error(`${a.kind} ${a.prefix}, step ${s.cmd} ${String(s.args.name ?? '')}: ${msg}`)
      }
    }
    if (motion) {
      const args = motion.args as { drive?: unknown; joints: unknown[] }
      if (next.motion?.drive) {
        // Keep the design's drive; add the joints so they move with it when it is the same parameter.
        notes.push(`the design already has a Play drive (${next.motion.drive.param}); ${a.prefix}'s parts turn with ${(args.drive as { param: string }).param}: set_motion drive to it to play them`)
        next = applyOp(next, { cmd: 'set_motion', args: { joints: [...(next.motion.joints ?? []), ...args.joints] } }).doc
      } else next = applyOp(next, { cmd: 'set_motion', args: { drive: args.drive, joints: [...(next.motion?.joints ?? []), ...args.joints] } }).doc
    }
    const bodies = next.features.filter((f) => f.name.startsWith(`${a.prefix}_`) && !doc.features.some((g) => g.name === f.name)).length
    return {
      doc: next,
      summary: `${a.kind} ${a.prefix}: ${params.length} parameters (${params.map((x) => x.name).join(', ')}), ${bodies} features${kit.moving.length ? `; moving: ${kit.moving.map(n).join(', ')}` : ''}${notes.length ? `; ${notes.join('; ')}` : ''}`,
    }
  },
})
