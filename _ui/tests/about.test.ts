import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, prepareOperation, type Ctx, type Op } from '../src/engine'
import { aboutOf } from '../src/engine/about'
import { readProjectFile, writeProjectFile } from '../src/engine/project-file'
import { compareSemver, isSemver, nextSemver } from '../src/engine/semver'

const op = (cmd: string, args: unknown): Op => ({ cmd, args: parseArgs(command(cmd)!, args) })
const docOf = (ops: Op[]) => ops.reduce((d, o) => applyOp(d, o).doc, emptyDoc())
const ctxOf = (ops: Op[]) => ({ doc: docOf(ops), projectOps: ops }) as unknown as Ctx
const inspect = (ops: Op[], data: string) => command('inspect_project_file')!.run!(ctxOf(ops), { data } as never) as Record<string, any>
const prepare = (ops: Op[], cmd: string, args: unknown) => prepareOperation(ctxOf(ops), { cmd, args }, () => undefined as never)

const box = (name: string) => op('box', { name, size: [10, 10, 10] })
const release = (version: string, at = '2026-01-01T00:00:00.000Z') => op('set_version', { version, notes: `notes ${version}`, at })

const v1 = [op('set_description', { description: 'A box' }), op('set_readme', { readme: '# Box\n\nPETG' }), box('base'), release('1.0.0')]
const v11 = [...v1, box('lid'), release('1.1.0', '2026-02-01T00:00:00.000Z')]

describe('semantic versions', () => {
  it('orders versions as semver.org does', () => {
    const order = ['0.9.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.2.0', '1.10.0', '2.0.0']
    for (let i = 1; i < order.length; i++) {
      expect(compareSemver(order[i - 1], order[i])).toBe(-1)
      expect(compareSemver(order[i], order[i - 1])).toBe(1)
    }
    expect(compareSemver('1.0.0+a', '1.0.0+b')).toBe(0)
    for (const bad of ['v1.0.0', '1.0', '01.0.0', '1.0.0-01', '']) expect(isSemver(bad)).toBe(false)
  })
  it('proposes the next version', () => {
    expect((['major', 'minor', 'patch'] as const).map((b) => nextSemver('1.2.3', b))).toEqual(['2.0.0', '1.3.0', '1.2.4'])
    expect(nextSemver('2.0.0-beta.1', 'major')).toBe('2.0.0')
  })
})

describe('README and design version', () => {
  it('counts design changes since the version, also in a batch, but not texts', () => {
    expect(aboutOf(docOf([box('a')]))).toEqual({})
    expect(aboutOf(docOf(v1))).toMatchObject({ design_version: '1.0.0', changes_since_version: 0 })
    const batch = op('batch', { steps: [box('x'), box('y'), op('set_readme', { readme: 'new' })] })
    expect(aboutOf(docOf([...v1, batch, box('z')]))).toMatchObject({ changes_since_version: 3, readme: 'new' })
    expect(aboutOf(docOf(v11))).toMatchObject({ design_version: '1.1.0', changes_since_version: 0, changelog: [{ version: '1.1.0' }, { version: '1.0.0' }] })
  })

  it('refuses versions that are invalid, not higher or already used', async () => {
    expect(() => op('set_version', { version: 'v2', notes: 'x' })).toThrow(/MAJOR.MINOR.PATCH/)
    expect(() => docOf([...v11, release('1.1.0')])).toThrow(/not higher than the current version 1.1.0/)
    const back = [...v11, await prepare(v11, 'restore_version', { revision: v1.length })]
    expect(aboutOf(docOf(back)).design_version).toBe('1.0.0')
    await expect(prepare(back, 'set_version', { version: '1.1.0', notes: 'x' })).rejects.toThrow(/already given/)
    const next = await prepare(back, 'set_version', { version: '1.2.0', notes: 'x' })
    expect((next.args as { at: string }).at).toMatch(/^\d{4}-/)
  })

  it('writes a readable header that round trips and is not the source', () => {
    const data = writeProjectFile(v1, { name: 'box', saved_at: '2026-01-02T00:00:00.000Z' })
    const raw = JSON.parse(data)
    expect(Object.keys(raw)).toEqual(['format', 'version', 'about', 'units', 'ops'])
    expect(raw.about).toMatchObject({ name: 'box', design_version: '1.0.0', changes_since_version: 0, description: 'A box', readme: '# Box\n\nPETG' })
    expect(readProjectFile(data).doc).toEqual(docOf(v1))
    expect(inspect([], data)).toMatchObject({ ok: true, about: { name: 'box' }, open_design: { empty: true } })
    expect(inspect([], data).warnings).toBeUndefined()

    raw.about.design_version = '9.0.0'
    const edited = JSON.stringify(raw)
    expect(inspect([], edited)).toMatchObject({ about: { design_version: '1.0.0' }, warnings: [expect.stringMatching(/design_version/)] })
    expect(applyOp(emptyDoc(), { cmd: 'import_project', args: { data: edited } }).summary).toMatch(/version 1.0.0.*does not match/)
  })

  it('still reads files without the header', () => {
    const data = writeProjectFile([box('a')])
    expect(JSON.parse(data).about).toBeUndefined()
    expect(inspect([], data)).toMatchObject({ ok: true, design: { features: 1 } })
  })

  it('shows the header of a file it cannot open', () => {
    const raw = JSON.parse(writeProjectFile(v1, { name: 'box' }))
    raw.ops.push({ cmd: 'from_the_future', args: {} })
    expect(inspect([], JSON.stringify(raw))).toMatchObject({ ok: false, error: expect.stringMatching(/update Ket/), about: { design_version: '1.0.0' } })
  })

  it('tells whether a file is newer, older or diverged', () => {
    const relation = (file: Op[], open: Op[]) => inspect(open, writeProjectFile(file)).relation
    expect(relation(v1, v1)).toBe('same')
    expect(relation(v11, v1)).toBe('newer')
    expect(relation(v1, v11)).toBe('older')
    expect(relation([...v1, box('x')], v1)).toBe('newer')
    expect(relation(v1, [...v1, box('x')])).toBe('older')
    expect(relation([...v1, box('x')], [...v1, box('y')])).toBe('diverged')
    expect(relation(v11, [...v1, box('y')])).toBe('diverged')
    expect(relation([...v1, box('y')], v11)).toBe('diverged')
    expect(relation([box('q'), release('1.1.0', '2026-03-01T00:00:00.000Z')], v11)).toBe('diverged')
    expect(relation([box('a')], v1)).toBe('unknown')
  })
})
