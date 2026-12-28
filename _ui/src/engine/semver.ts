// Semantic versions (semver.org) of a design: parsing, order and the next one.

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export type Bump = 'major' | 'minor' | 'patch'

function parse(version: string) {
  const m = SEMVER.exec(version)
  if (!m) throw new Error(`"${version}" is not a semantic version: write MAJOR.MINOR.PATCH without a leading v, e.g. "1.2.0" or "2.0.0-beta.1"`)
  return { core: [m[1], m[2], m[3]], pre: m[4]?.split('.') ?? [] }
}

export function isSemver(version: string): boolean {
  return SEMVER.test(version)
}

/** Numbers without a sign, of any length. */
function compareDigits(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
}

/** Negative when a is older than b, 0 when they rank the same (build metadata does not count). */
export function compareSemver(a: string, b: string): number {
  const A = parse(a)
  const B = parse(b)
  for (let i = 0; i < 3; i++) {
    const c = compareDigits(A.core[i], B.core[i])
    if (c) return Math.sign(c)
  }
  // A pre-release comes before its release.
  if (!A.pre.length || !B.pre.length) return Math.sign(B.pre.length - A.pre.length)
  for (let i = 0; i < Math.min(A.pre.length, B.pre.length); i++) {
    const x = A.pre[i]
    const y = B.pre[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Math.sign(compareDigits(x, y))
    if (nx !== ny) return nx ? -1 : 1
    return x < y ? -1 : 1
  }
  return Math.sign(A.pre.length - B.pre.length)
}

export function nextSemver(version: string, bump: Bump): string {
  const { core, pre } = parse(version)
  const [major, minor, patch] = core.map(Number)
  // 2.0.0-beta.1 is followed by 2.0.0, not 3.0.0.
  if (pre.length && (bump === 'patch' || (bump === 'minor' && !patch) || (bump === 'major' && !minor && !patch))) return core.join('.')
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}
