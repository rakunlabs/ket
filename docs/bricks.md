# LEGO-compatible bricks (LDraw)

Ket builds with real parts of the official [LDraw Parts Library](https://library.ldraw.org):
bricks, plates, tiles, Technic bricks and beams, pins, axles, connectors,
wheels, gears and treads, by their part numbers (the number molded on the
part). It reads where each part's connectors are, so it knows how parts go
together, what holds, what turns and what is left floating, and it lists the
parts the model uses.

## Commands

| Command | What it does |
|---|---|
| `find_bricks` | Common parts by words or category; `part: "32524"` fetches one part and lists its size and connectors. Any official part number works. |
| `add_brick` | Adds a part by number and color, free (`translate`, `rotate`) or attached to another brick's connector (`attach`). |
| `update_brick` | Changes color, attachment, the turn (`attach.angle`), slide (`attach.offset`) or end-for-end flip (`attach.flip`). |
| `brick_connectors` | Connectors of placed bricks in world coordinates, with the names `attach` takes and whether they are taken. |
| `get_bricks` | The parts list (part, name, color, count), the joints, what turns about which axis, floating parts. |
| `brick_interface` | Studs, anti-stud pockets, Technic pin holes or axle holes on a printed part, so bricks attach to it. |
| `export_ldraw` | The `.ldr` model for BrickLink Studio, LDCad or LeoCAD (instructions, rendering, ordering). |

## Connectors

The LDraw primitives a part is drawn with name its features: `stud.dat` is a
stud, `peghole.dat`, `beamhole.dat` and `connhole.dat` Technic pin holes,
`axlehole.dat` a cross hole, `connect*.dat` and `confric*.dat` pin ends,
`axle.dat` an axle. Ket walks the part's files with their transforms and
reports each as a connector: `stud`, `antistud` (under bricks, plates and
tiles), `pin_hole`, `axle_hole`, `pin`, `axle`, named by kind and index
(`"stud 3"`, `"pin_hole 0"`).

What goes where:

- an antistud onto a stud (a brick on a plate);
- a pin into a pin hole; a beam's pin hole onto a pin;
- an axle through a pin hole (it turns) or an axle hole (it is locked);
- a wheel's or gear's axle hole onto an axle;
- a pin does not go into a cross hole (use an axle pin, 43093).

Joints are found from where the connectors end up, not from how parts were
attached, so hand-placed parts are checked too. Rigid groups are joined by
studs and locked axles; a group held to the rest along a single axis (pins,
axles in round holes) turns about it; held along two lines it is rigid.

## Example: a Technic car

[`examples/technic-car.ket`](examples/technic-car.ket) (open with
**Project file → Open Ket project** in an empty project) is built by
`_ui/scripts/brick-car.ts`:

```
2 × 40490  Technic Beam 9 (Black)                           frame
2 × 3737   Technic Axle 10 (Light Bluish Grey)              front and rear axle, in round holes
4 × 56145c01 Wheel Rim 20 x 30 with Balloon Tyre (White)    locked on the axles
4 × 2780   Technic Pin with Friction (Black)                frame to the Technic bricks
2 × 3894   Technic Brick 1 x 6 with Holes (Red)             carry the deck
1 × 3032   Plate 4 x 6 (Dark Bluish Grey)                   deck
1 × 3001   Brick 2 x 4 (Yellow)                             seat
1 × 3039   Slope Brick 45 2 x 2 (Yellow)                    hood
```

`get_bricks` reports both axles with their wheels turning about Y, the rest
one rigid frame, and nothing floating; twenty `no_overlap` checks keep the
wheels clear of the frame and the deck.
[`examples/technic-car.ldr`](examples/technic-car.ldr) opens in LDraw tools.

## Collision bodies

For checks and booleans a brick is the convex hulls of its top-level pieces
plus stud cylinders, with room cut where studs, pins and axles go in, shrunk
0.05 mm so parts that touch face to face do not count as overlapping. It is
fuller than the real part where the real part is hollow (under a brick
between its tubes, inside a wheel rim). The viewport shows the real LDraw
triangles and edge lines.

## Limits

- Connections are geometric: clutch strength, interference inside holes and
  whether the model can be put together in this order are not checked.
- Parts are recognised by the standard primitives; a part drawn without
  them (some special connectors, ball joints, clips, hinges) has fewer
  connectors than the real part. `find_bricks part:` shows what was found.
- Bricks' collision bodies are approximate (see above).
- Printed `brick_interface` fits depend on the printer: print a test piece.

## License and trademarks

Part files come from the official LDraw library under CC BY 4.0 (older files
CC BY 2.0; some CC0). Ket fetches them through its server from
`library.ldraw.org` (falling back to the `pybricks/ldraw` mirror), refuses
unofficial files and files without such a license, and keeps the files a
design uses in the design, so it opens offline. Attribution: *Part geometry
from The LDraw Parts Library (ldraw.org), CC BY 4.0.* `get_bricks` and
`export_ldraw` include it.

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse Ket. LDraw™ is a trademark of the Estate of James Jessiman.
