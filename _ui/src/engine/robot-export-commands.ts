// export_robot and robot_tree: the design's mates as a robot for simulators
// (URDF for ROS 2 / Gazebo / Isaac Lab, MJCF for MuJoCo). The pure tree and
// writers live in robot-export.ts; here the kernel gives meshes and masses.

import { z } from 'zod'

import { type Doc, bodies } from './doc'
import type { MateRow, MotionPlan } from './motion'
import { parseSTL, type TriMesh } from './model-files'
import { requireHealthyHistory } from './operations'
import { type Ctx, define } from './registry'
import { featureRef } from './schema'

const vec3 = z.tuple([z.number(), z.number(), z.number()])
import { catalogueMass } from './std-mass'
import { applyPose, IDENTITY, type Pose } from './mates'
import { bodyPoses, paramsWith, unknownsOf, solveLoops } from './linkage'
import { type BodyMass, type RobotModel, type RobotOptions, type RobotSite, type WriteOptions, ROOT, farthestAlong, jointMap, linkResolver, meshFile, meshMass, readme, robotTree, safe, stdOf, writeMJCF, writeURDF } from './robot-export'
import { type V3, mul3, norm3, sub3 } from './vec3'

const DEFAULT_DENSITY = 1.24

const treeArgs = {
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/).optional().describe('Robot name in the files (default "robot")'),
  bodies: z.array(featureRef).optional().describe('Bodies to include (default every visible body except board parts and helpers named *_tool / *_cut)'),
  floating: z.boolean().optional().describe('Floating base (MJCF freejoint on the root): default true for legged robots (set_gait, or bodies named foot*), false otherwise (arms: the root is fixed to the world)'),
  density: z.number().positive().max(25).optional().describe('g/cm³ for bodies without a material density or catalogue mass (default 1.24, PLA)'),
  continuous: z.array(z.string()).optional().describe('Revolute mates (body or joint names) to export as continuous joints (wheels, spindles); mates without limits are continuous anyway'),
  tool: z.union([z.literal(false), z.object({ body: featureRef, point: vec3.optional().describe('World point, mm (default: the body\'s connector named tcp/tool/flange, or its far end along the last joint)'), z: vec3.optional().describe('Tool z (approach) direction, world') })]).optional()
    .describe('Tool / TCP frame (tool0, ROS-Industrial): default a body named tcp, tool, tool0, flange, end_effector or gripper, else the far end of the last link of a fixed-base arm; false for none'),
  damping: z.number().min(0).optional().describe('Joint damping, N·m·s/rad (default 0.05)'),
  friction: z.number().min(0).optional().describe('Joint friction (Coulomb), N·m (default 0.01)'),
  armature: z.number().min(0).optional().describe('Rotor inertia reflected at the joint, kg·m² (default 0.001; actuators with rotor data give their own)'),
  effort: z.number().positive().optional().describe('Effort for joints no servo/actuator drives: N·m (default 2)'),
  force: z.number().positive().optional().describe('Effort for prismatic joints no actuator drives, N (default 20)'),
  drives: z
    .record(z.string(), z.object({ actuator: z.string().describe('An actuator std_part feature, or a catalogue size'), reduction: z.number().min(1).max(50).optional().describe('Stage after it (belt 20T→40T = 2)'), efficiency: z.number().min(0.5).max(1).optional().describe('Of that stage (default 0.9)') }))
    .optional()
    .describe('Joints driven from elsewhere (an actuator on the turret turning the upper arm by belt): joint body → its actuator and the stage ratio, for effort, velocity and armature (as arm_torques drives)'),
}

type TreeArgs = { [K in keyof typeof treeArgs]?: z.output<(typeof treeArgs)[K]> }

const isLegged = (doc: Doc) => !!doc.robot?.gait || bodies(doc).some((f) => /^foot/i.test(f.name))

/** Where the bodies are now, weighed from their triangles; the tree, sites and closures. */
async function gather(ctx: Ctx, a: TreeArgs): Promise<{ model: RobotModel; masses: BodyMass[]; rows: MateRow[] }> {
  requireHealthyHistory(ctx)
  const build = await ctx.kernel.build()
  const failed = build.features.filter((f) => f.error)
  if (failed.length) throw new Error(`the design has failed features (${failed.map((f) => f.name).join(', ')}): fix them first (run_checks), the robot would miss parts`)
  const plan = await ctx.kernel.motion()
  const rows = plan.mates ?? []
  const warnings: string[] = []
  const doc = ctx.doc
  let names = a.bodies ?? bodies(doc).map((f) => f.name).filter((n) => build.bodies.includes(n) && !n.startsWith('part_') && n !== 'board')
  const unknown = names.filter((n) => !build.bodies.includes(n))
  if (unknown.length) throw new Error(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not a visible body; bodies are: ${build.bodies.join(', ')}`)
  if (!names.length) throw new Error('the design has no bodies to export')
  if (!rows.some((r) => r.dof > 0)) warnings.push('no joint mates (revolute, slider, cylindrical): the robot is one rigid link; mate the moving parts by joints first')
  // Density per body, like mass_properties.
  const masses: BodyMass[] = []
  const noDensity: string[] = []
  for (const name of names) {
    const blob = await ctx.kernel.export('stl', [name])
    const mesh = parseSTL(await blob.arrayBuffer())
    weld(mesh)
    const f = doc.features.find((x) => x.name === name)
    const mat = f?.material ? doc.materials?.find((m) => m.name === f.material) : undefined
    const cm = catalogueMass(doc, name)
    let density = mat?.density ?? a.density ?? DEFAULT_DENSITY
    let from = mat?.density !== undefined ? `material ${mat.name}` : a.density !== undefined ? 'argument' : 'default PLA'
    let mp = meshMass(mesh, density)
    if (cm && mp.mass > 0 && mat?.density === undefined) {
      const k = cm.mass / mp.mass
      density *= k
      from = cm.what
      mp = { ...mp, mass: cm.mass, inertia: mp.inertia.map((x) => x * k) as typeof mp.inertia }
    } else if (mat?.density === undefined && a.density === undefined) noDensity.push(name)
    if (!(mp.mass > 0)) warnings.push(`${name}: no closed volume (an open mesh?), it weighs nothing in the export`)
    masses.push({ name, mesh, mass: mp.mass, com: mp.com, inertia: mp.inertia, density, density_from: from })
  }
  if (noDensity.length) warnings.push(`${noDensity.length} bod${noDensity.length === 1 ? 'y has' : 'ies have'} no material density and no catalogue mass (${noDensity.slice(0, 8).join(', ')}${noDensity.length > 8 ? ', ...' : ''}): weighed as PLA 1.24 g/cm³; set_material density + assign_material, or density`)
  const legged = isLegged(doc)
  const opts: RobotOptions = {
    name: a.name ?? 'robot',
    floating: a.floating ?? legged,
    continuous: a.continuous ?? [],
    damping: a.damping ?? 0.05,
    friction: a.friction ?? 0.01,
    armature: a.armature ?? 0.001,
    default_effort: a.effort ?? 2,
    default_force: a.force ?? 20,
    tool: a.tool,
    legged,
    ...(a.drives ? { drives: a.drives } : {}),
  }
  const model = robotTree(doc, rows, masses, opts, warnings)
  addSites(ctx, model, masses, rows, opts)
  addClosures(ctx, model, rows, loopPins(plan))
  return { model, masses, rows }
}

/** STL triangles come unshared; share equal corners so the mesh is small and closed for the volume sums. */
function weld(m: TriMesh) {
  const key = new Map<string, number>()
  const pos: number[] = []
  const p = m.positions
  const tri = new Uint32Array(m.triangles.length)
  for (let i = 0; i < m.triangles.length; i++) {
    const v = m.triangles[i] * 3
    const k = `${p[v]},${p[v + 1]},${p[v + 2]}`
    let id = key.get(k)
    if (id === undefined) {
      id = pos.length / 3
      key.set(k, id)
      pos.push(p[v], p[v + 1], p[v + 2])
    }
    tri[i] = id
  }
  m.positions = Float32Array.from(pos)
  m.triangles = tri
}

const TOOL_NAMES = /^(tcp|tool0?|flange|end_effector|ee|gripper)$/i

function addSites(ctx: Ctx, model: RobotModel, masses: BodyMass[], rows: MateRow[], opts: RobotOptions) {
  const linkOf = linkResolver(ctx.doc, rows)
  const linkOrigin = (body: string) => model.links.find((l) => l.name === safe(linkOf(body) === ROOT ? ROOT : linkOf(body)))!
  const byName = new Map(masses.map((b) => [b.name, b]))
  const site = (s: Omit<RobotSite, 'link' | 'pos'>, body: string, world: V3): RobotSite => {
    const l = linkOrigin(body)
    return { ...s, link: l.name, pos: mul3(sub3(world, l.origin), 1e-3) }
  }
  // Tool / TCP.
  if (opts.tool !== false) {
    let body = opts.tool?.body
    let point = opts.tool?.point
    let dir = opts.tool?.z ? norm3(opts.tool.z) : undefined
    if (!body) body = masses.find((b) => TOOL_NAMES.test(b.name))?.name
    // A fixed-base arm without a named tool: the far end of the last link of the longest chain.
    let link: string | undefined = body ? linkOrigin(body).name : undefined
    if (!body && !opts.floating && model.joints.length) {
      const depth = (l: string): number => {
        const j = model.joints.find((x) => x.child === l)
        return j ? 1 + depth(j.parent) : 0
      }
      const leaves = model.links.filter((l) => l.parent && !model.links.some((c) => c.parent === l.name))
      // A gripper's fingers hang off the link that carries them: the tool is on that link.
      const leaf = leaves.sort((x, y) => depth(y.name) - depth(x.name))[0]
      const jl = leaf && model.joints.find((j) => j.child === leaf.name)
      const fingers = jl?.type === 'prismatic' ? model.joints.filter((j) => j.parent === jl.parent && j.type === 'prismatic') : []
      link = fingers.length ? jl!.parent : leaf?.name
      if (link) model.warnings.push(`tool0 is placed at the far end of link ${link} along its joint chain; name a body tcp / tool / flange, or give tool, for an exact TCP`)
    }
    if (link) {
      const l = model.links.find((x) => x.name === link)!
      const j = model.joints.find((x) => x.child === link)
      if (!dir) {
        // Along the joint axis toward the link (a flange on a wrist roll), unless the link reaches out across it (an elbow link).
        const c = l.com
        const cl = Math.hypot(...c)
        const ax = j?.axis ?? [0, 0, 1]
        const along = c[0] * ax[0] + c[1] * ax[1] + c[2] * ax[2]
        dir = cl > 1e-9 && Math.abs(along) < 0.5 * cl ? norm3(c) : along < 0 ? mul3(ax, -1) : ax
      }
      if (!point) {
        const mesh = body ? byName.get(body)?.mesh : undefined
        point = mesh ? centroidFar(mesh, dir) : l.mesh ? farthestAlong(l.mesh, [0, 0, 0], dir).map((v, i) => v + l.origin[i]) as V3 : l.origin
      }
      model.sites.push({ name: 'tool0', kind: 'tool', link, pos: mul3(sub3(point, l.origin), 1e-3), z: dir, size: 0.005 })
    }
  }
  // IMU: a body named imu* or an imu std_part.
  const imu = masses.find((b) => /^imu/i.test(b.name) || stdOf(ctx.doc, b.name)?.kind === 'imu')
  if (imu) model.sites.push(site({ name: 'imu', kind: 'imu', size: 0.004 }, imu.name, imu.com))
  // Feet: bodies named foot*: a touch site at their lowest point.
  for (const b of masses.filter((x) => /^foot/i.test(x.name))) {
    let low: V3 = b.com
    for (let i = 0; i < b.mesh.positions.length; i += 3) if (b.mesh.positions[i + 2] < low[2]) low = [b.mesh.positions[i], b.mesh.positions[i + 1], b.mesh.positions[i + 2]]
    model.sites.push(site({ name: `${safe(b.name)}_touch`, kind: 'foot', size: 0.01 }, b.name, low))
  }
}

/** The center of the body's far face along dir: mean of the points within 0.5 mm of the farthest. */
function centroidFar(mesh: TriMesh, dir: V3): V3 {
  const p = mesh.positions
  let best = -Infinity
  for (let i = 0; i < p.length; i += 3) best = Math.max(best, p[i] * dir[0] + p[i + 1] * dir[1] + p[i + 2] * dir[2])
  const s: V3 = [0, 0, 0]
  let k = 0
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] * dir[0] + p[i + 1] * dir[1] + p[i + 2] * dir[2] < best - 0.5) continue
    s[0] += p[i]
    s[1] += p[i + 1]
    s[2] += p[i + 2]
    k++
  }
  return mul3(s, 1 / Math.max(k, 1))
}

/** Close joints of closed loops: MJCF equality connect at the pin, in the first body's link frame. */
function addClosures(ctx: Ctx, model: RobotModel, rows: MateRow[], pins: Map<string, V3>) {
  const closers = rows.filter((r) => r.closes_on)
  if (!closers.length) return
  const linkOf = linkResolver(ctx.doc, rows)
  for (const r of closers) {
    const f = ctx.doc.features.find((x) => x.name === r.body)
    const m = f && 'mate' in f ? f.mate : undefined
    if (!m?.close) continue
    const pin = pins.get(r.body)
    const l1 = safe(linkOf(r.body) === ROOT ? ROOT : linkOf(r.body))
    const l2 = safe(linkOf(m.close.to) === ROOT ? ROOT : linkOf(m.close.to))
    const origin = model.links.find((l) => l.name === l1)!.origin
    if (!pin) {
      model.warnings.push(`closed loop at "${r.body}": the closing pin could not be read, so robot.xml has no equality for it`)
      continue
    }
    if ((m.close.kind ?? 'revolute') === 'slider') model.warnings.push(`closed loop at "${r.body}" is a pin in a slot: MJCF connect would hold it at one point, so it is left out; add a slide joint by hand`)
    model.closures.push({ body1: l1, body2: l2, anchor: mul3(sub3(pin, origin), 1e-3), from: safe(r.body), kind: m.close.kind ?? 'revolute' })
  }
  model.warnings.push(`closed loop${closers.length > 1 ? 's' : ''} (${closers.map((r) => `${r.body} → ${r.closes_on}`).join(', ')}): URDF cannot hold ${closers.length > 1 ? 'them' : 'it'} (open tree, see the comment in robot.urdf); robot.xml closes ${closers.length > 1 ? 'them' : 'it'} with equality connect`)
}

/** World points of the close pins as built: the loop solve's pose of each closing body applied to its local pin. */
function loopPins(plan: MotionPlan): Map<string, V3> {
  const out = new Map<string, V3>()
  const lm = plan.links
  if (!lm) return out
  const params = paramsWith(lm, undefined, undefined)
  const unknowns = unknownsOf(lm, params)
  const s = solveLoops(lm, params, unknowns, unknowns.map((u) => u.guess))
  const poses = bodyPoses(lm, params, s.values)
  for (const r of lm.recs) {
    if (!r.close) continue
    const p: Pose = poses.get(r.body) ?? IDENTITY
    out.set(r.body, applyPose(p, r.close.a.origin))
  }
  return out
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4 || 0
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0

function summary(m: RobotModel) {
  const mass = m.links.reduce((s, l) => s + l.mass, 0)
  return {
    name: m.name,
    floating: m.floating,
    base: m.floating ? 'floating (MJCF freejoint)' : 'fixed to the world (URDF world link + fixed joint, MJCF root without a joint)',
    links: m.links.map((l) => ({ name: l.name, parent: l.parent, joint: l.joint, bodies: l.bodies, mass_kg: r4(l.mass), com_m: l.com.map(r6), inertia_kgm2: [l.inertia[0], l.inertia[4], l.inertia[8], l.inertia[1], l.inertia[2], l.inertia[5]].map((x) => +x.toPrecision(4)), origin_mm: l.origin.map(r4) })),
    joints: m.joints.map((j) => ({
      name: j.name,
      type: j.type,
      parent: j.parent,
      child: j.child,
      axis: j.axis.map(r6),
      origin_mm: j.origin.map(r4),
      ...(j.limits ? { limits: j.limits.map(r4) } : {}),
      effort: r4(j.effort),
      velocity: r4(j.velocity),
      drive: j.drive,
      ...(j.actuated ? {} : { actuated: false }),
      ...(j.mimic ? { mimic: j.mimic } : {}),
      ket: j.ket,
    })),
    ...(m.sites.length ? { sites: m.sites.map((s) => ({ name: s.name, kind: s.kind, link: s.link, pos_m: s.pos.map(r6), ...(s.z ? { z: s.z.map(r4) } : {}) })) } : {}),
    ...(m.closures.length ? { closures: m.closures } : {}),
    total_mass_kg: r4(mass),
    dof: m.joints.filter((j) => j.actuated).length,
    ...(m.warnings.length ? { warnings: m.warnings } : {}),
  }
}

define({
  name: 'robot_tree',
  group: 'query',
  kind: 'query',
  description:
    'The robot export_robot would write, without files: links (bodies joined rigidly: fastened / concentric / planar mates, fasteners, holes and other features on a part ride with it; one link per joint mate plus base_link for everything not moved by a joint), joints from revolute (continuous when it has no limits), slider (prismatic: gripper fingers) and cylindrical mates (as revolute) with parent, child, axis, origin, limits relative to the exported pose, effort / velocity from the driving servo or QDD actuator std_part (the body mated on, or the joint body), mass / center / inertia per link (material density, catalogue masses of servos, actuators and batteries, else PLA), the tool0 frame, IMU and foot sites, closed loops and warnings. Check it before export_robot: every moving part on its own link, efforts from datasheets, masses plausible.',
  args: z.object(treeArgs),
  examples: [{}, { floating: false, tool: { body: 'flange' } }],
  async run(ctx, a) {
    const { model } = await gather(ctx, a)
    return summary(model)
  },
})

define({
  name: 'export_robot',
  group: 'query',
  kind: 'query',
  description:
    'Write the robot for simulators and download a ZIP: robot.urdf (ROS 2 robot_state_publisher, Gazebo, Isaac Lab URDF importer; a world link with a fixed joint for a fixed base, tool0 as a fixed frame link), robot.xml (MuJoCo MJCF: nested bodies, freejoint when floating, position (or motor) actuators with kp and force range from servo/actuator data, joint pos/vel sensors, IMU gyro/accelerometer/framequat at a body named imu or an imu std_part, touch on foot* bodies, tool0 site, parent/child contact exclusions, equality connect for closed loops), meshes/<link>.stl (link frame, mm scaled 0.001), ket_joint_map.json (joint → Ket mate, parameter and offset, so a policy trained in sim can drive the Ket model or the servos) and README.txt (how to load each). The zero pose is the design as built: set the joint parameters to the home pose first. Floating base by default only for legged robots (set_gait or foot* bodies); arms are fixed. Run robot_tree first and read the warnings.',
  args: z.object({
    ...treeArgs,
    collision: z.enum(['mesh', 'hull', 'box']).optional().describe('Collision geometry per link: mesh (the visual mesh, default; MuJoCo takes its convex hull), hull (a convex hull STL per link) or box (bounding box primitive: fastest, roughest)'),
    actuators: z.enum(['position', 'motor', 'none']).optional().describe('MJCF actuators: position servos (default; kp so full effort at 0.1 rad error), motor (torque control) or none'),
    kp: z.number().positive().optional().describe('Position actuator gain for every joint, N·m/rad'),
    world_link: z.boolean().optional().describe('URDF: add a "world" link with a fixed joint to base_link when the base is fixed (default true; Isaac Lab and Gazebo fix the base by it)'),
    ros_package: z.string().regex(/^[a-z][a-z0-9_]*$/).optional().describe('Mesh paths as package://<name>/meshes/... for ROS (default relative meshes/...)'),
    floor: z.boolean().optional().describe('MJCF: a floor plane at the lowest point of the robot (default true)'),
    filename: z.string().optional(),
  }),
  examples: [{}, { name: 'arm6', floating: false, collision: 'hull' }],
  async run(ctx, a) {
    const { model } = await gather(ctx, a)
    const w: WriteOptions = { collision: a.collision ?? 'mesh', ros_package: a.ros_package, world_link: a.world_link ?? true, actuators: a.actuators ?? 'position', kp: a.kp, floor: a.floor ?? true }
    const urdf = writeURDF(model, w)
    const mjcf = writeMJCF(model, w)
    const files: Record<string, string | Uint8Array> = { 'robot.urdf': urdf, 'robot.xml': mjcf }
    const { writeSTL } = await import('./model-files')
    for (const l of model.links) {
      if (!l.mesh) continue
      files[meshFile(l.name)] = new Uint8Array(await writeSTL([l.mesh]).arrayBuffer())
      if (w.collision === 'hull') files[meshFile(l.name, true)] = new Uint8Array(await writeSTL([await hull(l.mesh)]).arrayBuffer())
    }
    files['ket_joint_map.json'] = JSON.stringify(jointMap(model), null, 2)
    files['README.txt'] = readme(model, w)
    const out = { ...summary(model), files: Object.keys(files) }
    if (!ctx.download) return { ...out, note: 'no browser to download to: the files were made but not saved (open the project in Ket to download)', urdf, mjcf }
    const { zip } = await import('./pcb/zip')
    const blob = zip(files)
    const name = a.filename ?? `${model.name}-sim.zip`
    await ctx.download(name, blob)
    return { ok: true, file: name, bytes: blob.size, ...out }
  },
})

/** Convex hull of a mesh (three's quickhull). */
async function hull(mesh: TriMesh): Promise<TriMesh> {
  const { ConvexHull } = await import('three/examples/jsm/math/ConvexHull.js')
  const { Vector3 } = await import('three')
  const pts: InstanceType<typeof Vector3>[] = []
  for (let i = 0; i < mesh.positions.length; i += 3) pts.push(new Vector3(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]))
  const h = new ConvexHull().setFromPoints(pts)
  const pos: number[] = []
  for (const f of h.faces) {
    let e = f.edge
    const ring: number[][] = []
    do {
      const p = e.head().point
      ring.push([p.x, p.y, p.z])
      e = e.next
    } while (e !== f.edge)
    for (let i = 1; i + 1 < ring.length; i++) pos.push(...ring[0], ...ring[i], ...ring[i + 1])
  }
  const positions = Float32Array.from(pos)
  const triangles = new Uint32Array(positions.length / 3)
  for (let i = 0; i < triangles.length; i++) triangles[i] = i
  return { positions, triangles }
}
