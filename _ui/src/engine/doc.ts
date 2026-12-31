// The document is the single source of truth: plain JSON, readable by people
// and models alike. Geometry is never stored; it is rebuilt from the feature
// list by the kernel. Every number may be an expression over parameters
// ("wall * 2 + 1"), so changing a parameter rebuilds everything that uses it.

/** A number, or an expression string over parameters ("board_w + 2*wall"). */
export type Expr = number | string

export type Vec3E = [Expr, Expr, Expr]
export type Vec2E = [Expr, Expr]

export interface Parameter {
  name: string
  expr: Expr
  unit?: string
  description?: string
}

/** Selector picks faces or edges by meaning, not by index. */
export interface Selector {
  /**
   * Direction words: ">Z" (top-most faces along +Z), "<Z" (bottom-most),
   * "|Z" (edges parallel to Z), "#Z" (faces whose normal is ⟂ Z, i.e. the
   * side walls), "all".
   */
  where?: string
  /** Faces or edges within this box [min, max]. */
  inBox?: [Vec3E, Vec3E]
  /** Surface/curve type: plane, cylinder, line, circle ... */
  type?: string
  /** Only faces/edges that touch this point (within 0.01mm). */
  near?: Vec3E
  /** hole faces: near, inBox and the axis words are in the part's own coordinates (as modelled, before mates / instances / transforms moved it). */
  local?: boolean
}

export interface Transform {
  translate?: Vec3E
  /** Rotation in degrees about the axes, applied X then Y then Z, about the origin. */
  rotate?: Vec3E
}

export type Anchor = 'min' | 'center' | 'max'

/** Puts a point of the body's bounding box (after rotate) at to; translate is added after. */
export interface Align {
  to: Vec3E
  /** Which point of the box per axis (default center, center, min: the middle of the bottom). */
  anchor?: [Anchor, Anchor, Anchor]
}

/** Which separate solids of a body to keep. Without any field: all of them (a copy). */
export interface SolidPick {
  /** The solid nearest to this point (0 when the point is inside it). */
  near?: Vec3E
  /** Solids whose box center lies in this box. */
  inBox?: [Vec3E, Vec3E]
  /** Solids by their index in list_solids. */
  index?: number[]
  /** Only the n largest by volume (after the other filters). */
  largest?: number
}

export type Plane = 'XY' | 'XZ' | 'YZ'

/**
 * A constrained 2D sketch. Geometry refers to points by name; constraints
 * hold the design intent ("l1 is horizontal", "w = board_w"). The solver
 * moves the points to satisfy the constraints; the positions given here are
 * only the starting guess. Plane coordinates (u, v): XY → (x, y),
 * XZ → (x, z), YZ → (y, z).
 */
export interface Sketch {
  name: string
  plane: Plane
  offset?: Expr
  /**
   * Sketch on a flat face of a built feature instead of a fixed plane: the
   * face is picked by selector (">Z": the top), never by index, so it
   * follows rebuilds. Origin at the face's center, normal out of the face;
   * offset moves along the normal. plane is the nearest axis plane, kept
   * for display and for checks that need one.
   */
  on?: { feature: string; face: Selector }
  points: SketchPoint[]
  entities: SketchEntity[]
  constraints: SketchConstraint[]
  note?: string
}

export interface SketchPoint {
  id: string
  x: Expr
  y: Expr
  /** A fixed point is not moved by the solver. */
  fixed?: boolean
}

export type SketchEntity =
  | { id: string; kind: 'line'; a: string; b: string; construction?: boolean }
  | { id: string; kind: 'circle'; center: string; r: Expr; construction?: boolean }
  /** Arc from start to end, counter-clockwise around center. */
  | { id: string; kind: 'arc'; center: string; start: string; end: string; construction?: boolean }

export type SketchConstraint =
  | { kind: 'coincident'; a: string; b: string }
  | { kind: 'horizontal'; line: string }
  | { kind: 'vertical'; line: string }
  | { kind: 'parallel'; a: string; b: string }
  | { kind: 'perpendicular'; a: string; b: string }
  | { kind: 'equal'; a: string; b: string }
  | { kind: 'tangent'; a: string; b: string }
  | { kind: 'point_on'; point: string; on: string }
  | { kind: 'midpoint'; point: string; line: string }
  | { kind: 'distance'; a: string; b: string; value: Expr }
  | { kind: 'distance_x'; a: string; b: string; value: Expr }
  | { kind: 'distance_y'; a: string; b: string; value: Expr }
  | { kind: 'length'; line: string; value: Expr }
  | { kind: 'radius'; of: string; value: Expr }
  | { kind: 'angle'; a: string; b: string; value: Expr }
  | { kind: 'fix'; point: string; x?: Expr; y?: Expr }
  | { kind: 'symmetric'; a: string; b: string; about: string }

/** 2D profile for extrusions; points are in the plane's local coordinates. */
export type Profile = (
  | { kind: 'rect'; w: Expr; h: Expr; r?: Expr; center?: Vec2E }
  | { kind: 'circle'; r: Expr; center?: Vec2E }
  | { kind: 'polygon'; points: Vec2E[] }
  | { kind: 'slot'; length: Expr; width: Expr; center?: Vec2E; angle?: Expr }
  | DrawingProfile
) & {
  /** Offset the outline inwards by this many mm (negative grows it): walls, lips and clearances from one outline. */
  inset?: Expr
}

/**
 * A 2D drawing file as the outline: closed paths of an SVG or closed
 * chains of a DXF, holes by even-odd nesting (vector-files.ts). The file
 * comes from url (downloaded before the build, like an import) or text.
 */
export interface DrawingProfile {
  kind: 'svg' | 'dxf'
  url?: string
  /** The file content itself (small drawings), instead of url. */
  text?: string
  /** DXF: only entities on these layers. */
  layer?: string | string[]
  /** SVG: only the element with this id (a path or a group). */
  id?: string
  /** Draw the file's text as outlines in Ket's font (default: left out with a warning). */
  letters?: boolean
  /** Extra factor after the file's units (SVG: viewBox/width, else 96 dpi px; DXF: $INSUNITS). */
  scale?: Expr
  /** Scale so the drawing is this wide (X), mm; replaces scale. */
  fit?: Expr
  /** Put the middle of the drawing's box here (plane coordinates); default: where the file has it. */
  center?: Vec2E
}

/** One cross-section of a loft: a sketch, or a profile on a plane. */
export interface Section {
  sketch?: string
  plane?: Plane
  offset?: Expr
  profile?: Profile
}

interface FeatureBase {
  /** Unique, human-readable name, e.g. "case_body", "usb_cutout". */
  name: string
  /** Hidden features still exist and can be used as tools. */
  hidden?: boolean
  /** Short note: why this feature exists. Helps the next edit. */
  note?: string
  /** Viewport color (CSS), e.g. "#4a90d9". */
  color?: string
  /** Viewport opacity 0..1; lower shows what is inside. Display only. */
  opacity?: number
  /** Name of a material (doc.materials). Display only. */
  material?: string
}

export type Feature =
  | (FeatureBase & { type: 'box'; size: Vec3E; center?: boolean | [boolean, boolean, boolean] } & Transform)
  | (FeatureBase & { type: 'cylinder'; r: Expr; h: Expr; axis?: 'X' | 'Y' | 'Z' } & Transform)
  | (FeatureBase & { type: 'sphere'; r: Expr } & Transform)
  | (FeatureBase & { type: 'extrude'; plane?: Plane; offset?: Expr; profile?: Profile; sketch?: string; distance: Expr; symmetric?: boolean } & Transform)
  | (FeatureBase & { type: 'revolve'; sketch?: string; plane?: Plane; offset?: Expr; profile?: Profile; axis: 'X' | 'Y' | 'Z'; angle?: Expr } & Transform)
  | (FeatureBase & { type: 'loft'; sections: Section[]; ruled?: boolean } & Transform)
  | (FeatureBase & { type: 'sweep'; sketch?: string; profile?: Profile; path: Vec3E[]; bend?: Expr; /** A curve through the points instead of straight runs. */ smooth?: boolean } & Transform)
  | (FeatureBase & { type: 'boolean'; op: 'union' | 'cut' | 'intersect'; target: string; tools: string[]; separate?: boolean; paint?: Record<string, number> })
  | (FeatureBase & { type: 'fillet'; target: string; r: Expr; edges?: Selector })
  | (FeatureBase & { type: 'chamfer'; target: string; d: Expr; edges?: Selector })
  | (FeatureBase & { type: 'shell'; target: string; thickness: Expr; open?: Selector })
  | (FeatureBase & {
      /** Another placement of a body that stays where it is (a second identical part): the source is not consumed. */
      type: 'instance'
      of: string
      /** Place it by a connector instead of translate/rotate. */
      mate?: Mate
    } & Transform)
  | (FeatureBase & {
      type: 'hole'
      target: string
      /** The flat face the holes start from (e.g. { where: ">Z" }); they go in along its normal. Not needed with from. */
      face?: Selector
      /** Hole centers in the face's (u, v) coordinates (see sketch on a face). Not needed with from. */
      at?: Vec2E[]
      /**
       * Another hole feature (on the part this one is fastened to): this hole
       * follows its axes as built (world), drilled where each axis meets target.
       */
      from?: string
      kind?: HoleKind
      /** Metric screw size (M2..M6): sets the diameters (with from: default the from hole's size). */
      size?: string
      /** Hole diameter, overrides the size's clearance (or tap) diameter. */
      d?: Expr
      /** Clearance fit for plain/counterbore/countersink holes: close or normal (ISO 273, default normal). */
      fit?: 'close' | 'normal'
      /** Depth below the face (with from: below where the axis enters target); default through, tapped with from 2 × d, insert its length + 0.5. */
      depth?: Expr
      /** Extra diameter for 3D printing (added to every diameter), default 0. */
      clearance?: Expr
    })
  | (FeatureBase & {
      /**
       * Screws (bolts, nuts, washers) on every axis of a hole stack: holes is
       * the first hole feature (where the heads go); hole features with from
       * pointing to it (transitively) are the rest of the stack.
       */
      type: 'fasteners'
      holes: string
      /** screw: socket head ISO 4762 (countersunk ISO 10642 in countersinks); bolt: hex ISO 4014. Default screw. */
      kind?: 'screw' | 'bolt'
      /** Default the size of the hole feature. */
      size?: string
      /** Length under the head (countersunk: overall), or "auto" (default): from the stack, rounded to a standard length. */
      length?: Expr | 'auto'
      /** A nut on the far side of the stack. */
      nut?: boolean
      /** A washer under the head (and under the nut). */
      washer?: boolean
    })
  | (FeatureBase & {
      type: 'insert_boss'
      target: string
      face: Selector
      at: Vec2E[]
      /** Insert size (M2..M5). */
      size: string
      /** Boss height above the face; 0 for a hole straight into the face. */
      height?: Expr
      /** Boss outer diameter; default hole + 2 × the insert's wall. */
      d?: Expr
    })
  | (FeatureBase & {
      type: 'thread'
      /** external: a threaded rod (screw); internal: a threaded hole tool to cut (nut). */
      kind: 'external' | 'internal'
      size?: string
      /** Major diameter and pitch (default from size). */
      d?: Expr
      pitch?: Expr
      length: Expr
      /** Extra radial gap for printed threads, default 0.15 for internal, 0 for external. */
      clearance?: Expr
      /** 45° lead-in at both ends, mm: a chamfer on a rod, a countersink on a hole tool (default 0). */
      lead_in?: Expr
      axis?: 'X' | 'Y' | 'Z'
    } & Transform)
  | (FeatureBase & {
      type: 'draft'
      target: string
      /** Faces to taper (e.g. side walls { where: "#Z" }). */
      faces: Selector
      /** Degrees; positive narrows the part away from the neutral plane (along its normal), negative widens it. */
      angle: Expr
      /** Neutral plane: faces keep their place where they cross it (default XY at z = 0). */
      plane?: Plane
      offset?: Expr
    })
  | (FeatureBase & {
      /** A keyway, retaining ring groove, D-flat or cross hole on one cylindrical face (shaft or bore) of target. */
      type: 'shaft_feature'
      target: string
      kind: 'keyway' | 'circlip_groove' | 'flat' | 'cross_hole'
      /** The cylindrical face (a shaft's outside or a bore). */
      face: Selector
      /** Along the axis from the face's low end, mm (negative: from the high end). */
      at?: Expr
      /** Turn about the axis, degrees, from +Z (horizontal axis) or +X (vertical axis). */
      angle?: Expr
      length?: Expr
      width?: Expr
      depth?: Expr
      /** cross_hole: diameter, or a screw size. */
      d?: Expr
      size?: string
    })
  | (FeatureBase & {
      type: 'snap_fit'
      /** hook: the cantilever with its catch; window: the opening it latches into (cut it from the mating part), made from the hook's sizes. */
      part: 'hook' | 'window'
      /** window: the hook it matches. */
      hook?: string
      /** hook: beam length, width, thickness, catch depth (overhang) and length. */
      length?: Expr
      width?: Expr
      thickness?: Expr
      catch?: Expr
      catch_length?: Expr
      /** window: clearance around the catch, and the wall thickness it goes through. */
      clearance?: Expr
      wall?: Expr
    } & Transform)
  | (FeatureBase & { type: 'transform'; target: string; align?: Align; mate?: Mate } & Transform)
  | (FeatureBase & { type: 'solids'; source: string; pick?: SolidPick })
  | (FeatureBase & { type: 'import'; url: string; scale?: Expr } & Transform)
  | (FeatureBase & {
      /** A lighter triangle mesh of target (a scan, a heavy STL, a B-rep tessellated): to a triangle budget or a tolerance. Consumes target. */
      type: 'decimate'
      target: string
      /** At most this many triangles. */
      max_triangles?: Expr
      /** Largest deviation from the original surface, mm. */
      tolerance?: Expr
    })
  | (FeatureBase & {
      /** An organic shape: primitives smoothly blended (signed distance field), meshed into a closed mesh body. */
      type: 'blob'
      parts: BlobPartSpec[]
      /** Mesh edge length, mm (default: about 1/60 of the size). */
      resolution?: Expr
      /** Surface noise: amplitude and feature size, mm (bark, rock, skin). */
      noise?: { amp: Expr; scale: Expr; seed?: number }
    } & Transform)
  | (FeatureBase & { type: 'pattern'; target: string; kind: 'linear'; count: Expr; step: Vec3E })
  | (FeatureBase & { type: 'pattern'; target: string; kind: 'grid'; count: Vec2E; step: Vec2E })
  | (FeatureBase & { type: 'pattern'; target: string; kind: 'polar'; count: Expr; axis?: 'X' | 'Y' | 'Z'; center?: Vec3E; angle?: Expr })
  | (FeatureBase & { type: 'mirror'; target: string; plane: Plane; offset?: Expr; keep?: boolean })
  | (FeatureBase & {
      type: 'gear'
      kind: 'spur' | 'helical' | 'herringbone' | 'internal' | 'rack' | 'worm' | 'bevel'
      teeth?: Expr
      module: Expr
      width?: Expr
      length?: Expr
      pressure_angle?: Expr
      helix?: Expr
      hand?: 'right' | 'left'
      profile_shift?: Expr | 'auto'
      backlash?: Expr
      diameter?: Expr
      pair_teeth?: Expr
      cone_angle?: Expr
      bore?: Expr
      hub?: { d: Expr; length: Expr }
      shaft?: { d: Expr; length: Expr }
      holes?: { count: Expr; d: Expr; at?: Expr }
      rim?: Expr
      center?: Vec3E
      axis?: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
      rotation?: Expr
      travel?: Expr
      mesh?: { with: string; angle?: Expr; toward?: Vec3E }
      coaxial?: { with: string; offset?: Expr; phase?: Expr }
    })
  | (FeatureBase & {
      type: 'cam'
      /** Center of the cam, on its axis. */
      center?: Vec3E
      axis?: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
      /** Turn of the cam, degrees: drive it with a parameter. */
      rotation?: Expr
      /** Radius under the follower at zero lift. */
      base_r: Expr
      /** Follower lift, mm, as an expression of t (cam angle 0..360 degrees, in the cam's own frame). */
      lift: string
      width: Expr
      /** Roller follower radius (0 or absent: knife edge). */
      roller?: Expr
      bore?: Expr
      /** Where the follower sits, degrees around the cam in its plane (default 90). */
      follower_at?: Expr
    })
  | (FeatureBase & {
      type: 'geneva'
      part: 'drive'
      slots: Expr
      /** Distance between the drive and wheel axes. */
      distance: Expr
      pin_d: Expr
      width: Expr
      /** Drive center. */
      center?: Vec3E
      axis?: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
      /** Direction from the drive to the wheel, degrees in the drive's plane. */
      toward?: Expr
      /** Drive angle, degrees from the line of centers (180: pin away, wheel locked). Drive it with a parameter. */
      angle?: Expr
      bore?: Expr
      clearance?: Expr
    })
  | (FeatureBase & { type: 'geneva'; part: 'wheel'; drive: string; bore?: Expr })
  | (FeatureBase & {
      type: 'belt'
      plane: Plane
      offset?: Expr
      /** Pulleys around which the belt runs: center in plane coordinates, pitch diameter (or teeth with the belt's pitch); body: the pulley body, which then turns with the belt; back: the belt runs over it with its back (a tensioner outside the loop, bending a run inward). */
      pulleys: { at: Vec2E; d?: Expr; teeth?: Expr; body?: string; back?: boolean }[]
      thickness: Expr
      width: Expr
      /** Chain or timing belt pitch: pulley d = pitch / sin(180°/teeth). */
      pitch?: Expr
    })
  | (FeatureBase & {
      type: 'text'
      text: string
      size: Expr
      depth: Expr
      plane: Plane
      offset?: Expr
      at?: Vec2E
      anchor?: 'center' | 'left' | 'right'
      angle?: Expr
      font?: FontName
    } & Transform)
  | (FeatureBase & {
      /**
       * A sheet metal part: a base plate (rect or polygon outline on XY,
       * outside mould line, from z = 0 up by thickness) with flanges bent
       * along its straight edges. flat pattern: export_flat.
       */
      type: 'sheet_metal'
      profile: Profile
      thickness: Expr
      /** Inside bend radius (default = thickness). */
      bend_radius?: Expr
      /** Neutral axis position as a fraction of thickness (default 0.44). */
      k_factor?: Expr
      /** Gap between two flanges that meet at a corner (default thickness / 2). */
      corner_gap?: Expr
      /** Where two flanges meet: open (default, each stops at the corner) or closed (legs run to a mitre, corner_gap apart). */
      corner?: 'open' | 'closed'
      /** Relief where two bends meet: square (default, the open notch) or round (a hole, radius default T). */
      corner_relief?: 'square' | 'round' | { kind: 'square' | 'round'; radius?: Expr }
      flanges?: SheetFlange[]
    } & Transform)

  | (FeatureBase & {
      /**
       * A standard part with catalogue dimensions (stdparts.ts): ball and
       * linear bearings, aluminium extrusion, rods, nuts, washers, screws.
       * Natural place: axis along +Z from z = 0 (bearings, rods, nuts,
       * washers, extrusion), screws with the head on top of z = 0 and the
       * shank down -Z; axis turns that frame, translate/rotate or mate place it.
       */
      type: 'std_part'
      kind: StdPartKind
      /** Designation: "608", "LM8UU", "2020", "M3"; rod: its diameter ("8"). */
      size: string
      /** Extrusion, rod, screw and bolt length, mm; servo_bracket: its reach (axis to web). */
      length?: Expr
      /** Rods: 45° end chamfer, mm. */
      chamfer?: Expr
      axis?: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
      mate?: Mate
    } & Transform)
  | (FeatureBase & {
      /** A sheet of paper and its folds (origami.ts). Its own body is the flat sheet (hidden); the folded paper is its origami_facet features. */
      type: 'origami'
      paper: { w: Expr; h: Expr } | { points: Vec2E[] }
      thickness?: Expr
      /** Color of the back (#rrggbb); color is the front. */
      back?: string
      folds: OrigamiFold[]
      /** Progress: 0 flat, 1 after the first step, ... */
      at?: Expr
    })
  | (FeatureBase & {
      /** One rigid piece of a folded sheet, between creases. */
      type: 'origami_facet'
      of: string
      /** 1-based. */
      facet: number
    })
  | (FeatureBase & {
      /** A part of the official LDraw library (a LEGO-compatible brick, beam, pin, axle, wheel...), placed free or attached to another brick's connector. */
      type: 'brick'
      /** LDraw part number, e.g. "3001" (Brick 2 x 4), "32524" (Technic Beam 7). */
      part: string
      /** LDraw color code (doc colors: brick-colors.ts). */
      ldraw_color: number
      attach?: BrickAttach
    } & Transform)
  | (FeatureBase & {
      /**
       * LEGO-compatible connectors on a printed part: studs on a face, or
       * anti-stud pockets, Technic pin holes or axle holes into it. With
       * target, the part is changed (studs added, holes cut); without, the
       * studs or hole tools are a body of their own. Bricks attach to them.
       */
      type: 'brick_interface'
      kind: 'studs' | 'antistuds' | 'pin_holes' | 'axle_holes'
      /** Centers on the part's surface, mm: a stud's base, a hole's opening. */
      at: Vec3E[]
      /** The way out of the surface (default Z: studs up, holes opening upward). */
      axis?: 'X' | 'Y' | 'Z' | '-X' | '-Y' | '-Z'
      /** Holes: depth into the part, mm (default 8, one module). */
      depth?: Expr
      /** Extra diameter for printed fits, mm (default 0.2 for holes and pockets, 0 for studs). */
      clearance?: Expr
      target?: string
    })

/**
 * One flange of a sheet metal part: a bend along an edge of the base, then a
 * straight leg of length (outside mould line: from the virtual sharp of the
 * outside faces). then: further bends at the end of the leg (a Z or a U).
 */
export interface SheetFlange {
  /** Base edge: "+X"/"-X"/"+Y"/"-Y" (the edge whose outward normal faces that way) or an index (edge i runs from point i to i+1). */
  edge: '+X' | '-X' | '+Y' | '-Y' | number
  length: Expr
  angle?: Expr
  direction?: 'up' | 'down'
  bend_radius?: Expr
  /** Shortens the flange at both ends along the edge, mm. */
  inset?: Expr
  /** Relief slots where the flange ends inside the edge (default T wide, R + T deep); false for none. */
  relief?: false | { width?: Expr; depth?: Expr }
  /** A 180° fold instead of angle: closed (inside radius 0.5·T by default) or open (gap between the legs, default T). */
  hem?: SheetHem
  then?: { length: Expr; angle?: Expr; direction?: 'up' | 'down'; bend_radius?: Expr; hem?: SheetHem }[]
}

/**
 * closed/open: a 180° fold. teardrop: a round end (inside radius, default T)
 * bent past 180° so the leg comes back to the sheet; the angle follows from
 * the leg length, gap is the tip's clearance to the sheet (default T/10).
 */
export type SheetHem = 'closed' | 'open' | 'teardrop' | { kind: 'closed' | 'open' | 'teardrop'; gap?: Expr; radius?: Expr }

/** One step of an origami: exactly one of line, bring, unfold or turn. Points are where the paper lies at that step, seen from above. */
export interface OrigamiFold {
  caption?: string
  line?: [Vec2E, Vec2E]
  /** With line: a point on the paper that moves. */
  flap?: Vec2E
  /** Fold the first point onto the second. */
  bring?: [Vec2E, Vec2E]
  /** Open the fold of this step (1-based) again, to angle. */
  unfold?: number
  turn?: { axis: 'X' | 'Y' | 'Z'; angle?: Expr }
  angle?: Expr
  direction?: 'valley' | 'mountain'
  layers?: 'all' | 'top' | 'bottom'
  with_previous?: boolean
}

/** A beam check: Euler–Bernoulli bending of a straight member (strength.ts). */
export type BeamCheckSpec = import('./strength').BeamSpec
/**
 * Where a brick goes: one of its connectors (with) onto a connector of
 * another brick (to, at). Connectors are named "<kind> <index>" as
 * brick_connectors lists them: "stud 0", "pin_hole 3", "axle 0".
 */
export interface BrickAttach {
  to: string
  at: string
  /** The connector of this brick (default: the first that fits at). */
  with?: string
  /** Holes: the face to enter from, "+" (toward dir) or "-" (default "+"). */
  side?: '+' | '-'
  /** Along the connection axis, mm: slide an axle or a wheel along, push a pin in or out. */
  offset?: Expr
  /** Turn about the connection axis, degrees. */
  angle?: Expr
  /** Axles and holes: turn the part end for end on the axis (a wheel with its hub facing the other way). */
  flip?: boolean
}

export type StdPartKind = 'bearing' | 'linear_bearing' | 'extrusion' | 'rod' | 'nut' | 'washer' | 'screw' | 'bolt' | 'standoff' | 'servo' | 'servo_horn' | 'servo_bracket' | 'battery' | 'battery_holder' | 'sbc' | 'camera_module' | 'imu' | 'actuator' | 'tube' | 'gas_spring'

/** plain: clearance; tapped: tap drill; insert: heat-set insert hole. */
export type HoleKind = 'plain' | 'counterbore' | 'countersink' | 'tapped' | 'insert'

/**
 * A connector: a frame on a face of a body, picked by selector. Flat face:
 * origin at its center, z the outward normal. Cylindrical face (shaft or
 * bore): origin on the axis at the face's middle (or start/end), z along
 * the axis. point + axis give one by hand.
 */
export interface MateConnector {
  /** A named connector of a std_part ("bore", "top", "head_seat"; list_connectors shows them). */
  name?: string
  face?: Selector
  /** Cylinders: where on the axis (default middle). start = low end along z, end = high end. */
  at?: 'middle' | 'start' | 'end'
  /** Turn z the other way. */
  reverse?: boolean
  /** Explicit frame instead of a face (in the body's own coordinates before the move). */
  point?: Vec3E
  axis?: Vec3E
  /** Angle 0 as for this connector turned back by turn_z degrees about world Z, then turned with it (copies by repeat_assembly). */
  turn_z?: number
  /** point + axis on the fixed body in its own coordinates before its mate move (follows it). */
  local?: boolean
}

/**
 * Places a body so a connector on it meets a connector on another,
 * earlier body (which stays and is not consumed).
 */
export interface Mate {
  to: string
  /** The connector on the other (fixed) body. */
  to_connector: MateConnector
  /** The connector on the body being placed. */
  connector: MateConnector
  /**
   * fastened: the two frames meet with z opposite (a part set on a face, a
   * screw head on its seat); concentric: z axes collinear and pointing the
   * same way (shaft in a bore), offset slides along it; planar: like
   * fastened, then offset_uv moves in the plane.
   */
  kind: 'fastened' | 'concentric' | 'planar' | 'revolute' | 'slider' | 'cylindrical'
  /** revolute / cylindrical: [min, max] angle in degrees; slider: [min, max] offset in mm. */
  limits?: [number, number]
  /** cylindrical: [min, max] offset in mm. */
  offset_limits?: [number, number]
  /** Along the fixed connector's z, mm: a gap (fastened, planar) or a slide (concentric, slider, cylindrical). */
  offset?: Expr
  /** Turn about the shared axis, degrees. */
  angle?: Expr
  /** Turn the placed body end for end on the axis. */
  flip?: boolean
  /** planar: [u, v] mm in the fixed face's frame (u: world X, or Y when the face faces ±X). */
  offset_uv?: Vec2E
  /** revolute / slider: the value is unknown, solved so every closing joint holds (angle / offset is the starting guess, it picks the branch). */
  solve?: boolean
  /** A second joint that closes a loop: this body's connector must also sit on a connector of another body (linkage.ts). */
  close?: MateClose
}

/** The closing joint of a loop: revolute = pin on pin (origins meet), slider = pin in a slot (origin on the other's z line). */
export interface MateClose {
  to: string
  to_connector: MateConnector
  connector: MateConnector
  kind?: 'revolute' | 'slider'
}

export type FeatureType = Feature['type']

/**
 * A check is a requirement the design must keep meeting: "wall >= 1.6",
 * "fits(board, case_inner)". run_checks evaluates all of them; a parameter
 * change that breaks one is visible at once.
 */
export type Check =
  | { name: string; kind: 'expr'; expr: string; note?: string }
  | { name: string; kind: 'min_distance'; a: string; b: string; min: Expr; note?: string }
  | { name: string; kind: 'no_overlap'; a: string; b: string; /** Intended overlap, mm³ (snap-fit clips). */ allow?: number; note?: string }
  | { name: string; kind: 'inside'; inner: string; outer: string; margin?: Expr; note?: string }
  | { name: string; kind: 'volume'; target: string; min?: Expr; max?: Expr; note?: string }
  | { name: string; kind: 'overhang'; target: string; angle?: Expr; axis?: '+Z' | '-Z' | '+X' | '-X' | '+Y' | '-Y'; max_area?: Expr; note?: string }
  | { name: string; kind: 'min_wall'; target: string; min: Expr; note?: string }
  /** Mass in g within limits; density g/cm³ or the body's material density. */
  | { name: string; kind: 'mass'; target: string; min?: Expr; max?: Expr; density?: Expr; note?: string }
  /** A modelled shaft in a modelled bore keeps an ISO 286 fit: diameters within their classes, axes in line. */
  | { name: string; kind: 'fit'; fit: string; hole: string; hole_face: Selector; shaft: string; shaft_face: Selector; note?: string }
  /** A beam keeps its safety factor and deflection limit (Euler–Bernoulli, not FEA). */
  | ({ name: string; kind: 'beam'; note?: string } & BeamCheckSpec)
  /** Voxel FEA of a body keeps its safety factor and displacement limit (kernel/fea.ts). */
  | ({ name: string; kind: 'fea'; note?: string } & import('./kernel/fea').FeaSpec)
  /** Every visible part is held (check_assembly): no floating bodies, no hole pointing into a part without a hole; ok when it finds no errors. */
  | { name: string; kind: 'assembly'; ignore?: string[]; ground?: string[]; tol?: number; strict?: boolean; note?: string }
  /** The cut of target by a plane normal to axis at a coordinate has a number of closed loops (and an area) within limits. */
  | { name: string; kind: 'section'; target: string; axis: 'X' | 'Y' | 'Z'; at: Expr; loops?: number; min_loops?: number; max_loops?: number; holes?: number; min_area?: Expr; max_area?: Expr; note?: string }
  /** target stands on the plane z = at: its lowest point is there (within tol), its contact area ≥ min_area and its center of mass over the footprint. */
  | { name: string; kind: 'grounded'; target: string; at?: Expr; tol?: number; min_area?: Expr; note?: string }

export interface Doc {
  version: 1
  units: 'mm'
  parameters: Parameter[]
  sketches: Sketch[]
  features: Feature[]
  checks: Check[]
  pcb?: Pcb
  /** How bodies look (display only): PBR materials, assigned per feature. */
  materials?: Material[]
  /** Labels and images projected onto bodies (display only). */
  decals?: Decal[]
  /** How the model moves: a driven parameter, joints, and bodies that fall and collide. */
  motion?: Motion
  /** How the design is operated in Try it: motors, screws turned by hand, sensors and a control panel. */
  rig?: Rig
  /** Legged robot: the gait set_gait wrote into the joint mates (robot-commands.ts). */
  robot?: { gait?: import('./robot-commands').GaitDoc }
  /** Exploded view (display only): bodies moved apart to show the assembly. */
  explode?: Explode
  /** How the design is presented (display only): labelled callouts and a guided tour. */
  presentation?: Presentation
  /** How it is made: the printer, which way parts print, tools and assembly steps. */
  build?: BuildInfo
  /** Who builds what: modules drawn as a sketch until they are built, and where they meet. */
  plan?: Plan
  /** Named sets of bodies (the lid with its clear windows): export and select them together. */
  groups?: BodyGroup[]
  /** Named variants of the design: parameter values that replace the base ones. */
  configurations?: Configuration[]
  /** The configuration the design is built with; none = the base parameters. */
  configuration?: string
  /** LDraw library files the brick features use, by library path ("parts/3001.dat", "p/stud.dat"); fetched once when a part is added. */
  ldraw?: { files: Record<string, string> }
  meta: {
    description?: string
    /** Markdown: what it is, how to make and use it. */
    readme?: string
    /** Versions given with set_version, oldest first; the last is the current one. */
    releases?: Release[]
    /** Changes made since the last release (counted by applyOp). */
    changes?: number
    /** How lengths are shown (display only: the design is always in mm). */
    display?: DisplayUnits
  }
}

/** A version of the design: a semantic version and what changed. */
export interface Release {
  version: string
  notes: string
  /** ISO time it was set. */
  at?: string
}

/** How lengths are shown and typed in the viewport, dimension lines and drawings; the document stays in mm. */
export interface DisplayUnits {
  /** mm (default) or inch. */
  unit?: 'mm' | 'in'
  /** Decimals shown (default 2 for mm, 3 for inch). */
  decimals?: number
}

/** A named set of parameter values (a variant: "ESP32-S3", "large"). */
export interface Configuration {
  name: string
  values: Record<string, Expr>
  note?: string
}

/**
 * The parameters a document builds with: the base ones, with the active
 * configuration's values in place of theirs (or of the named one).
 */
export function effectiveParameters(doc: Doc, configuration = doc.configuration): Parameter[] {
  const c = configuration ? doc.configurations?.find((x) => x.name === configuration) : undefined
  if (!c) return doc.parameters
  return doc.parameters.map((p) => (p.name in c.values ? { ...p, expr: c.values[p.name] } : p))
}

/** The document as built with another configuration (undefined: the base parameters). */
export function withConfiguration(doc: Doc, configuration: string | undefined): Doc {
  if (configuration && !doc.configurations?.some((c) => c.name === configuration)) {
    const known = doc.configurations?.map((c) => c.name) ?? []
    throw new Error(`no configuration "${configuration}"; configurations are: ${known.join(', ') || '(none; add one with set_configuration)'}`)
  }
  const next = { ...doc }
  if (configuration) next.configuration = configuration
  else delete next.configuration
  return next
}

/**
 * An exploded view: each listed body (or every body of a group) is drawn
 * moved by offset [x, y, z] mm when the view is exploded. Display only: the
 * model, checks and exports stay where they are built.
 */
export interface Explode {
  steps: { names: string[]; offset: Vec3E; note?: string }[]
}

/** What the person who builds the design needs (changes no geometry). */
export interface BuildInfo {
  /** A printer of PRINTERS, or a bed of its own size. */
  printer?: string
  bed?: [number, number, number]
  /** Per body, the model direction that lies on the print bed. */
  down?: Record<string, '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z'>
  tools?: string[]
  steps?: BuildStep[]
}

export interface BuildStep {
  title: string
  text?: string
  /** Bodies put in place, or a prefix ending in "*". */
  adds?: string[]
  /** Things used that are not bodies (glue, wood screws). */
  hardware?: string[]
  view?: TourView
}

/** A rough shape of a planned module, world mm. */
export type PlanShape =
  | { kind: 'box'; center: Vec3E; size: Vec3E; rotate?: Vec3E }
  | { kind: 'cylinder'; from: Vec3E; to: Vec3E; r: Expr; r2?: Expr }
  | { kind: 'sphere'; center: Vec3E; r: Expr }
  | { kind: 'outline'; plane: Plane; points: Vec2E[]; from: Expr; to: Expr }

/** A part of the machine one agent builds. It owns the names <name> and <name>_... */
export interface PlanModule {
  name: string
  title?: string
  brief?: string
  /** The space it may use: [min, max]. */
  envelope: [Vec3E, Vec3E]
  sketch?: PlanShape[]
  /** Bodies of it that are not named after it. */
  bodies?: string[]
  color?: string
  owner?: string
  status?: 'planned' | 'building' | 'done'
}

/** Where two modules meet. shaft: a has the shaft, b the bore; bolt: a hole in both; face: a's face looks along axis at b's. */
export interface PlanInterface {
  name: string
  kind: 'shaft' | 'bolt' | 'face'
  a: string
  b: string
  at: Vec3E
  axis: Vec3E
  d?: Expr
  gap?: Expr
  tol?: Expr
  /** Intended overlap, mm³. */
  overlap?: number
  note?: string
}

export interface Plan {
  modules: PlanModule[]
  interfaces?: PlanInterface[]
}

/** A named set of bodies that belong together, e.g. a printed shell and the clear parts printed into it. */
export interface BodyGroup {
  name: string
  bodies: string[]
  note?: string
}

/**
 * Presentation (display only, like explode): callouts name a body with a
 * leader line and can show live numbers; a tour is a sequence of shots the
 * viewport plays by itself until the user takes over. Nothing here changes
 * the model, checks or exports.
 */
export interface Presentation {
  callouts?: Callout[]
  tour?: TourStep[]
  /** Legacy documents only. The viewport ignores this flag. */
  auto_play?: boolean
  /** Paths a point on a moving body draws over the motion (a foot, a coupler point, a pen tip). */
  traces?: Trace[]
  /** Plots of quantities over the driven parameter (a joint angle, a traced point's height, an expression). */
  charts?: Chart[]
}

export interface Chart {
  name: string
  title?: string
  series: ChartSeries[]
  /** Driven parameter range (default the motion's range, else one turn from the current value). */
  range?: [Expr, Expr]
}

/**
 * One line of a chart. body + of: the joint value of a moving body (its own
 * angle in degrees or offset in mm, as its mate or gear has it). trace + axis:
 * a coordinate (mm) of a traced point. expr: an expression of the parameters,
 * with the driven parameter running over the range.
 */
export type ChartSeries = { label?: string; color?: string } & ({ body: string; of: 'angle' | 'offset' } | { trace: string; axis: 'x' | 'y' | 'z' } | { expr: string; unit?: string })

export interface Trace {
  name: string
  body: string
  /** The point, world mm as the body is built (at the parameter's current value); it moves with the body. */
  at: Vec3E
  /** #rrggbb (default the accent orange). */
  color?: string
  /** Driven parameter range to sample (default the motion's range, else one turn from the current value). */
  range?: [Expr, Expr]
}

export interface Callout {
  name: string
  body: string
  /** Point the leader starts at (world mm); default the top centre of the body. Follows the body when it moves. */
  at?: Vec3E
  /** Label text; {expr} is replaced by its value (parameters, and the driven one while playing), e.g. "crank {crank_angle}°". */
  text: string
  /** Decimals for {expr} values (default 1). */
  decimals?: number
}

export type TourView = 'iso' | 'iso_back' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right'

export interface TourStep {
  /** Caption shown while the step plays. */
  caption?: string
  view?: TourView
  /** Frame the camera on these bodies (default the whole model). */
  focus?: string[]
  /** Bodies drawn solid; the rest are ghosts. */
  isolate?: string[]
  section?: { axis: 'X' | 'Y' | 'Z'; at: Expr; flip?: boolean }
  /** Exploded view fraction 0..1 (needs set_explode). */
  explode?: number
  shading?: 'normal' | 'realistic' | 'xray'
  /** Callouts shown (default all; [] none). */
  callouts?: string[]
  /** Traces shown (default all; [] none). */
  traces?: string[]
  /** Charts shown in the panel (default none). */
  charts?: string[]
  /** Run the motion (Play) during the step. */
  play?: boolean
  /** Instead of play: the driven parameter runs from..to while the step holds. */
  drive?: [Expr, Expr]
  /** Seconds the step holds after the camera arrives (default 3). */
  hold?: number
  /** Orbit the camera this many degrees about the vertical during the step. */
  orbit?: number
}

// ── Motion ─────────────────────────────────────────────────────────────
// Kinematics are exact: a joint turns or slides a body in proportion to a
// parameter (gears get their joints from the mesh solver). Physics is for
// loose parts: they fall and collide with everything else, which is solid
// (moving joint bodies push them). Neither changes the document while it
// plays; stopping writes the driven parameter back once.

export interface Joint {
  body: string
  /**
   * rotate: about axis through origin; slide: along axis. follow: copy
   * another body's motion (a crank on a worm shaft). cam: the body slides as
   * the follower of a cam feature.
   */
  kind: 'rotate' | 'slide' | 'follow' | 'cam'
  axis?: Vec3E
  origin?: Vec3E
  /** Degrees (rotate) or mm (slide) per unit of param. */
  rate?: Expr
  /** Signed axial travel per revolution of a rotating screw (mm). */
  lead?: Expr
  /** Instead of rate: the angle or travel as an expression of the drive parameter (nonlinear, e.g. "8*sin(crank)"). */
  position?: string
  param?: string
  follow?: string
  /** cam: the cam feature this body follows. */
  cam?: string
}

export interface PhysicsBody {
  name: string
  /** g/cm³ (steel 7.8, PLA 1.25, wood 0.6). */
  density?: number
  friction?: number
  restitution?: number
  /** Start velocity, mm/s. */
  velocity?: [number, number, number]
  /** Start spin, degrees/s about x, y, z. */
  spin?: [number, number, number]
  /** Deformable instead of rigid: simulated with NeDO (tetrahedra, Stable Neo-Hookean). */
  soft?: SoftSpec
}

export type SoftMaterial = 'tpu_95a' | 'tpu_85a' | 'rubber' | 'silicone' | 'foam' | 'jelly'

export interface SoftSpec {
  material?: SoftMaterial
  /** Young's modulus, MPa (overrides the material's). */
  E?: number
  /** Poisson's ratio (overrides the material's). */
  nu?: number
  /** Tetrahedral cell size, mm (default: about 400 cells in the body). */
  resolution?: number
  /** NeDO iterations per substep, 1..30 (default 10). */
  iterations?: number
  /** Wobble damping (strain-rate), s (default 0.01). */
  damping?: number
  /** Fasten to this body: the soft body's nodes touching it move with it. */
  pin?: string
}

export interface Motion {
  /** The parameter Play advances, and how. */
  drive?: { param: string; speed: number; mode?: 'forever' | 'loop' | 'bounce'; range?: [number, number] }
  joints?: Joint[]
  physics?: { bodies: PhysicsBody[]; gravity?: number; floor?: boolean }
}

// ── Rig ────────────────────────────────────────────────────────────────
// What makes the design run in Try it (try-world.ts, rig-run.ts). Commands
// are expressions over control, sensor and parameter names.

export interface Actuator {
  name: string
  /** The body whose joint it drives (a gear, a mated link, a slide, a screw). */
  body: string
  /** speed: rpm or mm/s; position: degrees or mm; force: N·m or N. */
  mode: 'speed' | 'position' | 'force'
  command: string
  /** On while this is not 0 (default on). */
  power?: string
  /** Brake 0..1 of the holding torque. */
  brake?: string
  /** A servo or actuator of the library whose datasheet gives torque and speed. */
  part?: string
  /** Stall torque N·m (slides: force N) and no-load speed rpm (mm/s). */
  torque?: number
  speed?: number
  /** Does not turn back without power (worm or lead screw drive). */
  self_locking?: boolean
}

export interface Sensor {
  name: string
  kind: 'angle' | 'speed' | 'position' | 'torque' | 'clamp' | 'coordinate' | 'distance' | 'touch' | 'tilt' | 'expr'
  body?: string
  to?: string
  actuator?: string
  axis?: 'X' | 'Y' | 'Z'
  at?: [number, number, number]
  to_at?: [number, number, number]
  expr?: string
  label?: string
  unit?: string
  /** Not in the panel (a limit switch only the logic reads). */
  hidden?: boolean
}

export interface Control {
  name: string
  kind: 'switch' | 'button' | 'slider' | 'choice' | 'joystick'
  label?: string
  min?: number
  max?: number
  step?: number
  default?: number
  unit?: string
  /** Sliders and joysticks: jumps back to the default when let go. */
  spring?: boolean
  options?: { label: string; value: number }[]
}

export interface RigScrew {
  body: string
  /** The part with the thread (default: the still parts). */
  into?: string
  size?: string
  d?: number
  pitch?: number
  head_d?: number
  /** Direction it moves when tightened, and a point on its axis; std_part screws know theirs. */
  axis?: [number, number, number]
  origin?: [number, number, number]
  left_hand?: boolean
  /** Travel from where it is built to where the head touches, mm (default 0: built seated). */
  to_seat?: number
  /** How far it is backed out when Try it starts, mm. */
  start_out?: number
  /** Thread in the material when seated, mm. */
  engagement?: number
  /** Length of the parts it clamps, mm, and their Young's modulus, MPa. */
  grip?: number
  clamped_E?: number
  friction?: number
  /** Torque to turn it before it touches (lock nut, plastic thread), N·m. */
  running_torque?: number
}

export interface Rig {
  title?: string
  /** The still parts are fixed (a machine on a bench); false: it stands free (a vehicle). */
  held?: boolean
  actuators?: Actuator[]
  sensors?: Sensor[]
  controls?: Control[]
  screws?: RigScrew[]
}

/** Fonts for text features (outlines become geometry). */
export type FontName = 'regular' | 'bold'

/** One primitive of a blob, with how it joins what came before. Lengths in mm (expressions allowed). */
export type BlobPartSpec = (
  | { shape: 'sphere'; at: Vec3E; r: Expr }
  | { shape: 'ellipsoid'; at: Vec3E; radii: Vec3E; rotate?: Vec3E }
  | { shape: 'capsule'; a: Vec3E; b: Vec3E; r: Expr; r2?: Expr }
  | { shape: 'box'; at: Vec3E; size: Vec3E; round?: Expr; rotate?: Vec3E }
  | { shape: 'torus'; at: Vec3E; R: Expr; r: Expr; rotate?: Vec3E }
) & { op?: 'union' | 'cut' | 'intersect'; blend?: Expr; mirror?: 'X' | 'Y' | 'Z' }

// ── Appearance ─────────────────────────────────────────────────────────
// Materials and decals never change geometry, exports or checks; they only
// change how the viewport and render draw a body.

export type TexturePattern = 'noise' | 'brushed' | 'scratches' | 'wood' | 'leather' | 'checker' | 'grid' | 'dots' | 'knurl'

/**
 * One texture map: a procedural pattern (tileable, seeded) or an image URL.
 * Values follow the map's meaning: albedo mixes color → color2, roughness
 * and metallic vary around the material's value by ±strength/2, normal and
 * displacement use the pattern as a height field.
 */
export interface TextureMap {
  pattern?: TexturePattern
  image?: string
  /** Tile size in mm (default: the material's uv.scale). */
  scale?: number
  /** 0..1 for most maps; mm of relief for displacement. */
  strength?: number
  /** albedo: second color the pattern mixes in. */
  color2?: string
  seed?: number
}

export interface UVMapping {
  /** box: each face from its dominant axis; planar: along axis; cylindrical: around axis. */
  projection: 'box' | 'planar' | 'cylindrical'
  axis?: 'X' | 'Y' | 'Z'
  /** Tile size in mm. */
  scale?: number
  /** Degrees. */
  rotation?: number
  /** [u, v] in mm. */
  offset?: [number, number]
}

export interface Material {
  name: string
  color: string
  /** 0 dielectric .. 1 metal. */
  metalness?: number
  /** 0 mirror .. 1 matte. */
  roughness?: number
  opacity?: number
  /** Light it gives off, 0..1 of its color (screens, LEDs). */
  emissive?: number
  /** Clear lacquer layer, 0..1 (car paint, glossy plastic). */
  clearcoat?: number
  /** g/cm³: what bodies with this material weigh (mass_properties, mass checks). Not display. */
  density?: number
  uv?: UVMapping
  maps?: { albedo?: TextureMap; normal?: TextureMap; roughness?: TextureMap; metallic?: TextureMap; ao?: TextureMap; displacement?: TextureMap }
  note?: string
}

/**
 * A decal is projected onto a body along -normal at a point: text (drawn
 * with a CSS font) or an image, size [w, h] mm on the surface, depth the
 * thickness of the projection box.
 */
export interface Decal {
  name: string
  target: string
  at: Vec3E
  /** Direction the decal faces (out of the surface). */
  normal: [number, number, number]
  /** Which way is up on the decal (default +Z, or +Y when the decal faces ±Z). */
  up?: [number, number, number]
  size: Vec2E
  depth?: Expr
  rotation?: Expr
  text?: string
  image?: string
  /** Text color, or a tint for images. */
  color?: string
  background?: string
  /** Cap height of the text in mm (default fits the decal). */
  font_size?: Expr
  font?: string
  weight?: number
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom'
  roughness?: number
  metalness?: number
  emissive?: number
  opacity?: number
}

// ── PCB ────────────────────────────────────────────────────────────────
// Board coordinates are the world XY plane in mm (y up); the board's
// bottom face sits at z = placement.z, so an enclosure can be designed
// around it with the same parameters.

export type CopperLayer = 'F.Cu' | 'B.Cu' | 'In1.Cu' | 'In2.Cu' | 'In3.Cu' | 'In4.Cu'

/** Copper layer counts a board can have. */
export type LayerCount = 2 | 4 | 6

/** Every copper layer name, for schemas. */
export const COPPER_LAYERS = ['F.Cu', 'In1.Cu', 'In2.Cu', 'In3.Cu', 'In4.Cu', 'B.Cu'] as const

/** The copper layers a via joins: its span (top to bottom), or every layer. */
export function viaLayers(v: { span?: [CopperLayer, CopperLayer] }, layers: LayerCount): CopperLayer[] {
  const all = copperLayersOf(layers)
  if (!v.span) return all
  const [i, j] = v.span.map((l) => all.indexOf(l)).sort((a, b) => a - b)
  return i < 0 || j < 0 ? all : all.slice(i, j + 1)
}

/** The copper layers of a board, top to bottom. */
export function copperLayersOf(layers: LayerCount): CopperLayer[] {
  return layers === 6 ? ['F.Cu', 'In1.Cu', 'In2.Cu', 'In3.Cu', 'In4.Cu', 'B.Cu'] : layers === 4 ? ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'] : ['F.Cu', 'B.Cu']
}

/**
 * The physical build-up of a board: copper and dielectric thicknesses and the
 * dielectric constant, top to bottom. Used for impedance and for the
 * manufacturing report; layer count still comes from Pcb.layers.
 */
export interface Stackup {
  /** Preset it came from (e.g. "jlcpcb-4l-7628"), for the report. */
  preset?: string
  /** Copper thickness per layer, µm (35 = 1 oz), top to bottom. */
  copper: number[]
  /** Dielectric between each pair of copper layers, top to bottom: thickness mm and εr. */
  dielectric: { thickness: number; er: number; kind?: 'core' | 'prepreg' }[]
  /** Solder mask thickness µm and εr (outer layers). */
  mask?: { thickness: number; er: number }
}

export interface P {
  x: number
  y: number
}

export interface Pad {
  number: string
  shape: 'rect' | 'oval' | 'circle' | 'polygon'
  /** Relative to the footprint origin. */
  at: P
  /** Degrees CCW. */
  rotation: number
  w: number
  h: number
  /** Polygon outline relative to at, unrotated. */
  polygon?: P[]
  drill?: { d: number; slot?: number; plated: boolean; /** Slot centerline ends relative to the pad center, before pad rotation. */ ends?: [P, P] }
  layer: 'top' | 'bottom' | 'through'
}

export interface Footprint {
  name: string
  pads: Pad[]
  /** Silk lines [x1, y1, x2, y2, width] relative to the origin. */
  silk: [number, number, number, number, number][]
  /** Body outline used for courtyard checks and 3D blocks. */
  courtyard: P[]
  /** NPTH holes of the part (locating posts). */
  holes?: { at: P; d: number }[]
  /** Pad number → pin name from the symbol ("1" → "GND"). */
  pins: Record<string, string>
  /** Body height above the board, mm (estimate; settable). */
  height?: number
  /** EasyEDA 3D model reference, in footprint coordinates. */
  model?: Model3D
  /** Schematic symbol (EasyEDA units are 10 mil; we keep them as given). */
  symbol?: SymbolDef
}

/**
 * A schematic symbol in symbol-local units (EasyEDA's 10-mil grid, y down):
 * body rectangles/ellipses and pins with their connection point.
 */
export interface SymbolDef {
  rects: [number, number, number, number][]
  circles: [number, number, number][]
  /** Body lines (EasyEDA PL/PG polylines): [x0, y0, x1, y1, ...]. */
  lines?: number[][]
  pins: { number: string; name: string; x: number; y: number; /** direction the pin points out of the body, degrees */ dir: number; length: number }[]
}

export interface Model3D {
  uuid: string
  /** Where the model's bounding box center sits (footprint mm). */
  origin: P
  /** Height of the model's bottom above the board face (negative for THT legs). */
  z: number
  /** EasyEDA euler rotation in degrees (XYZ). */
  rotation: [number, number, number]
}

export interface Component {
  ref: string
  /** LCSC part number, e.g. "C6186". */
  lcsc: string
  value?: string
  mpn?: string
  description?: string
  package?: string
  basic?: boolean
  at: Vec2E
  rotation?: Expr
  side?: 'top' | 'bottom'
  /** Edge-mounted (USB, headers): the body may overhang the board edge; pads must stay on it. */
  edge?: boolean
  /** Schematic position [x, y] in symbol units (10 mil), set by the user or auto-placed. */
  sch?: [number, number]
  /** Schematic sheet the symbol is drawn on (default "main"); nets that leave a sheet are labelled with where they go. */
  sheet?: string
  note?: string
  height?: Expr
  footprint: Footprint
  /** Explicit electrical intent, keyed by canonical pad number (never guessed from pin names). */
  pin_rules?: Record<string, { type: PinType; required?: boolean }>
  /** Not assembled: bare copper (solder pads, test points) or a part fitted by hand. Left out of the BOM and CPL. */
  dnp?: boolean
  /**
   * A real 3D model (STEP/STL URL) for the part body, in footprint
   * coordinates: x/y on the board, z up from the board face the part sits on.
   * Replaces the courtyard block as body part_<ref>.
   */
  model?: PartModel
}

export type PinType = 'input' | 'output' | 'bidirectional' | 'passive' | 'power_in' | 'power_out' | 'open_drain' | 'no_connect'

export interface PartModel {
  url: string
  /** Degrees about X, Y, Z (applied first), then translate. */
  rotate?: Vec3E
  translate?: Vec3E
  scale?: Expr
}

export interface Net {
  name: string
  /** Pin refs "U1.3" (pad numbers, resolved from names on connect). */
  pins: string[]
  class?: string
}

export interface NetClass {
  name: string
  track: number
  clearance: number
  via_drill: number
  via_diameter: number
  /** Continuous current (A) any net of the class carries: DRC checks track width per IPC-2221. */
  current?: number
  /** Allowed temperature rise (°C) for current, default 10. */
  temp_rise?: number
  /** Peak working voltage (V) of the class's nets vs. ground: DRC checks IPC-2221 spacing. */
  voltage?: number
  /**
   * Required creepage (surface path) to nets at another voltage: mm, or "ac" / "dc" to take it from
   * IEC 62368-1 Table 17 (basic insulation, pollution degree 2, material group IIIa/b) at the voltage difference.
   */
  creepage?: number | 'ac' | 'dc'
}

export interface Track {
  net: string
  layer: CopperLayer
  width: number
  points: [number, number][]
}

export interface Via {
  net: string
  at: [number, number]
  drill: number
  diameter: number
  /** Copper layers it joins, top first (default all: a through via). Blind: from an outer layer; buried: inner only. */
  span?: [CopperLayer, CopperLayer]
  /** Placed by stitch_vias (replaced when it runs again). */
  stitch?: boolean
  /** In a pad of its net on purpose: the fab must fill and cap it (via-in-pad, POFV). */
  in_pad?: boolean
}

/**
 * A copper pour. The fill is computed (never stored): the zone polygon
 * (default: the whole board) minus clearance around other nets' copper,
 * with thermal spokes to same-net pads and islands that reach no pad of
 * the net removed.
 */
export interface Zone {
  net: string
  layer: CopperLayer
  /** Polygon in board coordinates; omitted = the board outline. */
  polygon?: [number, number][]
  clearance?: number
  /** Distance kept from the board edge. */
  edge?: number
  thermal?: { gap: number; spoke: number } | false
  /** Higher priority zones are filled first; lower ones give way to them (as in KiCad). */
  priority?: number
}

export interface DiffPair {
  name: string
  /** Positive and negative nets. */
  p: string
  n: string
  /** Track width and edge-to-edge gap, mm (from impedance). */
  width: number
  gap: number
  /** Allowed length difference between the two, mm (default 0.15). */
  skew?: number
  /** Target differential impedance, for the report. */
  impedance?: number
}

export interface LengthGroup {
  name: string
  nets: string[]
  /** Allowed spread from the longest, mm. */
  tolerance: number
  /** Optional absolute bounds on every net's length, mm. */
  min?: number
  max?: number
}

/** A region of the board that forbids tracks, vias, pours and/or parts, on some copper layers (parts: by side). */
export interface Keepout {
  name: string
  polygon: [number, number][]
  /** Copper layers it applies to; default all. Parts follow the side of these layers (F.Cu top, B.Cu bottom). */
  layers?: CopperLayer[]
  forbid: ('tracks' | 'vias' | 'pours' | 'parts')[]
  note?: string
}

export type MaskColor = 'green' | 'black' | 'white' | 'blue' | 'red' | 'purple' | 'yellow'
export type SilkColor = 'white' | 'black'

/** Prepared, normalized ink polygons: width 1 mm, centered at the origin. */
export interface BoardArtwork {
  name: string
  kind: 'text' | 'image'
  text?: string
  at: Vec2E
  width: Expr
  rotation?: Expr
  side: 'top' | 'bottom'
  regions: P[][][]
}

export interface Pcb {
  /** Board outline: a closed XY sketch (inner circles become holes) or a rect. */
  outline: { sketch: string } | { rect: { w: Expr; h: Expr; r?: Expr; center?: Vec2E } }
  thickness: Expr
  layers: LayerCount
  /** Fab limits it is checked against: jlcpcb (standard), jlcpcb-multilayer (small vias, 4+ layers) or pcbway (standard). */
  rules: 'jlcpcb' | 'jlcpcb-multilayer' | 'pcbway'
  /** The assembled board gets a conformal coating: outer-layer voltage spacing uses IPC-2221 column A6 instead of B2. */
  conformal_coating?: boolean
  /** Physical layer build-up (set_stackup); thickness follows it when set. */
  stackup?: Stackup
  placement?: { z?: Expr }
  components: Component[]
  nets: Net[]
  classes: NetClass[]
  tracks: Track[]
  vias: Via[]
  zones?: Zone[]
  /** Teardrops where tracks meet pads and vias (derived when the board is resolved). */
  teardrops?: { length?: number; width?: number }
  /** Differential pairs: two nets routed side by side at a gap (USB D+/D−, LVDS). */
  diff_pairs?: DiffPair[]
  /** Nets whose routed lengths must match (a bus, a pair's two halves), within a tolerance. */
  length_groups?: LengthGroup[]
  /** Areas where some things may not go: copper (tracks, vias, pours) or parts (antenna clearance, under a connector). */
  keepouts?: Keepout[]
  /** Milled slots through the board (isolation between high- and low-voltage copper): board cutouts. */
  slots?: { name: string; from: [number, number]; to: [number, number]; width: number }[]
  /** Schematic wires between pins of the same net (drawing only; the netlist decides connectivity). */
  wires?: Wire[]
  holes: { at: Vec2E; d: Expr }[]
  style?: { mask: MaskColor; silk: SilkColor }
  artwork?: BoardArtwork[]
}

/** A schematic wire from pin a to pin b ("R1.2"), with optional bend points (symbol units). */
export interface Wire {
  a: string
  b: string
  points?: [number, number][]
}

export function emptyDoc(): Doc {
  return { version: 1, units: 'mm', parameters: [], sketches: [], features: [], checks: [], meta: {} }
}

/** Fills fields added after a document was written. */
export function normalizeDoc(doc: Doc): Doc {
  if (!doc.sketches) doc.sketches = []
  return doc
}

/**
 * A deep copy of the document for a command to change. JSON, not
 * structuredClone: the doc may be a Svelte state proxy, and it is plain
 * data by design.
 */
export function cloneDoc(doc: Doc): Doc {
  return normalizeDoc(JSON.parse(JSON.stringify(doc)) as Doc)
}

/** Sketches a feature uses. */
export function sketchesOf(f: Feature): string[] {
  if ((f.type === 'extrude' || f.type === 'revolve' || f.type === 'sweep') && f.sketch) return [f.sketch]
  if (f.type === 'loft') return f.sections.flatMap((s) => (s.sketch ? [s.sketch] : []))
  return []
}

/** Features a feature depends on without consuming them (a gear follows the gear it meshes with). */
export function refsOf(f: Feature): string[] {
  if (f.type === 'gear') {
    const r = f.mesh?.with ?? f.coaxial?.with
    return r ? [r] : []
  }
  if (f.type === 'geneva' && f.part === 'wheel') return [f.drive]
  if (f.type === 'solids') return [f.source]
  if (f.type === 'origami_facet') return [f.of]
  if (f.type === 'instance') return f.mate ? [f.of, f.mate.to, ...(f.mate.close ? [f.mate.close.to] : [])] : [f.of]
  if (f.type === 'snap_fit' && f.part === 'window' && f.hook) return [f.hook]
  if (f.type === 'brick' && f.attach) return [f.attach.to]
  if ((f.type === 'transform' || f.type === 'std_part') && f.mate) return f.mate.close ? [f.mate.to, f.mate.close.to] : [f.mate.to]
  if (f.type === 'hole' && f.from) return [f.from]
  if (f.type === 'fasteners') return [f.holes]
  return []
}

/** Features a feature needs built before it: what it consumes and what it reads without consuming. */
export function dependsOn(f: Feature, doc?: Doc): string[] {
  const own =
    f.type === 'solids'
      ? [...inputsOf(f), f.source]
      : f.type === 'instance' || f.type === 'origami_facet'
        ? [f.of]
        : f.type === 'snap_fit' && f.part === 'window' && f.hook
          ? [f.hook]
          : f.type === 'brick' && f.attach
            ? [f.attach.to]
            : inputsOf(f)
  // A sketch on a face needs the feature that face belongs to.
  const faces = doc ? sketchesOf(f).flatMap((n) => doc.sketches.find((s) => s.name === n)?.on?.feature ?? []) : []
  // A mated body needs the body it is mated to (read, not consumed).
  const mate = (f.type === 'transform' || f.type === 'instance' || f.type === 'std_part') && f.mate ? [f.mate.to, ...(f.mate.close ? [f.mate.close.to] : [])] : []
  if (mate.length) faces.push(...mate)
  // Hole stacks: a hole follows the hole it continues (where that part is now); fasteners need the whole stack.
  if (f.type === 'hole' && f.from) faces.push(f.from, ...(doc ? placeChain(doc, f.from, f.name).map((x) => x.name) : []))
  if (f.type === 'fasteners') {
    faces.push(f.holes)
    if (doc) for (const m of [f.holes, ...holeStack(doc, f.holes, f.name)]) faces.push(m, ...placeChain(doc, m, f.name).map((x) => x.name))
  }
  return faces.length ? [...new Set([...own, ...faces])] : own
}

/** Features that keep their input where it is (the result is the input changed in place). */
const KEEPS_PLACE = new Set<Feature['type']>(['fillet', 'chamfer', 'shell', 'hole', 'insert_boss', 'shaft_feature', 'draft', 'brick_interface', 'pattern', 'mirror', 'decimate'])

/**
 * The features that carry a body on after it is built, in order, as long as
 * it stays one rigid piece: changes in place (fillet, a further hole, a
 * union) and moves (transform). A hole's axes follow this chain. Only
 * features before `before` count (what is built when that feature builds).
 */
export function placeChain(doc: Doc, name: string, before?: string): Feature[] {
  const stop = before ? doc.features.findIndex((f) => f.name === before) : -1
  const lim = stop < 0 ? doc.features.length : stop
  const out: Feature[] = []
  let cur = name
  for (let guard = 0; guard < 500; guard++) {
    const f = doc.features.slice(0, lim).find((x) => inputsOf(x).includes(cur))
    if (!f) break
    const rigid = f.type === 'transform' || KEEPS_PLACE.has(f.type) || (f.type === 'boolean' && (f.target === cur || f.op === 'union'))
    if (!rigid) break
    out.push(f)
    cur = f.name
  }
  return out
}

/** Hole features that continue a hole stack (from pointing to it, transitively), in document order, before `before`. */
export function holeStack(doc: Doc, first: string, before?: string): string[] {
  const stop = before ? doc.features.findIndex((f) => f.name === before) : -1
  const feats = stop < 0 ? doc.features : doc.features.slice(0, stop)
  const inStack = new Set([first])
  const out: string[] = []
  for (const f of feats) {
    if (f.type === 'hole' && f.from && inStack.has(f.from) && !inStack.has(f.name)) {
      inStack.add(f.name)
      out.push(f.name)
    }
  }
  return out
}

/** The drawing profiles (SVG / DXF) a feature reads its outline from. */
export function drawingProfilesOf(f: Feature): DrawingProfile[] {
  const out: DrawingProfile[] = []
  const add = (p: Profile | undefined) => {
    if (p && (p.kind === 'svg' || p.kind === 'dxf')) out.push(p)
  }
  if (f.type === 'extrude' || f.type === 'revolve' || f.type === 'sweep') add(f.profile)
  if (f.type === 'loft') for (const s of f.sections) add(s.profile)
  return out
}

/** Features that consume other features; consumed bodies are not shown. */
export function inputsOf(f: Feature): string[] {
  switch (f.type) {
    case 'boolean':
      return [f.target, ...f.tools]
    case 'fillet':
    case 'chamfer':
    case 'shell':
    case 'transform':
    case 'pattern':
    case 'mirror':
    case 'hole':
    case 'insert_boss':
    case 'shaft_feature':
    case 'draft':
    case 'decimate':
      return [f.target]
    case 'brick_interface':
      return f.target ? [f.target] : []
    default:
      return []
  }
}

/**
 * Bodies are the features that are not consumed by a later feature: what
 * the model actually consists of right now.
 */
export function bodies(doc: Doc): Feature[] {
  const used = new Set<string>()
  for (const f of doc.features) for (const i of inputsOf(f)) used.add(i)

  return doc.features.filter((f) => !used.has(f.name) && !f.hidden)
}

export function findFeature(doc: Doc, name: string): Feature | undefined {
  return doc.features.find((f) => f.name === name)
}
