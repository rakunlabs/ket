// What a design says about itself: brief, README (markdown), semantic
// version and changelog. The operations are the source; export_project
// writes a readable copy of it at the top of the .ket file.
import { z } from 'zod'

import { cloneDoc, type Doc, type Release } from './doc'
import { define, type Op } from './registry'
import { compareSemver, isSemver } from './semver'

export interface About {
  design_version?: string
  /** Changes made after design_version was set; 0 = exactly that version. */
  changes_since_version?: number
  description?: string
  readme?: string
  /** Newest first. */
  changelog?: Release[]
}

export function currentRelease(doc: Doc): Release | undefined {
  return doc.meta.releases?.at(-1)
}

export function aboutOf(doc: Doc): About {
  const release = currentRelease(doc)
  return {
    ...(release ? { design_version: release.version, changes_since_version: doc.meta.changes ?? 0 } : {}),
    ...(doc.meta.description ? { description: doc.meta.description } : {}),
    ...(doc.meta.readme ? { readme: doc.meta.readme } : {}),
    ...(release ? { changelog: [...doc.meta.releases!].reverse() } : {}),
  }
}

/** "1.2.0", "1.2.0 + 7 changes" or "no version". */
export function versionLabel(about: About): string {
  if (!about.design_version) return 'no version'
  const n = about.changes_since_version ?? 0
  return n ? `${about.design_version} + ${n} change${n === 1 ? '' : 's'}` : about.design_version
}

export type Relation = 'same' | 'newer' | 'older' | 'diverged' | 'unknown'

function sameDesign(a: Doc, b: Doc): boolean {
  const design = (d: Doc) => JSON.stringify({ ...d, meta: undefined })
  return design(a) === design(b)
}

/** How a file's design stands to the open one, judged by their versions. */
export function relate(file: Doc, open: Doc): { relation: Relation; message: string } {
  const f = aboutOf(file)
  const o = aboutOf(open)
  const both = `the file is ${versionLabel(f)}, the open design is ${versionLabel(o)}`
  if (sameDesign(file, open)) return { relation: 'same', message: `Same design: ${both}.` }
  if (!f.design_version || !o.design_version) return { relation: 'unknown', message: `The designs differ and versions cannot tell which is newer: ${both}.` }
  const order = compareSemver(f.design_version, o.design_version)
  const fileChanges = f.changes_since_version ?? 0
  const openChanges = o.changes_since_version ?? 0
  const has = (list: Release[] | undefined, r: Release) => !!list?.some((x) => x.version === r.version && x.at === r.at)
  if (order === 0) {
    if (!has(f.changelog, currentRelease(open)!) || (fileChanges && openChanges) || (!fileChanges && !openChanges))
      return { relation: 'diverged', message: `Same version number, but the designs went different ways: ${both}. Compare them before replacing either.` }
    return fileChanges ? { relation: 'newer', message: `The file is newer: ${both}.` } : { relation: 'older', message: `The file is older: ${both}.` }
  }
  if (order > 0) {
    if (openChanges || !has(f.changelog, currentRelease(open)!))
      return { relation: 'diverged', message: `The file has the higher version, but the open design has work that is not in it: ${both}.` }
    return { relation: 'newer', message: `The file is newer: ${both}.` }
  }
  if (fileChanges || !has(o.changelog, currentRelease(file)!))
    return { relation: 'diverged', message: `The file has the lower version, but it has work that is not in the open design: ${both}.` }
  return { relation: 'older', message: `The file is older: ${both}.` }
}

/** Fields of a file's readable header that do not match what its operations make. */
export function aboutMismatch(header: Record<string, unknown> | undefined, doc: Doc): string[] {
  if (!header) return []
  const real = aboutOf(doc) as Record<string, unknown>
  const keys = ['design_version', 'changes_since_version', 'description', 'readme', 'changelog']
  return keys.filter((k) => JSON.stringify(header[k]) !== JSON.stringify(real[k]))
}

define({
  name: 'set_readme',
  group: 'project',
  kind: 'mutate',
  description:
    'Write the design\'s README in markdown: what it is, how to print, order and assemble it, decisions and known limits. People read it in Ket, and export_project puts it at the top of the .ket file, so whoever gets the file (or an agent) understands the design without opening it. Replaces the whole text: read get_readme first and send it back with your edits. An empty string removes it. Keep the one-paragraph brief in set_description.',
  args: z.object({ readme: z.string().max(100_000).describe('The whole README, markdown') }),
  examples: [{ readme: '# Sensor box\n\nWall-mounted box for an ESP32 board.\n\n## Printing\n\nPETG, 0.2 mm layers, no supports.' }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    next.meta = { ...next.meta, readme: a.readme }
    if (!a.readme.trim()) delete next.meta.readme
    return { doc: next, summary: a.readme.trim() ? 'updated README' : 'removed README' }
  },
})

/** Every set_version since the last import (another design's versions do not count), also inside batches. */
function usedVersions(ops: Op[]): string[] {
  return ops.slice(ops.map((op) => op.cmd).lastIndexOf('import_project') + 1).flatMap((op) => {
    if (op.cmd === 'batch') return usedVersions((op.args as { steps: Op[] }).steps)
    return op.cmd === 'set_version' ? [(op.args as { version: string }).version] : []
  })
}

define({
  name: 'set_version',
  group: 'project',
  kind: 'mutate',
  description:
    'Give the design as it is now a semantic version with a changelog note. Major: it no longer fits parts made before (mounting holes, connectors, outer size); minor: something added that still fits; patch: a small fix. Start at 0.1.0 while designing, 1.0.0 for the first one to build. Must be higher than the current version. Propose the number and the note to the user and call this only when they agree; do not raise it after every change (get_document counts the changes since the version). To go back to an earlier design use restore_version instead.',
  args: z.object({
    version: z.string().refine(isSemver, { message: 'must be a semantic version, MAJOR.MINOR.PATCH without a leading v, e.g. "1.2.0" or "2.0.0-beta.1"' }).describe('The new version, e.g. "1.2.0"'),
    notes: z.string().trim().min(1).max(10_000).describe('What changed since the previous version, for people who built it (markdown)'),
    at: z.string().optional(),
  }),
  internal: ['at'],
  examples: [{ version: '1.2.0', notes: 'USB-C opening 1 mm wider' }],
  async prepare(ctx, a) {
    // After restore_version an older number is current again; the ones used since stay taken.
    const used = usedVersions(ctx.projectOps ?? []).find((v) => compareSemver(v, a.version) === 0)
    if (used) throw new Error(`version ${used} was already given to another state of this design (see get_history); use a higher number`)
    return { ...a, at: a.at ?? new Date().toISOString() }
  },
  apply(doc, a) {
    const current = currentRelease(doc)
    if (current && compareSemver(a.version, current.version) <= 0) throw new Error(`version ${a.version} is not higher than the current version ${current.version}; use a higher number`)
    const next = cloneDoc(doc)
    next.meta = { ...next.meta, releases: [...(next.meta.releases ?? []), { version: a.version, notes: a.notes, ...(a.at ? { at: a.at } : {}) }] }
    delete next.meta.changes
    return { doc: next, summary: `version ${a.version}` }
  },
})

define({
  name: 'get_readme',
  group: 'query',
  kind: 'query',
  description: 'Read what the design says about itself: its version, the number of changes made since that version, the brief, the README (markdown) and the changelog, newest first. get_document only gives the version and says whether there is a README.',
  args: z.object({}),
  run(ctx) {
    const about = aboutOf(ctx.doc)
    return {
      ...about,
      ...(about.readme ? {} : { readme_hint: 'No README yet; write one with set_readme.' }),
      ...(about.design_version ? {} : { version_hint: 'No version yet; propose one to the user and set it with set_version.' }),
    }
  },
})
