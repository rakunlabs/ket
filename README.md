<img align="right" height="72" src="assets/favicon.svg">

# Ket

[![License](https://img.shields.io/github/license/rakunlabs/ket?color=blue&style=flat-square)](https://raw.githubusercontent.com/rakunlabs/ket/main/LICENSE)
[![GitHub Workflow Status](https://img.shields.io/github/actions/workflow/status/rakunlabs/ket/ci.yml?branch=main&logo=github&style=flat-square&label=ci)](https://github.com/rakunlabs/ket/actions)

Parametric CAD and PCB design in one document, built to be driven by AI.
Point your AI agent (Claude Code, OpenCode, Codex, Cursor, ...) at the MCP
endpoint, describe a part or a board, and watch it being modelled, routed, checked and
rendered live in the browser. The board and its parts are bodies of the 3D
model, so an enclosure is designed around them with the same parameters.

One Go binary serves the API, the MCP endpoint and the embedded Svelte UI;
OpenCascade (WASM) runs in the browser.

## Quick start

With Docker (Ket and PostgreSQL):

```sh
docker compose -f deploy/compose.yaml up -d   # http://localhost:8080
```

Or a release binary from GitHub Releases, or from source:

```sh
make env                 # PostgreSQL in Docker
make build && ./bin/ket  # http://localhost:8080
```

Open Ket and create the first account: it becomes the administrator (and
owns any projects made before accounts). Then **Settings**:

- **Users**: add people, roles (admin, editor, viewer), disable, reset
  passwords.
- **Groups**: teams of users; share a project with a group to give all its
  members access.
- **Sign-in providers**: Google, Microsoft Entra, GitHub, GitLab, Keycloak or
  any OAuth2 / OpenID Connect provider. Sign-ins link to local accounts (by a
  verified email, or created on first sign-in); roles and groups can follow
  the provider's claims (`groups`, `realm_access.roles`, ...).
- **Access & server**: open sign-up, role of new accounts, public URL.

`ket.yaml` (optional, see `ket.example.yaml`) holds infrastructure only:
database DSN, port, base path.

Releases are made by GoReleaser on a `v*` tag: archives for Linux, macOS
and Windows (amd64, arm64) and a multi-arch image on ghcr.io. `make
snapshot` builds all of it locally without publishing; `make
build-container` only the image, as `ket:test`.

Connect an external agent (open the project in the browser first: the
geometry kernel runs there):

```sh
claude mcp add --transport http ket http://localhost:8080/mcp
```

Clients that pay for every tool definition can use
`http://localhost:8080/mcp?tools=core`: the everyday commands as tools, and
`find_commands` / `run_command` for the rest.

## Development

Needs Go, Docker, and the Node.js and pnpm versions pinned in
`_ui/package.json`. Run Node tools with `pnpm exec`, not `npx`.

```sh
make env          # PostgreSQL in Docker (ket/ket@localhost:5432/ket)
make build-ui     # install UI deps, regenerate the catalog, build into internal/server/dist
make run          # backend on http://localhost:8080, serving that build
```

There is no separate frontend process in this mode. `make run` sets
`KET_SERVER_UI_DIR=internal/server/dist`, so the Go server reads the UI
from disk. After another `make build-ui`, the server serves the new build
without a restart; open tabs reload themselves when they reconnect, or press
F5 (an agent can call the `reload_ui` MCP tool). `make build` embeds the
same files into `bin/ket` (`//go:embed`), which is how releases ship.

The two ways of working on the UI:

| Setup | UI comes from | Use it for |
|---|---|---|
| `make run` | `internal/server/dist` (run `make build-ui` after changes) | using Ket, or MCP work with an agent |
| `make run` + `make run-ui` | Vite dev server on http://localhost:5173, with hot reload; it proxies `/api` (websockets included) and `/mcp` to :8080 | changing the UI |

Commands live in the TypeScript registry under `_ui/src/engine`. After
adding or changing one, run `make gen` so `internal/catalog/catalog.json`,
and with it the MCP tools, match it.

Checks before a commit:

```sh
make lint                   # golangci-lint, goreleaser check, svelte-check
make test                   # go test ./... and the engine tests (vitest)
KET_TEST_DSN=postgres://ket:ket@localhost:5432/ket?sslmode=disable go test ./internal/...   # store tests
make e2e                    # browser tests against bin/ket on a ket_e2e database, which it empties first
```

`make help` lists every target. [AGENTS.md](AGENTS.md) has the rules for
changing the engine, also when an AI agent does it.

## How it works

**AI-first repair:** `get_problems` gives shared CAD/PCB/ERC diagnostics with
stable IDs, affected objects and fix guidance. `preview_changes` dry-runs atomic
batches before saving; `get_copper` / `edit_copper` make focused PCB repairs.
The workspace's **Problems** tab uses the same report and can draft an AI repair
proposal. See [AI verification and recovery](docs/ai-workflow.md).

**Project files and production handoff:** save/reopen editable `.ket` projects
from **Project file** in the workspace. **Manufacture** produces a checked
prototype package and official JLCPCB/PCBWay quote links; it never uploads,
orders or pays automatically. See [project files and manufacturing](docs/project-files.md)
for the versioned format, the README and semantic version a design carries, external-asset limitations and readiness checks.

```
                                      ┌─ browser tab (Svelte UI)
MCP client ─── Go server ──WebSocket──┤   command registry + op log
               (ada, hub)             └─ kernel worker (OpenCascade WASM)
                    │
                 PostgreSQL: projects, op log
```

- **The document** is JSON: parameters (numbers or expressions such as
  `board_w + 2*wall`), an ordered list of named features (box, cylinder,
  extrude, boolean, fillet, chamfer, shell, transform, pattern) and checks.
  Geometry is never stored; it is rebuilt from the features, and only the
  features that changed are recomputed.
- **One command registry** (`_ui/src/engine`) defines every operation with
  a zod schema. `pnpm gen` writes `internal/catalog/catalog.json`, which the
  server turns into MCP tools. The UI and agents therefore have exactly
  the same capabilities.
- **Op log**: every change is one op (`{cmd, args}`, or an atomic `batch`)
  in PostgreSQL. Undo/redo move the head; replaying 1..head rebuilds the
  document. Other tabs get each op live.
- **The hub** relays a tool call from MCP to the browser that
  has the project open; the browser runs it and answers with a compact
  result (what changed, bounding boxes, volumes, errors, warnings).
- **Tabs**: several projects open side by side, one tab each (Alt+1..9).
  Every Ket window keeps a link to the server, so an MCP client opens and
  closes tabs itself (`open_project`, `close_project`), and a command on a
  closed project opens it in a background tab. Tabs not used lately sleep
  to save memory and wake on click.
- **AI-first feedback**: `run_checks` verifies requirements (`inside`,
  `min_distance`, `no_overlap`, `volume`, expressions); `measure`,
  `list_faces` and `list_edges` answer numerically; `render` returns PNG
  views (iso, top, front, ..., highlights, section cuts). Errors say what to
  change ("fillet r is too large for the selected edges ...").
- **Sketches**: constrained 2D sketches solved by FreeCAD's planegcs
  (WASM): points, lines, arcs, circles and constraints (horizontal, length,
  tangent, ...). `solve_sketch` reports degrees of freedom and conflicting
  constraints by number. Extrude or revolve them; inner loops are holes.
- **PCB**: real parts from the LCSC / JLCPCB library (fetched by the server,
  cached in PostgreSQL, footprint and pin names parsed in the browser),
  nets by pin name (`U1.VIN`), net classes, generic footprints by name
  (`0603`, `soic8`, `pinrow4`; tscircuit footprinter, ISC), auto placement,
  Ket's own octilinear autorouter in the browser (grid A*, negotiated
  congestion, 45° clean-up; no Java, nothing on the server),
  DRC with JLCPCB or PCBWay limits, ratsnest, Gerber X2 + Excellon + BOM + CPL zip. The parsing
  conventions follow Flamingo (MIT).
- **Copper pours** (Clipper2): clearance to other nets, thermal spokes to
  same-net pads, floating islands dropped; the ratsnest and DRC count pour
  connectivity, Gerber writes them with clear polarity for holes.
- **Fabrication files, read back**: every export is parsed again and compared
  with the design (copper, mask, stencil, silkscreen, outline, holes, shorts
  and opens: `verify_fab`), drawn as the manufacturer sees it (`render_fab`)
  and compared with an earlier Gerber zip, also from other tools
  (`compare_fab`). `export_bitmap` writes 1:1 PNGs for boards made at home.
  The Gerber and Excellon readers are adapted from
  [VisualGerber](https://github.com/WeSpeakEnglish/VisualGerber) (MIT, see
  [third-party licenses](THIRD_PARTY_LICENSES.md)).
- **PCB appearance**: choose solder-mask and silkscreen colors in
  **PCB → Appearance**, then add text or import a PNG/JPEG/WebP logo as
  single-color silkscreen. Artwork appears in 2D/3D and exports to Gerber;
  DRC checks its clearance to pads, edges and holes. Colors are ordering
  preferences, not encoded in Gerber. See [board artwork](docs/board-artwork.md).
- **Real part models**: EasyEDA 3D models (OBJ) fetched and cached by the
  server, placed on the board in the viewport and in renders; their height
  feeds the `part_*` blocks used for enclosure checks.
- **Schematic**: drawn from the netlist with the parts' symbols and net
  labels, so it always matches the board (`render_schematic`). Editable:
  click a pin, click empty space to bend, click another pin to draw a wire
  (`wire_pins`, merges nets); wires are stored, routed orthogonally around
  symbols and follow moved parts; select a wire and press Delete
  (`remove_wires`, splits automatic nets); shift-click a pin to disconnect;
  drag symbols (`place_symbol`); `rename_net`.
- **Measuring**: click a body for its size, volume and center; the ruler (M)
  measures between two picked surface points; `measure_between` for agents
  (features or points).
- **Dimensions on the model** (D cycles off / selected / all): dimension
  lines with values on the selected body (or every body): overall size and
  the feature and sketch sizes that sit on it (box width, hole radius,
  sketch length), also on moved, mated, instanced and mirrored parts. Click
  a value, or one in the panel's Dimensions list, to change it (the
  parameter it names, or only that field); the editor previews what the
  change would break and completes parameter names. Drag a value along its
  line to change it (0.5 mm steps, Alt 0.1). Sizes a failing check is about
  are red. Clicking a face or edge shows its size on the model (hole Ø,
  wall or gap, edge length, arc radius), the feature that made it and the
  dimensions that set it; Shift+click a second one to measure between them
  (hole to hole, axis to face, plane gap, angle). STL/3MF meshes: the flat
  face at the click and the wall behind it. mm/inch toggle (display only).
  Drawings carry the feature sizes too. Agents: `get_dimensions`,
  `measure_element` (`other`, `point`), `preview_dimension`,
  `set_dimension`, `set_display_units`, `render dimensions`.
- **BOM check** (`check_bom`, BOM button in the PCB view): LCSC stock and
  price for N boards, order rounding, basic/extended parts and their fees,
  stock problems; prices refresh daily.
- **Loft and sweep**: blend between sections; sweep a profile along a path
  with rounded bends.
- **Proposals**: the agent (`start_proposal`)
  works on a branch that opens in its own tab, so the design stays open in
  the project's tab. The proposal tab shows the changes against the current
  design and accepts or rejects it; a proposal made on an older design is
  replayed on top of the current one (checked to still apply first).
- **Working together**: several people and agents on one project. The Team
  panel shows who is here (people with what they have selected, agents with
  their name, status and work), notes (to everyone or one, about objects,
  with replies) and claims. Agents: `get_presence`, `set_status`,
  `add_note`/`get_notes`/`resolve_note`, `claim`/`release` (another agent's
  change to a claimed object is refused), `get_activity` (who changed it
  and when), `expect_revision` on any change,
  and a line in each tool answer with what others changed and wrote since
  the last call. Undo takes back only your own (or your agents') last
  change unless you confirm; a conflicting edit is re-applied on top when
  it does not depend on the old design; `cancel_operation` stops only the
  caller's commands; an agent's commands run in its own person's tab.
- **Several agents build one machine**: `set_plan` splits it into modules
  (space, brief, a rough sketch) and interfaces (shaft in bore, screw, touching
  faces at exact coordinates). The modules are drawn as a sketch until they are
  built. Each agent takes one with `start_module` and builds it on its own
  branch in its own tab, so they work at the same time; `check_plan` checks
  spaces, interfaces and overlaps, and `finish_module` puts a module on the
  design only when it fits. The Team panel lists modules, builders and progress.
  Subagents that share one MCP connection pass `agent: "<name>"` on every call.
- **Draw by hand** (P): a rectangle, circle or polygon on a flat face or the
  ground becomes a body, a boss or a pocket, as ordinary sketch and extrude
  steps.
  The **pen** draws freely, on a face, the ground or an upright plane: the
  stroke is cleaned to a few lines and arcs, an open one becomes a tube (a
  handle, a hook, a cable), a closed one a body, or your lines go to the
  agent with their 3D points and your words (`get_marks`).
- **Public link**: Share → Public link publishes the design as a page anyone
  can turn and play without an account (`share_link`).
- **AR**: scan the QR code in Share → Public link with a phone to see the
  design at its real size through the camera, with its motion. Android needs
  Chrome, Google Play Services for AR and Ket on an https address; an iPhone
  opens it in AR Quick Look.
- **Who changed what**: the History tab shows the last change (who, when),
  the people and agents who changed the design with their number of
  changes (click one to see only theirs), and each change with its author
  and time. The project list shows the last change and who is working on
  each project now.
- **Accounts** (ada Auth Kit, always on): login page, first-run sign-up of
  the administrator, users and roles (admin, editor, viewer), MCP over OAuth
  2.1 or personal tokens, op log authors per user. Login sessions live in
  PostgreSQL (signed and encrypted with keys generated on first start), so
  restarts keep everyone signed in. Projects belong to their creator and are shared
  with people or groups as viewer or editor (Share button); agents see
  only what the user may see.
- **Mechanisms and motion**: involute gears (spur, helical, herringbone,
  internal, rack, worm, bevel) meshed by solved centers and phases;
  planetary, cam, Geneva and belt drives; joints and simple physics
  (`set_motion`, `simulate`), and `sweep_motion` for the first collision.
  `simulate` with `trials` repeats a run with slightly different starts and
  counts how often each goal is reached.
  A rotating joint with `lead: 5` advances 5 mm along its axis per turn in Play.
- **Origami**: `origami` folds a sheet of paper step by step (a line, a
  corner onto a point, unfold, turn), with layer thickness, two-sided paper
  and refusal of folds that would tear it. One parameter folds and unfolds
  it in Play, `tour: true` writes a tour that folds it, and `get_origami`
  gives the crease pattern at 1:1. Straight folds only: no squash, petal,
  reverse or sink folds. Example: [`paper-plane.ket`](docs/examples/paper-plane.ket).
- **Soft bodies**: a physics body with `soft: { material, pin }` (TPU,
  rubber, silicone, foam) squashes and springs back in Play, simulated by
  the NeDO neural solver ([nedo-web-sim](https://github.com/scottstts/NeDO-Web-Sim),
  Apache-2.0) on WebGPU; `pin` fastens it to the body it sits on, and
  `simulate` reports size and squash. A deformation picture, not strength
  (`fea` is for that). Without WebGPU, `simulate` uses a slow CPU solver for
  small cages only.
- **Appearance**: PBR materials from presets with procedural textures, and
  decals (text and images) on bodies; display only.
- **Mesh editing**: STL, OBJ, PLY and 3MF imported as mesh bodies, made
  lighter with `decimate` (triangle budget or tolerance), edited with
  B-rep booleans, written back into the slicer project (`export_slicer_3mf`,
  zip64 for large files) with print settings and paint kept.
- **Drawings to solids**: SVG and DXF files as extrude / revolve / loft /
  sweep profiles (`profile: { kind: "svg" | "dxf" }`): paths, arcs,
  polylines with bulges and splines chained into closed outlines, holes by
  even-odd nesting, DXF blocks, text as outlines (`letters`), units from
  the file.
- **Mechanical CAD**: sketches on faces, holes (counterbore, countersink,
  tapped), heat-set insert bosses, threads, draft, snap fits, assembly
  instances (one STEP product per body), parameter configurations, and
  printability checks (`overhang`, `min_wall`), and geometry checks
  (`section`: loops and area of a cut; `grounded`: stands on the plate).
- **Machines and assemblies**: standard parts with catalogue sizes
  (`std_part`: ball and linear bearings, T-slot extrusion, rods, nuts,
  washers, screws, bolts, hex standoffs; `find_std_parts` picks by fit), mates that place
  a body by connectors (flat faces, cylinder axes, named part connectors;
  `list_connectors` to verify), hole stacks (`hole` with `from` continues
  another part's hole axes as clearance, tapped or heat-set insert holes;
  `fasteners` puts screws, nuts and washers of a stock length on them;
  `list_holes` to verify) and a mechanical parts list (`get_bom`).
- **Legged robots**: servos as standard parts (SG90 … CLS6336HV, STS3215,
  LX-16A, Dynamixel XL430/XL330 with datasheet torque, speed and current),
  horns and U-brackets; `repeat_assembly` copies a leg around the body,
  `solve_ik` / `leg_workspace` for the reach, `set_gait` (tripod, ripple,
  wave, trot, crawl) drives the joint mates with `table()` curves so Play
  walks, with support polygon and stability margin, and `joint_torques` sizes
  the servos (gait, stand-up from a crouch, utilisation of stall).
- **Robots in simulators**: `robot_tree` and `export_robot` turn the mates
  into URDF (ROS 2, Gazebo, Isaac Lab) and MJCF (MuJoCo) with link meshes,
  inertias, joint limits and servo/actuator efforts, a tool0 frame, IMU and
  foot sensors, and a joint map back to the Ket parameters.
- **Batteries**: cells (18650/21700 Li-ion from Samsung, Molicel, LG, Murata,
  Panasonic; LiFePO4 26650; AA/AAA alkaline and NiMH; CR2032; 9 V), LiPo
  pouch cells and 2S-4S RC packs and holders as standard parts with real
  size, catalogue mass (`mass_properties` counts it) and electrical data;
  `battery_plan` ranks S×P options for a list of devices (runtime, peak
  margin, sag, regulators, charger, BMS, connector, wire), and the handbook
  book `batteries` covers chemistries, sizing, safety, charging and mounting.
- **Game assets**: `game_asset` starts a parametric prop (car, house,
  table, chair, crate, barrel) with materials and its moving parts set up as
  motion; `export_game` (or Export → GLB) writes one glTF 2.0 binary for
  Unity, Unreal, Godot, three.js or Blender: metres and Y up, a triangle
  budget per body with LODs, colliders (compound boxes for straight parts,
  a convex hull for round ones, named for the engine), PBR materials with
  procedural maps baked to PNG textures, pivots on joints and Play baked
  into an animation; `bevel` softens edges and `bake` puts the full model's
  detail into normal and ambient occlusion maps on a low-poly mesh.
  `inspect_game` reads the file back and lists problems.
- **Organic shapes and models from elsewhere**: `blob` builds characters,
  animals, trees and rocks from smoothly blended primitives (mirror, carve,
  surface noise). Import model takes GLB (Blender, game engines, 3D
  generators); a placed GLB keeps its textures, skeleton and animations
  through `export_game`. An agent that also drives Blender (MCP for
  Blender, with its own generators such as Tripo or Hunyuan3D) can make an
  organic part there and fit hard parts around it here; no generator API is
  needed in Ket itself.
- **Marks**: **Change** (A) in the 3D view: click a place or circle an area
  and write what should change; your agent reads the words, the picture and
  the faces, sizes and features under the mark (`get_marks`). Model files and drawings can be dropped on the view.
- **Versions**: History → restore shows what going back changes and brings an
  earlier design back as a new change, so nothing is lost
  (`compare_versions`, `restore_version`).
- **Build**: the Build panel lays the printed parts on your printer's bed
  (side down, supports, plates, one 3MF per plate: `set_printer`,
  `plan_print`), lists what to buy and make, and shows the assembly steps in
  the 3D view (`set_build_steps`, `get_build`, `export_build_guide`). Without
  a printer: `cut_list` plans boards and cuts, `export_template` writes 1:1
  paper templates over several pages.
- **Try it**: pull and push the design with the mouse as a real object: it
  stands or tips, wheels roll, gears and linkages turn with the part you
  move (`try_it` for agents: forces in newtons). Rigid parts, an estimate.
  **Turn** turns gears, knobs and hinges about their axis with a torque you
  set. Screws (`set_screws`) go in by their pitch, seat, clamp, come loose
  again and yield when overtightened. Screws that only have a Play animation
  (a rotate joint with `lead`) turn by hand too, one by one, as far as the
  animation takes them.
- **Control panel**: a design can have motors, servos and pistons
  (`set_actuators`, with torque and speed from a datasheet), sensors
  (`set_sensors`) and its own panel of switches, sliders, buttons and
  joysticks (`set_controls`). Press Try it and run the machine: a motor too
  weak for its load slows down and stalls, and an emergency stop cuts the
  power. Agents test it with `run_controls`; it also works in the exported
  page and the public link.
- **Drawings**: hidden-line views with dimensions as SVG, PDF or DXF.
- **Electrical rules**: pin intent from datasheets (`set_pin_rules`) and
  `run_erc` for driver conflicts, no-connects and required pins.
- **Advanced PCB**: keep-outs, teardrops, 2/4/6 layers with stackup presets,
  blind and buried vias, impedance from the stackup (IPC-2141), differential
  pairs routed together with skew tuning, length groups and `tune_length`
  meanders, interactive routing in the board view (R), multi-sheet
  schematics and V-score or mouse-bite panels.
- **KiCad bridge**: `export_kicad` writes a `.kicad_pcb` (KiCad 8/9; CI runs
  KiCad's DRC on it) and `import_kicad` opens one, listing everything that
  was not carried over.
- **Templates and blocks**: start projects from server templates; insert a
  saved block (a power input, a boss pattern) under a prefix, as often as
  needed.

## Layout

```
cmd/ket/            main: into.Init(run)
internal/config/    chu config: infrastructure only (KET_ env prefix)
internal/settings/  admin settings (sign-up, public URL), encrypted secrets
internal/sso/       OAuth2 / OIDC sign-in providers, claim → role/group sync
internal/store/     PostgreSQL (pgx) + muz migrations
internal/hub/       browser sessions, op commits, command relay
internal/catalog/   generated command catalog (catalog.json)
internal/mcpserver/ tools from the catalog; MCP streamable HTTP
internal/auth/      ada Auth Kit (copied reference: users, roles, OAuth wiring)
internal/parts/     LCSC/EasyEDA parts proxy + cache
internal/server/    ada routes, websocket, embedded UI
_ui/src/engine/     document, expressions, commands, kernel (replicad),
                    sketches (planegcs)
_ui/src/engine/pcb/ footprints, board, DRC, ratsnest, autoroute, Gerber
_ui/src/lib/        session (op log + sync), kernel worker client, 3D scene
_ui/src/components/ sidebar, viewport, panels
```

## Roadmap

1. ~~Skeleton, op log, MCP, CAD primitives and operations~~
2. ~~Constrained 2D sketches (planegcs), revolve~~
3. ~~PCB: LCSC parts, nets by pin name, autoroute, DRC, Gerber/BOM/CPL~~
4. ~~Board ↔ enclosure: outline from a sketch, part blocks as bodies, fit checks~~
5. ~~Copper pours, real 3D part models, schematic view~~
6. ~~Proposal branches with review/accept, ada Auth Kit (users, roles, MCP OAuth)~~
7. ~~Loft/sweep, schematic editing (wires), per-project sharing, vendor 3D models in STEP (`export` detail: "models")~~
8. ~~Stored schematic wires, 3D selection and measuring, BOM price and stock check~~
9. ~~Gears and mechanisms, motion, materials and decals, mesh editing, ERC~~
10. ~~[Roadmap phases 0–4](docs/roadmap.md): E2E tests and releases, configurations,
    mechanical features, drawings, instances, keep-outs, teardrops, stackups,
    differential pairs, KiCad import/export, interactive routing, sheets,
    panels, MCP core mode, templates and blocks~~

What is planned next, and how each item is verified, lives in
[docs/roadmap.md](docs/roadmap.md).
