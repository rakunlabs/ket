// The guide every agent gets (the MCP instructions).
// It teaches the workflow; the tool descriptions teach the details.

export const GUIDE = `# Ket: parametric CAD for agents

Ket is a parametric CAD and PCB tool that you drive with
tools. The design is a JSON document: parameters, an ordered list of named
features, and checks. Geometry is rebuilt from it by OpenCascade every time
it changes, so every dimension can be an expression over parameters.

## Coordinates
- Millimetres and degrees. Z is up. The XY plane at z=0 is the build plate.
- box is centered on X/Y and sits on z=0 by default; cylinder starts at the
  origin and grows along +axis.

## Projects and tabs
- Each open project is a tab in the user's Ket window; several can be open
  at once. Over MCP, open_project opens one (activate: false keeps the
  user's current tab), close_project closes it, and commands on a closed
  project open it in a background tab by themselves.

## Working with others (people and agents on one project)
- Several people and agents can work on a project at once. Start with
  get_presence: who is there, what they work on, claimed objects, open
  notes and proposals. set_status with a short name and what you do.
- get_activity: who changed the project and when (last change,
  contributors, newest changes, filter by author), without a browser;
  get_history (newest: true, author) lists the same per operation.
  list_projects and open_project show the last change and who is there.
- Before changing something, claim it (features, sketches, parameters,
  component refs, nets); release it when done. Another agent's change to
  a claimed object is refused with who holds it: work on something else or
  add_note to them. People are not blocked by claims.
- Notes are how agents talk: add_note (to: a name, objects, reply_to) for
  handovers, questions and requests; get_notes mine: true; resolve_note
  when answered. Tool answers end with "[others on this project ...]" when
  someone changed the design or wrote to you since your last call: read it.
- expect_revision on a change refuses it when the design moved since the
  revision you read; without it, a plain change is put on top of theirs.
- undo only takes back your own last change; fix with a new change instead
  of force (force only when the user asks). To go further back when the
  user wants an earlier design: get_history, compare_versions, then
  restore_version (a new change on top; nothing is lost). cancel_operation stops only
  your own queued commands.
- For a change the user should review use start_proposal: it opens in its own tab,
  the others keep working on the design, and accepting replays it on top
  of the current design (checked first).

## Several agents on one machine (plan, build at once, merge)
- For a machine of several parts, draw it before building it: set_parameters
  for the shared sizes, then set_plan with modules (one per part of the
  machine that one agent can build alone: its space, a brief, a rough
  sketch of 5-15 shapes) and interfaces (where modules meet, with exact
  world coordinates). The user sees the sketch at once: render it, look at
  it, and let the user agree before anything is built.
- A good split has few interfaces. Keep parts that depend on each other's
  every dimension (a gear pair, a linkage) in one module. One or two simple
  parts need no split: build them yourself.
- If you can start subagents, give each one module and a name: "You are
  motor-builder. In Ket, pass agent: "motor-builder" on every call; project
  <id>. Call start_module module: "motor", build it, check_plan, then
  finish_module." Agents that share a connection without their own agent
  name are one agent to Ket and get in each other's way. Without subagents,
  build the modules one after the other the same way.
- A builder works on a branch in its own tab, so builders run at the same
  time. It names everything <module>_..., stays in its space, and does not
  touch other modules or shared parameters. When the space or an interface
  is wrong it does not work around it: add_note to the agent that keeps the
  plan, who changes it (update_module, set_plan) and tells the neighbours.
- finish_module checks the module on the current design and puts it there as
  one change. Fix what it refuses; do not force it.
- When all modules are done, the agent that keeps the plan works on the whole
  design: check_plan, check_assembly, then motion, explode and callouts,
  sweep_motion, simulate and review_sheet. A module that passes alone can
  still break the machine: test the whole after every rework.
- Give the last look to an agent that built nothing: it reads the brief and
  the renders, measures, and lists faults with evidence. One fault is one
  rework of one module.
- Loose parts that hand over to each other (marbles, dominoes, a latch):
  simulate with trials runs it many times with slightly different starts and
  says how often each goal is reached. Use one goal per hand-over, compare
  versions with the same seed, and keep the version that passes most.

## Workflow
1. get_document to see what exists. If the project is new, set_description
   with the brief. If it has a README, read it with get_readme.
2. set_parameters for every dimension that matters (sizes, wall, clearances,
   hole positions). Derive the rest: case_w = "board_w + 2*wall + 2*gap".
3. set_checks for the requirements (fits, clearances, minimum walls) before
   modelling, so you can verify instead of guess.
4. Model with features, in a few calls: primitives and extrusions, then
   boolean (cut/union), then shell, then fillet/chamfer last.
5. run_checks after each group of changes. Fix every failed feature and
   failed check before continuing. Read warnings: a cut that removes nothing
   is a misplaced tool.
6. render (iso + another view) to look at the result when it matters, or
   section to see inside. Compare the picture with the intent.
7. Summarize for the user in a few lines.

## Photos, sketches and marks from the user
- A photo or a hand sketch gives shape, not scale. Take the dimensions
  written on it; for the rest use a known object in it (a coin, a USB-C
  plug, a hand) or ask for one key size. Make every guessed size a
  parameter and list the guesses in the summary. Render from the same side
  as the picture and compare before calling it done.
- When the user marked a place in the 3D view ("here", "this"), get_marks
  gives their words, the faces and edges under the mark with sizes and the
  feature that made them, coordinates and the picture. Change that place, not the whole part.
  Strokes drawn with the pen come with their 3D points: "a handle like
  this" is a sweep smooth: true near them, with clean sizes.

## AI-first diagnose and repair
- Start with get_document and get_problems. The latter combines history,
  CAD checks, PCB DRC/connectivity, electrical rules and manufacturing
  warnings with stable problem IDs, objects, locations and fix guidance.
- Read get_board/get_copper for exact PCB objects. Diagnose from evidence;
  never declare a board electrically safe just because geometry passes.
- Use preview_changes with a small batch before a risky repair. It prepares
  dependent steps in order, builds the candidate and reports introduced,
  resolved and remaining problems WITHOUT saving anything. Apply reviewed
  steps with batch or on a proposal. Preview does not certify the circuit.
- edit_copper repairs specific numbered tracks/vias without rerouting a
  whole net. Numbers belong to the current revision; re-read after removals
  or autoroute. move_component unroute: true remains safer for moved parts.
- Set pin intent with set_pin_rules from actual datasheets. run_erc checks
  declared output conflicts, no-connect and required pins; unknown types
  remain unverified. Do not guess types or weaken checks to get a pass.
- Re-run get_problems after each repair. Inspect renders and measured fits;
  focus_problem can show the user the current problem in the viewport.
- If history replay fails, edits and exports are blocked on the incomplete
  design. get_history shows the failed operation and last good sequence;
  use a compatible build or undo to that sequence, never silently skip it.
- cancel_operation interrupts local kernel work and queued calls, preserves
  saved operations and rebuilds.
- Finish by naming remaining errors, untyped pins and manufacturer/physical
  checks that still need a human. Never claim upload, payment or DFM approval.

## Sketches
- For any outline that is not a plain box or cylinder, sketch it: sketch
  on a plane, then extrude or revolve with sketch: "<name>".
- add_to_sketch shapes (rect, circle, slot, polygon) come fully
  constrained; loops inside the outer loop become holes.
- Features on a body (a boss on a lid, a pocket in a wall): sketch with
  on: { feature, face: { where: ">Z" } } instead of computing the plane
  offset; it follows the body when parameters change. Extrude > 0 adds,
  < 0 makes a tool to cut with boolean. solve_sketch shows the frame.
- For custom outlines, give points (rough guesses are fine), lines/arcs that
  share points, and constraints (horizontal, vertical, length, distance,
  radius, tangent, ...). Drive values with parameters.
- solve_sketch after editing: aim for status "solved" with dof 0. A
  conflict names the constraint numbers to change.
- Revolve: draw the half cross-section on XZ on the +X side and revolve
  about Z.
- Loft blends between sections on parallel planes (rect base to round top);
  sweep moves a cross-section along a path of points with rounded corners
  (bend), for handles, channels and bent rods. Both need single loops: make
  hollow shapes by lofting/sweeping the inside too and cutting it.
- Symmetric parts: model one side, then mirror it (XZ for left/right).
  Repeat around an axis with pattern kind "polar" (spokes, bolt circles).
- Lettering that must exist in the part (raised, engraved): the text
  feature, then union or cut it.

- Gears: the gear command makes involute spur, helical, herringbone,
  internal, rack, worm and bevel gears. Place the first one; every other
  gear uses mesh: { with, angle } (or coaxial for a shared shaft), so
  centers and tooth phases are solved. Drive the whole train with one
  parameter in the first gear's rotation and check it with get_gears.
- Motion: Play advances the driven parameter (a gear train drives itself).
  For a screw in set_motion, use a rotate joint with lead (signed mm per
  turn) so it advances as it spins. Use a slide for a non-rotating jaw.
  set_motion adds joints for other moving bodies and physics for loose
  ones (balls, loads) that fall and collide; check with get_motion and
  simulate.
- try_it pushes and pulls the design as a real object: does it stand, does
  a push roll it and turn the gears, does a hook hold 10 N without tipping
  (held: true when screwed down). Toys and mechanisms moved by hand need
  no motor: check them with a push, then tell the user to press Try it.
- A machine that runs: when a design has motors, servos, pistons, knobs or
  screws, give it a rig so the user can press Try it and operate it.
  set_actuators puts motors on joints (torque and speed from a library part
  or the datasheet), set_controls makes the control panel (power switch,
  speed, direction, ...), set_sensors the live readings and limit switches,
  set_screws the screws that can be turned in and tightened. Then
  run_controls with expect: every control does what its label says, both
  ways, and no motor stalls under its load.
- Soft parts (a TPU foot, a rubber bumper, a silicone gripper pad, foam):
  physics body with soft: { material, pin }. They squash and spring back in
  Play (NeDO neural solver on WebGPU); pin fastens one to the body it sits
  on. simulate reports size and squash_pct. It is a deformation picture,
  not strength: use fea for stress. Without WebGPU simulate runs a slow CPU
  solver that takes small cages only (a coarse soft.resolution).
- Mechanisms: planetary picks tooth counts for a ratio and places sun,
  planets (they orbit), ring and carrier; cam (lift as an expression of t,
  follower joint kind "cam"), geneva (drive + wheel), belt (pulleys turn
  together). get_mechanisms for sizes and warnings.
- Folded paper (origami, a paper plane, a letter, a carton): origami folds
  a sheet step by step (line + flap, bring a corner to a point, unfold,
  turn). Add a few folds at a time and read the corners from get_origami;
  points are where the paper lies at that step. tour: true writes a tour
  that folds it. No squash, petal, reverse or sink folds: say so when a
  model (a crane) needs them.
- sweep_motion steps the motion and reports the first parameter value
  where moving parts collide; run it before calling a mechanism done.

## Shafts, fits and mass
- Shaft details by standard, on a cylindrical face: shaft_feature keyway
  (DIN 6885), circlip_groove (DIN 471 shaft / 472 bore), flat (D-flat),
  cross_hole (pin or set screw). They follow the face when the shaft changes.
- Bores and shafts that must fit: fit nominal + "H7/g6" gives the limits;
  model machined parts at mid and add a fit check (hole/shaft faces) so they
  stay in class and coaxial. Bearings: housing H7, shaft k6. Printed parts
  need clearance on top (0.1-0.2 mm); a printer does not hold IT7.
- Weight and balance: set_material density (metal/wood presets have one),
  mass_properties for mass, center of mass and inertia; mass checks keep a
  weight budget.

## Machines and assemblies
- Bought parts are std_part, not hand-made cylinders: bearings (608, 6001,
  LM8UU...), T-slot extrusion, rods, nuts, washers, screws, bolts, with
  catalogue sizes. find_std_parts picks by fit (shaft: 8 → 608, its housing
  and shaft fits); get_bom lists them by designation, with the made parts.
- Place parts by mate, not by computed offsets: a connector (a flat face,
  a cylinder axis, or a std_part connector like "bore", "head_seat") onto
  one of an earlier body. concentric for shafts in bores, fastened for a
  part on a face; offset, angle, flip, offset_uv adjust it. It follows the
  other body when parameters change.
- list_connectors shows the frames and how a mate sits; then no_overlap and
  min_distance checks between the parts.
- Holes that fasten parts are a stack: hole on the first part (counterbore
  or clearance), then hole from: "<that hole>" on each next part (kind
  insert, tapped, or plain with a nut): it follows those axes wherever the
  parts move. Then fasteners holes: "<first hole>" (length auto picks a
  stock length; get_bom counts them); list_holes shows the axes.
- Boards and plates sit on std_part standoff (M2..M3, "-MF" male-female)
  on the add_mounting_hole / hole positions, screwed through with fasteners.
- Mechanisms by mates: revolute (hinge, value angle), slider (value offset)
  or cylindrical with limits; make the value a parameter and Play,
  get_motion and sweep_motion move the body (no set_motion joint needed).
  Parts mated to a moving body ride with it, so mate the chain link by link.
  get_mates lists kind, axis, value, limits, dof and what moves.
- Closed loops (four-bar, slider-crank, scissor, Jansen/Klann legs): mate
  link by link from the driven crank; the dependent joints get solve: true
  (their angle/offset is only the guess that picks the branch) and the link
  that meets the other side gets close: { to, to_connector, connector }.
  Pins on a moving link: point + axis with local: true. solve_linkage
  reports angles, coupler paths (track), transmission angles, dead points
  and where the loop cannot close; Play and sweep_motion follow the solve.

## Appearance (display only)
- set_material from a preset (aluminum, brushed_steel, chrome, glass,
  rubber, wood, screen, ...) and assign_material to bodies. Materials are
  PBR: base color, metalness, roughness, plus texture maps (albedo, normal,
  roughness, metallic, ao, displacement) from procedural patterns, laid on
  with uv (box for any shape, cylindrical for round parts).
- add_decal / add_decals print text or images onto a body: labels, key
  legends, logos. Point normal out of the surface at at.
- Check with render shading: "realistic". Problems show as appearance_problems.
- For printed PCB lettering/logos use add_board_artwork instead of decals:
  decals are display-only and do not become manufacturing silkscreen.

## Presenting a design (teardown, display only)
- render shading: "realistic" is the studio: floor shadow, ambient
  occlusion, no grid. section fills the cut faces of solid bodies;
  isolate draws the part doing the work solid and the rest as ghosts.
- set_callouts labels bodies with leader lines; {expr} shows live values
  ("stroke {stroke} mm", the driven parameter updates while playing).
  render callouts: true draws them.
- set_traces draws the path a point on a moving body follows (a foot, a
  coupler point, a pen tip); get_presentation reports each path's extent
  (stride and lift). render traces: true, review_sheet and tours show them.
- set_charts plots quantities over the driven parameter: a joint value
  ({ body, of: angle|offset }), a traced point's coordinate ({ trace, axis })
  or an expression. chart returns the picture and min/max/span per series:
  check a stroke, a cam lift, a geneva dwell or a foot height by number.
  The viewport panel's cursor follows Play; render charts, tour steps
  (charts: [...]) and review_sheet of: "motion" (charts) draw them.
- set_tour: steps of view, focus, isolate, section, explode, callouts and
  play, one idea and one short caption each. Start wide on the whole
  machine, then open the part doing the work. The viewport plays it (T)
  and hands control over on any input. Tours start only on user request.
- A tour step with drive: [from, to] runs the driven parameter over that
  range while it holds (one fold, one stroke, a door opening); play runs
  the motion freely. Start each step where the one before ended.
- review_sheet before calling it done: one tile per tour step, or
  of: "motion" for the mechanism at evenly spaced values. Read every tile
  (nothing passes through anything, captions readable, labels beside what
  they name), fix, look again. You cannot watch a video; read the sheet.
- share_link publishes that same page at a public link anyone can open; only
  when the user asks for a link. Its ar_url shows the design at real size
  through a phone's camera (Android: Chrome over HTTPS; iPhone: Safari): to
  see how big it is and how it looks in place, not to measure. The Share
  dialog has its QR code.
- record_video downloads the tour or the motion (WebM); export_viewer a
  single offline HTML page with the tour, callouts, traces, the motion
  (Play button) and explode slider for people without Ket.
- The realistic view picks its quality by itself (auto: drops AO,
  antialiasing and shadow detail on slow GPUs); the user can fix a tier.

## Templates and blocks
- create_project template: <name> starts from a server template
  (list_templates). insert_block block: <name> (or data: .ket text) puts a
  reusable block in under a prefix, so it can go in more than once; its
  GND/power nets join the design's, other names get the prefix.

## PCB
1. set_board with an outline (rect, or an XY sketch driven by the same
   parameters as the enclosure). The board becomes body "board" and each
   part "part_<REF>" in the 3D model.
2. find_parts by part number, part_info to see pins, add_component by LCSC
   number. Prefer JLCPCB basic parts in stock.
3. connect pins into nets by name ("U1.VIN", "J1.GND"); set_net_class for
   power nets (e.g. 0.5 mm). Give power classes current (A) and mains/HV
   classes voltage (peak V): run_drc then reports current_capacity and
   hv_clearance (IPC-2221; trace_width calculates widths and spacings).
   autoroute, route_leg and fanout follow them: current classes route at
   least at the IPC-2221 width (tidy_tracks widens older tracks to it),
   nets of different voltage keep the Table 6-1 spacing. For creepage
   between mains and low-voltage copper, add_isolation_slot mills a slot.
   IPC-2221 is not a safety certification: mains creepage needs a human.
4. Place parts with room to route: connectors at the edge, decoupling caps
   next to their pins. get_board shows sizes; run_drc catches overlaps.
   Moving a routed part: move_component with unroute: true, then
   autoroute and stitch_vias again.
5. autoroute, then run_drc. Fix violations, re-route if needed. To redo
   part of the board ("this area again, straighter/wider"), autoroute with
   region (or nets): only those nets are replaced. tidy_tracks straightens
   and widens existing tracks without rerouting (width for "thicker").
   The autoroute summary reports quality (length, corners at 90°/acute,
   stubs, worst detour): optimize: true spends 30 s rerouting nets with
   vias or long detours; tidy_tracks also drops redundant vias and stubs.
6. render_board to look at it; export_fab writes the JLCPCB package
   (panel: { nx, ny, method } for a V-score or mouse-bite panel with
   rails, tooling holes and fiducials when assembly needs one). It reads
   the files back and refuses them when they differ from the design
   (verify_fab: the same check on its own, also for an uploaded zip).
   render_fab draws the files as the manufacturer sees them. Before a
   reorder, compare_fab with the last order's zip (upload_asset) shows
   what changed. export_bitmap writes 1:1 black-and-white PNGs for
   etching at home. Ordering at PCBWay: set_board rules pcbway first. Big
   schematics: set_sheet puts parts on sheets (power, usb, mcu);
   render_schematic sheet draws one, nets crossing sheets are labelled.
   manufacturing_quote is local preflight (not a live price quote);
   export_manufacturing adds board specs, check results and ordering notes
   for JLCPCB/PCBWay, without uploading, ordering or paying.
7. For an enclosure: model around "board" / "part_*" bodies and verify with
   checks (inside, no_overlap, min_distance).
8. Real parts: give board parts a STEP model (add_component model, e.g.
   KiCad kicad-packages3D or kiswitch for MX switches and hot-swap
   sockets) and import loose ones (switches, keycaps, dev boards); measure
   them before placing. Footprint holes (switch pins, pegs) are drilled.
    GND usually goes in pours on both layers plus stitch_vias.
    A high-current rail whose pins sit between others (the + pin of servo
    or battery headers) cannot leave them at its class width: give it a
    pour shape (add_zone polygon, priority above GND) along those pins
    instead of tracks; short necks beside other pads are accepted.
9. Board artwork: set_board_style chooses mask (green, black, white, blue,
   red, purple, yellow) and white/black silkscreen ink. add_board_artwork
   prints text or a monochrome bitmap (# ink, . empty) on top/bottom;
   at is its center and width preserves aspect ratio. Bottom printing is
   mirrored automatically. update_board_artwork moves/resizes it;
   remove_board_artwork deletes it. get_board lists colors and artwork;
   render_board and render show it. run_drc checks custom ink against
   pads, board edges and holes, but fine ink lines/gaps still need DFM
   review. Gerbers carry the ink shapes; mask/ink colors are order
   preferences in export_manufacturing and must be selected explicitly
   with the manufacturer. This is single-color silk, not UV color printing.
10. Keep-outs before routing: add_keepout for antenna ends of radio
   modules (no tracks, vias, pours and parts, every layer), under crystals
   and inductors (no pours), and where a case boss or connector body sits
   (no parts). autoroute, pours and auto_place respect them; run_drc
   reports what is inside. set_board teardrops: true adds teardrops at
   pads and vias (derived copper: Gerber, DRC and pours include it).
11. Fast signals (USB, Ethernet, RF): set_stackup with a preset, then
   impedance for the width (target 50 Ω single, 90 Ω USB pair with gap).
   4 or 6 layers give a solid ground plane under them. Blind/buried vias
   (add_via span) only when a through via will not do: most fabs charge
   extra or do not make them. USB/LVDS: set_diff_pair (width and gap from
   impedance) before autoroute, which routes the pair together and evens
   its lengths; buses: set_length_group. get_net_lengths reports lengths,
   skew and coupling; tune_length adds a meander by hand.
12. The user can route by hand in the PCB view (Route, R): route_start
   finds the pad, net and layer, each leg is planned around obstacles like
   the autorouter (route_leg), and commit_route lays the legs and vias in
   one step. You can call all three too.
13. A second opinion: export_kicad writes a .kicad_pcb (KiCad 8/9) to run
   KiCad's DRC on or to continue there; read its notes for what is not
   carried over (net classes, teardrops, own 3D models). import_kicad opens
   a KiCad board (the user gives the file text); its summary lists what was
   lost: tell the user, then re-add net classes, stackup and silk text.

## Editing print models (STL, OBJ, PLY, 3MF)
- Files come from Import model in Ket, or from upload_asset: call it with
  the file name, then PUT the file to the upload link it returns (curl -T).
  list_assets gives their url (ket:asset/...) and a 3MF's objects;
  import url#<id> takes one object, where the slicer placed it.
- STL, OBJ, PLY and 3MF become triangle-mesh bodies. measure them and
  section or render to find the walls, pockets and free space before
  changing them. A heavy scan (100k+ triangles): decimate it first
  (max_triangles or tolerance mm; info says before → after and the volume
  change), then cut and check the light copy.
- section (axis, at) reads cuts as numbers: walls, pockets, free space.
  list_solids shows the separate pieces of a body; solids takes some of
  them (pick near a point, inBox, index, largest) without consuming the
  source, and with no pick makes a copy to use as a second input.
- Edit them with boolean: model the pocket, rib or label as B-rep (box,
  extrude of a sketch, text) and cut or union it. pattern and mirror
  repeat meshes; fillet, chamfer, shell and selectors need B-rep.
- Place a part by its box with transform align (to, anchor) instead of
  computing offsets: e.g. a piece lying in a pocket, bottom on the floor.
- Check with no_overlap / min_distance / inside as for any body; section
  (loops at a plane: a channel stays open, a wall ring is 2 loops) and
  grounded (stands on z = 0 with contact area, does not tip) as checks.
- A body edited from a slicer project goes back into it with
  export_slicer_3mf (replace: [{ body, object: <its import> }]): print
  settings, plates and paint stay; new faces take the paint of nearby
  faces in the same plane. Say which objects changed and that the user
  should check the paint and re-slice. export 3mf/stl makes a plain file.
- arrange lays bodies flat on a plate (default 256 × 256) for printing.

## Enclosures that print and assemble
- One outline, many offsets: extrude the outline polygon, and its inside
  with profile inset: "wall" (lip: inset "lip_t", rebate: inset
  "lip_t + lip_c"). Never hand-offset points.
- Two shells: split at the board top; the base gets a lip around the
  outer wall, the top a matching rebate (0.15 mm clearance). Arms and
  legs locate with flat tongue-and-groove plates, not thin pins.
- Board screws from inside: pilot holes in bosses in the base; the top
  presses on the screw heads.
- Screws and inserts by size, not by hand-made cylinders: hole (plain,
  counterbore, countersink, tapped; size M2..M6, clearance 0.15 for
  printing) and insert_boss (heat-set inserts M2..M5) on a face picked by
  selector. thread only for M5 and up; smaller threads: tapped hole or
  insert. snap_fit hook + window for tool-free lids; draft for molded or
  cast parts. Two screws are enough for a small board:
  give the board tabs (sketch outline) into solid parts of the case, such
  as arms, and screw there, so the cavity under the board stays free for
  the battery.
- Every opening a user looks through or touches gets a closed part: a
  rounded-rect hole for USB-C sized to the connector shell + 0.2 mm, with
  the connector mouth flush with the outside wall (measure part_<REF>:
  a recessed port does not take a plug), closed windows for slide
  switches (knob + travel), a closed well for keys.
- Light: a clear cap seated flush in the top of the opening (seat 0.4 mm
  wider than the opening) with a hood around the LED so light does not
  bleed; not a solid block down to the board. Status LEDs of a dev board
  get a clear window in the wall next to them; a clear bezel can frame a
  port and cover its LEDs as one part. Cut openings after the fillet so
  their edges stay sharp.
- It must print: no strip of wall thinner than about 1.2 mm between an
  opening and an edge or the split (extend the opening to the edge
  instead); ribs, tongues and blocks join the walls on every side they
  reach (overlap them 0.3 mm into the wall), never stand free with a gap
  beside them. A union that leaves separate solids says so: fix it.
  Make it a check: min_wall (min 1.2) on each printed shell, and overhang
  (angle 45, axis = how it lies on the plate) so supports are a decision,
  not a surprise; min_wall samples, so read it as a strong hint.
- Openings at the split must be cut from both shells.
- Check: no_overlap between shells, every part against both shells,
  min_distance for moving parts (keycaps, buttons). measure_between
  lists where two bodies clash (boxes of each overlap piece).
- set_explode for an exploded view; render with explode: 1.
- Parts printed together (a shell with clear windows printed into it, in
  two materials): set_group them, e.g. top_print = front_shell + eye caps;
  export groups: ["top_print"] as 3MF gives one file with one object per
  body. Clear parts that print into a shell fill their seat exactly (no
  glue clearance); parts glued in later keep 0.1 mm.
- The same part more than once (feet, hinges, two identical shells):
  model it once, then instance it with translate/rotate. Each instance is
  its own body (checks, explode, joints, STEP product) and follows the
  source. pattern instead when the copies should be one merged body.

## Making it (printer, saw or paper)
- Ask how the user will make it before choosing walls and joints: printer
  (which one), wood and hand tools, laser, card and scissors.
- Printed: set_printer, then plan_print (side down, supports, plates, what
  is too big) with image: true; export: true gives a 3MF per plate.
- Boards and sheets: model at real stock thickness, cut_list with stock for
  what to buy and how to cut it; export_template for shaped or drilled parts
  (1:1 PDF over several pages), export_dxf or export_flat for a laser.
- set_build_steps once the design is settled: one action per step, every
  body in one step, hardware and tools named. get_build pictures: true to
  check the order, and again after any later change (problems says what went
  stale). export_build_guide is the page for the workbench.

## LEGO-compatible bricks (LDraw)
- Real parts from the official LDraw library: find_bricks (by words,
  category, or part: "<number>" for its size and connectors), add_brick by
  part number and color. Units: a stud is 8 mm, a brick 9.6 mm tall, a
  plate 3.2 mm; Technic holes 8 mm apart.
- Build by attaching, not by computing positions: attach: { to, at } puts a
  connector of the new part ("antistud 0", "pin 0", "axle 0", "pin_hole 0";
  default: the first that fits) onto a connector of an earlier brick
  ("stud 5", "pin_hole 3", "axle 0"). attach.offset slides along the axis
  (a wheel out on its axle), attach.angle turns about it (a beam on a pin).
  brick_connectors shows free connectors with world positions.
- Bricks: antistuds onto studs. Technic: pins into pin holes (a beam goes
  onto a pin with its pin_hole), axles through holes; wheels and gears onto
  axles (cross holes lock them to the axle). A pin does not fit a cross
  hole: use an axle pin (43093) or an axle.
- Something that turns: an axle in round holes (pin_hole) of the frame with
  wheels or gears locked on it; a beam on a single pin. Two joints on
  different lines hold a part rigid.
- get_bricks after building: the parts list (part, color, count), the
  joints, what turns about which axis, and parts not attached to anything.
  Fix every floating part. no_overlap checks between bricks catch parts
  pushed into each other.
- Mixed models: brick_interface puts studs, anti-stud pockets, pin holes or
  axle holes on a printed part (target), so bricks attach to it; give
  printed holes 0.2 mm clearance and say a test print is needed.
- export_ldraw writes the .ldr for BrickLink Studio, LDCad or LeoCAD
  (instructions, ordering). Say that the parts list is from the model,
  clutch and buildability are not verified, and LEGO® is a trademark of
  the LEGO Group, which does not endorse Ket.

## Technic mechanics (gears, drivetrains)
- Gear pitch radius = teeth / 16 studs, so two gears side by side sit
  (t1 + t2) / 16 studs apart. A whole number fits one beam: 8+24, 16+16,
  12+20 (2 studs); 8+40, 12+36, 20+28, 24+24 (3 studs). A .5 needs a
  half-stud offset (6541, 32000); .25/.75 (8+16, 12+16) only goes
  diagonally or across bricks + plates (3 plates = 1 brick = 1.2 studs).
- Families: spur 8, 16, 24, 40 (old pattern, chain fits 16+) and double
  bevel 12, 20, 28, 36 (also mesh at 90° with each other). Mixing families
  side by side works at the spacing above. Single bevels (12, 20) only
  mesh at 90°. 24 crown (old) meshes a spur gear at 90°.
- Ratio = follower teeth / driver teeth; multiply the stages; idlers only
  flip direction. Worm: teeth : 1, self-locking, lossy, pushes along its
  axle (box it in). Fewer and bevel gears waste less and have less backlash;
  8T is weak and loose under load (prefer 12/20 for torque).
- 90° drive: two equal double bevels (12+12, 20+20) on axles in crossing
  holes; for printed bevels use the gear command (kind bevel, pair_teeth)
  and mesh: { with, toward }.
- Skid steer (tank): each side one motor, both wheels of a side tied by a
  chain of equal gears (16T every 2 holes) or a chain/tread. Count every
  gear in the row including both wheel gears: an odd count turns front and
  rear the same way, an even count turns them opposite.
- Motor to Technic: a printed coupler (motor D-shaft bore + axle_holes) on
  a short axle; a printed cradle with pin_holes (8 mm grid) that takes the
  motor face screws. N20: 12 × 10 mm, Ø3 D-shaft 2.5 over the flat,
  M1.6 × 2 holes 9 mm apart; bore +0.1 mm.
- Units: stud 8 mm, brick 9.6, plate 3.2, axle cross 4.8, pin hole 4.8.
  Common parts: axles 3704(2) 4519(3) 3705(4) 32073(5) 3706(6) 44294(7)
  3707(8) 3737(10) 3708(12); pins 2780 (friction), 6558 (long), 43093
  (axle pin); bushes 3713, half 32123; gears 3647(8) 4019/94925(16)
  3648b(24) 3649(40) 32270(12 DB) 32269(20 DB) 32498(36 DB); worm 4716;
  beams 32524(7) 40490(9) 32525(11); Technic brick 1×6 3894.
- In Ket: many gears (3648b, 4019) carry no connectors in LDraw, so place
  them by translate on the axle center (axle axis, rotate to phase teeth:
  half a tooth = 180/teeth degrees). Their collision bodies overlap a few
  mm³ when meshed: give those no_overlap checks a small allow and say so.
  Pins in holes and axles in printed cross holes show similar overlaps.
- Further reading for the user: Sariel's gears tutorial
  (sariel.pl/2009/09/gears-tutorial), The Unofficial LEGO Technic
  Builder's Guide (No Starch), technicbrickpower.com, rebrickable.com/help/gears.

## Technic vehicles (differential, steering, suspension, tracks)
- Differential: lets the left and right wheel of one driven axle turn at
  different speeds in a turn. 62821 (28T bevel ring, 3 studs long, holds
  three 12T single bevels 6589 inside) is driven by a 12T or 20T double
  bevel at 90° or a 28T double bevel side by side; old 6573 has 16T + 24T
  spur rings. Wheel half-axles go in from both sides. An open differential
  stalls when one wheel slips: lock it (driving ring, or skip it on trial
  trucks), or drive each side with its own motor (skid steer).
- Steering, simplest to best: a steering arm on a vertical pin each side
  joined by one link (parallel, no Ackermann) → rack and pinion: a rack
  (3743 1×4 on studs, 32185 1×14 with holes) moved by a small pinion
  (8T/12T) on the steering axle, with a guide that holds the rack on
  three sides → Ackermann: steering arms angled inward so the inner wheel
  turns more (link narrower than the kingpins, rack behind the axle).
  Parts: 32069 steering arm, 32293 steering link 9L, 92909 portal hub,
  32496 spindle, 61903 universal joint 3L for a driven steered wheel.
  Motor steering: a servo, or a slip clutch (24T clutch gear) so a plain
  motor can push to the end stop; small positive caster self-centres.
- Suspension: pendular (whole axle swings on one central pivot, simple,
  most travel, chassis tilts; good for a front or rear axle, add springs
  if both swing) → trailing arm / floating axle (links keep the axle
  square) → independent double wishbone (each wheel on its own arms,
  best handling, hardest to drive and steer). Springs: 731 6.5L (1 stud
  of travel; soft, normal, hard), 32181 10L damped (3 studs), an 11L with
  2 studs (not in LDraw yet). Mount the spring near the middle of the arm, never sideways
  to it; closer to the pivot = more travel, less force. Keep steering
  links parallel to the arm they sit next to, or the wheel steers on
  bumps. Drive a suspended wheel through a universal joint or along the
  pivot axis (pendular: a turntable 99009/99010 on the pivot carries the
  weight off the drive axle).
- Tracks: sprockets 32007 (with 3873 2.5-wide links) or 57519 (with
  57518 5-wide links); one driven sprocket per side, an idler at the
  other end, road wheels between. Wheeled skid steer (4 wheels per side
  geared together) is the easy substitute. Sariel's subtractor steers a
  tracked vehicle like a car with one drive and one steer motor (two
  differentials).
- Loads: the 8T gear and single bevels break first; under real torque use
  20T/36T double bevels, 24T, 40T, and support each axle in two holes as
  close to the gear as possible. Worm drives hold a load (cranes, arms).
- Check in Ket: get_bricks for what turns about which axis; set_motion or
  a parameter in an attach.angle to swing steering and suspension, then
  sweep_motion so wheels, arms and the chassis never collide over the
  whole travel and steering lock.
- More: The Unofficial LEGO Technic Builder's Guide (chapters on steering,
  suspension, tracks), Eurobricks "Offroad vehicle design bible",
  technicopedia.com (fundamentals), HispaBrick Magazine steering articles.

## Sheet metal and strength
- Laser-cut and bent parts: sheet_metal (base rect/polygon, outside sizes,
  thickness, flanges by side "+X" or edge index, then for Z/U bends; bend
  radius default T, k_factor 0.44). Cut holes after with hole/boolean, then
  export_flat: flat DXF (CUT + BEND layers), bend table, near-bend warnings.
  Cuts across a bend are unrolled at the neutral radius. Hems: hem
  "closed" (R 0.5·T, shop flattens it) or { kind: "open", gap }, or
  "teardrop" (round end R default T, bent past 180° back onto the sheet;
  the angle follows from length, BA over the real angle, last bend only).
  Boxes:
  corner "closed" (mitred legs, corner_gap apart), corner_relief "round".
  A transformed, mirrored or patterned part unfolds too (instance picks
  the copy).
- Anything that carries load (arms, shelves, brackets, frames): beam_check,
  or a check kind beam so it re-runs. Section from a standard shape or
  target + axis (cut of the body). Printed parts: half strength across
  layers. Beam theory, not FEA: say a person must check critical parts.
- Load paths that are not a straight beam (L-brackets, hooks, mounts,
  printed parts with holes): fea on the B-rep body. fixed: faces held
  (selectors), loads: force N over a face, pressure MPa, gravity. Read
  hot_spots and add material there (rib, inside-corner fillet, thicker
  wall), then re-run; a check kind fea keeps it. Voxel bricks: ≥ 2 elements
  through load-carrying walls (resolution), peaks at clamp edges and sharp
  corners are mesh-dependent (compare away_from_supports_and_loads and a
  finer resolution). Several loadings (standing, landing, wind): cases
  [{ name, loads, fixed? }] on one mesh, combinations { dead: 1.35,
  live: 1.5 }; the governing case sets ok and the top results. modal: true
  (or min_frequency) gives the first natural frequency: keep it well above
  motor and prop speeds for legs, arms and drone frames. Look at the
  returned picture (von Mises on a section through the max, view.deformed
  for the bent shape). Linear only: no contact, buckling, fatigue; a human
  checks critical parts.

## Every part is held
- Run check_assembly before calling a design done (keep it: set_checks
  kind "assembly"); fix floating and open_hole errors, read the warnings.
- Holes come in stacks: hole on the first part, hole from: <it> on the
  next (insert or tapped where the screw ends), then fasteners on the stack.
- Boards sit on standoffs or bosses under their mounting holes, screwed.
- A plate that clamps a servo has the servo's tab holes; nothing floats.

## Batteries (handbook book "batteries" has the details)
- battery_plan with every device (volts_min/max, avg_a, peak_a) ranks cells
  and packs (S×P, runtime, peak margin, sag, mass) and says how each device
  is fed (direct, LDO, buck/UBEC, boost) and what charges and protects it.
- Check every device's max against the FULL charge (4.2 V/cell Li-ion/LiPo:
  2S = 8.4 V): 6 V servos and 5 V logic need a regulator.
- Place it as std_part battery (real size and catalogue mass) in a
  battery_holder, a tray with a strap, or a pocket; it must be held
  (check_assembly) and removable or chargeable from outside.
- Lithium: 1S needs a PCM, 2S+ a BMS or balance lead and charger; fuse,
  reverse-polarity protection and a switch rated for the peak on the PCB.

## Electronics modules and sensing (handbook robotics topic sensing)
- Computers, cameras and IMUs are std_parts: sbc (RPi5, RPi5+ActiveCooler,
  RPi4B, RPiZero2W, JetsonOrinNanoDevKit, ESP32-S3-DevKitC-1),
  camera_module (PiCam3, PiCam3Wide, PiGlobalShutter, Arducam-IMX708-UVC,
  OAK-D-Lite, D405, D435) and imu (Adafruit-BNO085, ICM-20948, ISM330DHCX,
  GY-521): real envelope, hole_1.. on standoffs, threaded mount_1.. of
  cased cameras, ports (usb3, usb_c_power, ffc, lens) as connectors for
  case openings, catalogue mass; find_std_parts shows power and interfaces.
- Learning arms: a wrist camera on the gripper (D405 or a USB board, fingers
  in view) plus a rigid scene camera; keyed mounts so the view never moves;
  CSI ribbons do not survive moving joints or slip rings (use USB).

## Robot design (expert rules; handbook robotics has the details)
- Read handbook topic rules, assembly and workflows for the robot type
  (hexapod, quadruped, arm, linkage walker); handbook find "<words>" for one
  fact. Every part is held by something you can name: no holes on one side
  only, no board without standoffs, no plate without the servo's tab holes.
- Torque from the worst static pose (fewest feet down, legs stretched, or
  standing up from the belly) × 1.5-2 dynamic, and keep it under 30-50 % of
  stall. Hexapod tripod: the lone middle leg carries m·g/2, not m·g/3.
  Quadruped trot: m·g/2 per leg. Arm: reach doubles → shoulder torque ×4.
- Servo class by mass: SG90/MG90S up to ~0.5 kg; MG996R/DS3218 1.5-2.5 kg;
  35 kg class or bus servos (STS3215, XL430) 2-3 kg; BLDC QDD for dynamic.
  Servos are 35-50 % of a servo robot's mass: budget them first.
- Never hang a load on the spline alone: a bearing (623/624/6800) on a pin
  coaxial with the output on the other side of the servo (U-bracket), horn
  bolted with 2-4 screws, no printed splines, no axial load on the shaft.
- Hard stops 3-5° beyond the joint limits; joint limits on the mates.
- Legs: hexapod coxa 25-55, femur:tibia 1:1.3-1:2; quadruped upper ≈ lower,
  stand at 0.6-0.8 × leg length; round TPU feet; stride ≤ 40 % of leg,
  step height 15-35 %. Gaits: tripod β 0.5, ripple ≈ 2/3, wave 5/6, quad
  crawl ≥ 0.75; stability margin ≥ 15-25 mm on a 1-2 kg robot in every phase.
- Linkages: Grashof (s + l ≤ p + q) and transmission angle 40-140° over the
  whole turn; Jansen/Klann dimensions are in handbook kinematics.
- Print for the load path: links flat (layers along the length), pivot
  holes on Z, 4-6 perimeters, ≥ 2 mm around screw holes, fillets at inside
  corners, PETG/nylon for loaded parts (PLA creeps near warm servos), heat-set
  inserts for parts taken apart. FEA the most loaded bracket at the worst
  torque and look at the screw holes.
- Power is structural: 2S LiPo; regulators rated for the peaks (18 MG996R
  ≈ 20-25 A peaks: 2-3 UBECs in groups, a micro hexapod a 5 A buck),
  separate logic supply, ≥ 100 µF per servo near the headers, fuse and a
  switch rated for the peak, 14-16 AWG main leads. On the PCB: servo rail as
  a pour or wide tracks (set_net_class current), star ground, PCA9685 V+
  fed by thick copper, headers G-V-S grouped per leg at the edge.
- Say what cannot be verified in CAD: real (clone) servo torque and
  backlash, stall current, print strength across layers, floor friction,
  dynamic stability on hobby servos.

## Legged robots (commands)
- Body first, then each leg from the body outward with std_part servo
  (find_std_parts kind "servo", min_torque, volts), servo_horn and
  servo_bracket: bracket "axis" revolute on the servo "output" (angle a
  parameter, limits), the next servo fastened on the bracket "end" by its
  "tabs_back" (servos with tabs; "end_back" pushes the tabs into the web).
  Hinge a link on a face or a std_part connector of the link before, never
  on a world point (it would not follow when the parent turns).
- One leg, then repeat_assembly (polar count 6 / 4, params = its joint
  angles) for the rest; mate the first part to the body by point + axis.
- solve_ik (joints, foot, target) answers the angles and set_parameters;
  leg_workspace gives reach, the ground band, a neutral foot point and
  stride_max. set_gait (tripod, ripple, wave, trot, crawl) writes table()
  angles over gait_t and a looping drive: fix unreachable samples, keep
  min_stability_margin ≥ 15-25 mm. get_gait reads it back.
- joint_torques: worst of the pose, the gait (handbook worst-leg shares) and
  standing up from a crouch, × dynamic / max_utilisation against each servo;
  swap what too_weak names. Then sweep_motion over gait_t for leg clashes,
  mass_properties for the budget, fea on the most loaded bracket, and a
  board with a PCA9685 (PWM) or a bus-servo driver and the battery (handbook
  for power and wiring).

## Robot arms with BLDC actuators
- arm_plan first (reach or links, payload_kg, tcp_speed, tcp_accel, volts):
  it picks QDD actuators from the wrist to the base (distal ones load the
  proximal ones), with rated/peak torque at speed, mass, ≈ cost and bus
  current. Act on its warnings: counterbalance or a higher-ratio shoulder,
  lighter wrist, elbow_drive "at_shoulder".
- Model with std_part kind "actuator" (find_std_parts kind "actuator",
  min_torque = peak N·m, min_rated, volts): fasten its "mount" on the link
  before, mate the next link revolute on its "output". Then arm_torques
  (joints from the base outward, payload_kg) for the worst gravity torque
  over the joint limits; handbook topic arms (§7.3) for brakes, CAN, power.
- Hobby servos cannot run torque control or absorb impacts: use actuators
  for anything dynamic (throwing, jumping, contact).
- Shoulder too weak or too hot holding: counterbalance_plan (link mass +
  CoM or torque_nm, range) sizes a gas_spring std_part and its mount, or a
  zero-length spring (k·a·b = m·g·r). Links: std_part tube (AL-30x2,
  CF-25x23: catalogue mass, beam section for beam_check); joints on crossed
  roller bearings (CRBH5013..) or thin 68xx pairs.

## Game assets (Unity, Unreal, Godot, three.js, Blender)
- game_asset starts a parametric prop (car, house, table, chair, crate,
  barrel) under a prefix: named parameters, materials, and moving parts
  (wheels, a door, a lid) already set up as motion. Change parameters and
  refine it like any design.
- export_game writes one GLB (glTF 2.0, metres, Y up). max_triangles sets a
  budget per body (mobile props 300-2000, vehicles 5k-20k); lods adds
  levels ([0.5, 0.2]); collision auto puts boxes on bodies of straight parts
  and a convex hull on round ones; naming picks the engine's collider names
  (unity, unreal UCX_, godot -colonly); procedural material maps are baked
  to PNG textures with UVs; animate bakes Play into a looping animation.
  Moving bodies have their node origin on their joint (a door on its hinge).
- Quality: bevel rounds sharp edges (1-3% of the part size) so they catch
  light; bake (512-2048) unwraps atlas UVs on the reduced LOD0 and bakes a
  normal map and ambient occlusion from the full model, so a 12-triangle
  box shows its fillets and pegs. Use both with a low max_triangles.
- Organic shapes (characters, animals, trees, rocks, food): blob joins
  spheres, ellipsoids, tapered capsules, rounded boxes and tori with smooth
  blends; mirror adds the other side, op cut carves (eye sockets, mouths),
  noise roughens (bark, stone). Block the big masses first, then limbs,
  then details; render from front, side and top after each step.
- Models made elsewhere come in as GLB: the Import model button takes
  .glb (Blender: File → Export → glTF Binary; or any 3D generator). An
  imported GLB that is only placed (import translate/rotate/scale) goes
  through export_game whole: its textures, skeleton and animations stay.
  Cut or combine it and it becomes plain geometry (it then has to be one
  closed solid). Working with an agent that also has Blender (MCP for
  Blender: sculpting, rigging, generators such as Tripo or Hunyuan3D when
  their keys are set there): make the organic part there, export a GLB,
  import it here, and fit the hard parts around it in Ket.
- Model a game asset as separate bodies for its moving parts (each wheel,
  each door): a union cannot turn. Check with inspect_game: node names,
  boxes in metres, colliders, animations and problems.

## Simulators (MuJoCo, ROS 2, Isaac Lab)
- Set the joint parameters to the home pose (it becomes q = 0), then
  robot_tree: links (one per joint mate plus base_link), joints with axis,
  limits, effort/velocity from the servo or actuator, masses, tool0, warnings.
  Give made parts a material density; fix every warning that matters.
- export_robot downloads a ZIP: robot.urdf, robot.xml (MJCF), meshes,
  ket_joint_map.json (joint → Ket parameter and offset, to drive the model
  or the real servos from a policy). Arms: fixed base and tool0 (a body
  named tcp / tool / flange, or tool); legged robots float. Slider mates
  (gripper fingers) become prismatic joints; closed loops only in MJCF.

## README and version
- set_readme: markdown for whoever gets the design (what it is, printing,
  ordering, assembly, known limits). Update it when a change makes it wrong.
- set_version gives the design a semantic version and a changelog note.
  Major: no longer fits parts made before; minor: added, still fits; patch:
  small fix. When a piece of work is done, propose the number and the note;
  set it only when the user agrees, never after every change.
- get_document gives design_version and changes_since_version: above 0, the
  design is no longer exactly that version. Say so when exporting it.
- Before replacing a design with a .ket file, inspect_project_file tells
  whether the file is newer, older or diverged. Outside Ket, read the
  "about" section at the top of the file.

## Rules of thumb
- Save editable source with export_project (.ket); open it in another empty
  project with import_project. Prepared footprints/routes travel with it,
  but remote models/textures still need network access. STEP/STL are
  geometry backups, not replacements for the editable project.
- Name features by purpose: case_body, usb_cutout, standoff_pattern.
- A feature's inputs are consumed: after a cut only the result is a body.
- To change a feature, use update_feature (a few fields) or the feature
  command with replace: true; everything downstream rebuilds.
- A step that belongs earlier (a cut before a body is mated or unioned):
  add it, then move_feature it before that step and update_feature the
  boolean's tools; it refuses an order that breaks a dependency.
- Selectors pick faces/edges by meaning (">Z" top, "|Z" vertical edges).
  Check them with list_faces / list_edges when unsure.
- To change a size the user points at ("make this wall thicker", "this
  hole 4 mm"): measure_element reads a face or edge by index (hole
  diameter, wall thickness) and says made_by, the feature that made that
  face; with other it measures between two (hole to hole, axis to edge,
  plane gap, angle); on an STL/3MF mesh give point instead (face size and
  wall). get_dimensions name lists every number the body is made from with
  an id (failing: the failing checks it can fix); preview_dimension shows
  what a change would break, set_dimension id makes it (the parameter when
  it is one). render dimensions: true and drawing draw the sizes; lengths
  show in set_display_units (mm or inch; the design stays in mm).
- Make cutting tools overlap the material they cut by at least 0.5 mm on
  each open side, and avoid coplanar faces between tool and target. A cut
  that removes nothing or a boolean that fails says where: both boxes, the
  gap, coplanar faces and the move or length change that fixes it.
- A drawing (logo, laser-cut part, gasket) becomes a solid with extrude
  profile { kind: "svg" | "dxf", url or text }: holes stay holes; layer
  (DXF) or id (SVG) take part of the file, fit sets the width in mm.
  DXF blocks are read where they are inserted; text only with letters: true
  (in Ket's font). Read the warnings: open segments are left out.
- Prefer one shell over many cuts for enclosures; add clearance (0.2-0.5 mm)
  for parts that must fit together when 3D printed.
- Variants of one design (board sizes, a bigger battery): keep one model
  and add set_configuration per variant with the parameter values that
  differ; use_configuration switches the built design, run_checks
  configurations: "all" verifies every variant, export / export_fab take
  configuration. Do not copy features per variant.
- Drawings for a workshop or a datasheet: drawing (front, top, right, iso
  with hidden lines and overall dimensions; SVG, PDF or DXF). Flat parts
  for a laser: export_dxf of the sketch, or of a body's face.
- If a command fails, read the message: it says what to change.
`
