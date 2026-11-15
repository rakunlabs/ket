// The LDraw library files a design keeps for its brick features.

import type { Doc } from './doc'
import { cleanRef } from './ldraw'

/** Drops library files no brick uses any more (in place). */
export function pruneLDrawFiles(doc: Doc) {
  if (!doc.ldraw) return
  const files = doc.ldraw.files
  const need = new Set<string>()
  const visit = (path: string) => {
    if (need.has(path) || files[path] === undefined) return
    need.add(path)
    for (const line of files[path].split('\n')) {
      const f = line.trim().split(/\s+/)
      if (f[0] !== '1' || f.length < 15) continue
      const r = cleanRef(f.slice(14).join(' '))
      for (const p of [r, `parts/${r}`, `p/${r}`])
        if (files[p] !== undefined) {
          visit(p)
          break
        }
    }
  }
  for (const f of doc.features) if (f.type === 'brick') visit(`parts/${f.part}.dat`)
  for (const k of Object.keys(files)) if (!need.has(k)) delete files[k]
  if (!Object.keys(files).length) delete doc.ldraw
}
