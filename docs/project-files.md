# Portable Ket projects (`.ket`)

A `.ket` file is editable source, unlike STL (triangles) or STEP (CAD geometry).
It is UTF-8 JSON with this versioned envelope:

```json
{
  "format": "ket-project",
  "version": 1,
  "about": {
    "name": "sensor-box",
    "design_version": "1.2.0",
    "changes_since_version": 0,
    "description": "Wall-mounted sensor box",
    "readme": "# Sensor box\n\nPrint in PETG, 0.2 mm layers.",
    "changelog": [
      {"version": "1.2.0", "notes": "USB-C opening 1 mm wider", "at": "2026-12-27T10:00:00.000Z"}
    ],
    "saved_at": "2026-12-27T10:05:00.000Z"
  },
  "units": "mm",
  "ops": [
    {"cmd": "box", "args": {"name": "case_body", "size": [20, 10, 3]}}
  ]
}
```

`version` is the version of the file format. The design's own version is
`about.design_version`.

## README and design version

`about` says what the design is without opening it in Ket. Every field in it is
optional, and older files do not have it. `export_project` writes it from the
operations, which are what counts: edits made to `about` by hand are not used,
and Ket says so when it reads the file.

- `set_description` sets the short brief, `set_readme` the markdown README.
- `set_version` sets a [semantic version](https://semver.org) with a changelog
  note. It must be higher than the current one.
- `changes_since_version` counts the changes made after the version was set.
  Above 0, the design is no longer exactly that version.
- `inspect_project_file` reads a file without importing it and says whether it
  is the same as, newer than, older than or diverged from the open design.

| Raise | When |
|---|---|
| Major | It no longer fits parts made before (mounting holes, connectors, outer size) |
| Minor | Something is added and it still fits |
| Patch | A small fix |

In the workspace, the badge next to the project name shows the version and opens
the README, the changelog and their editors.

Ket builds from before the `about` section refuse files that have it.

## Save and reopen

1. In a project, choose **Project file → Save Ket project**.
2. Create an empty project in the other Ket instance.
3. Choose **Project file → Open Ket file**, then select the file. When the open
   design is not empty, Ket compares the versions and asks before replacing it.

Agents use `export_project` and `import_project`. Import is one atomic, undoable
operation. It refuses a nonempty project unless `replace: true` is explicitly
provided. Malformed files, unknown versions and query operations are rejected.
The maximum file size is 25 MiB and maximum operation count is 20,000, including
batch steps (at most eight nested batch levels).

The export includes only applied operations up to the current undo head. It
excludes collaborators, user identities, server/project IDs and credentials.
Prepared part footprints, schematic information and routing results are kept,
so opening a file does not search the parts library or autoroute the design
again. A re-export flattens previous project imports rather than nesting files.

**External assets are not embedded:** imported STEP/STL models, vendor models,
textures and decals can refer to external URLs/IDs. The destination Ket server
needs network access and its usual permitted asset hosts on first build. Keep
an assembly STEP and printable STLs alongside the editable source as a durable
geometry backup. Version 1 requires a Ket build with the recorded commands;
future versions must migrate explicitly rather than silently ignoring changes.

## Manufacturer handoff

**Manufacture** in the workspace prepares a prototype package for JLCPCB or
PCBWay. Choose the quantity, download the checked ZIP, then open the quote link.
It includes Gerber/drill files, JLCPCB-style BOM/CPL, `manufacturing.json`, and
`ORDERING.md`. The command `manufacturing_quote` is a **local preflight report**,
not a live price quote. `export_manufacturing` downloads that package. Both
report explicitly that no order has been submitted.

The checked exporter blocks failed geometry, failed checks, DRC violations,
unrouted connections and board errors. It does not certify physical fit, RF
antenna keepouts, switch travel, solderability or manufacturer DFM. Parts without
real 3D models are listed as proxies. Review these before payment, inspect all
Gerbers and confirm assembly side/rotation; PCBWay may need BOM/CPL column mapping.

PCB mask and ink choices are recorded in the handoff, and custom text/logos
are included in the Gerber legend layers. Colors must still be selected on the
manufacturer order form. See [board artwork](board-artwork.md) for supported
formats, print-clearance checks and single-color printing limitations.

Direct API integrations are possible but not configured by this feature:

- [JLCPCB API access application](https://jlcpcb.com/help/article/jlcpcb-online-api-available-now)
- [JLCPCB API documentation](https://api.jlcpcb.com/docs/api-list)
- [PCBWay API cooperation](https://www.pcbway.com/api_cooperation.html)

Those require approved accounts and server-side credentials. A future adapter
should separate upload/quote from order/payment, and require explicit user
confirmation before sending private Gerbers or creating any order. No API keys
belong in `.ket` files or Git repositories.
