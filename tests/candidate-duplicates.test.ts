/**
 * A 200-query paste over a few thousand papers used to run three normalising
 * scans of the whole library for every candidate, once while resolving and
 * again on every render of the results. These cases hold the lookup that
 * replaced them and the wiring that keeps it out of the render path.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { alreadyHave, buildCandidateIndex, foldTitle } from '../src/lib/candidateDuplicates'
import type { Doc, MetaCandidate } from '../shared/types'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: '', ...extra }) as Doc

const candidate = (patch: Partial<MetaCandidate['patch']> = {}, title = ''): MetaCandidate =>
  ({ title, patch, from: 'crossref' }) as MetaCandidate

const index = buildCandidateIndex([
  doc('one', { identifiers: { doi: '10.1000/ABC' }, title: 'Learning    Machines!' }),
  doc('two', { doi: '10.1000/old-style', identifiers: { arxiv: '2401.01234' } }),
  doc('three', { title: 'A Paper Without Identifiers' }),
  doc('four', { identifiers: { doi: '10.1000/space   name' } })
])

describe('candidate duplicates as a lookup', () => {
  it('matches identifiers with the same whitespace and case folding as a search term', () => {
    expect(alreadyHave(candidate({ identifiers: { doi: '  10.1000/abc  ' } }), index)).toBe(true)
    expect(alreadyHave(candidate({ identifiers: { doi: '10.1000/SPACE\tNAME' } }), index)).toBe(true)
    expect(alreadyHave(candidate({ identifiers: { arxiv: '  2401.01234  ' } }), index)).toBe(true)
    expect(alreadyHave(candidate({ identifiers: { doi: '10.1000/old-style' } }), index)).toBe(true)
  })

  it('matches a title the way the old comparison did', () => {
    expect(foldTitle('Learning Machines!')).toBe('learningmachines')
    expect(alreadyHave(candidate({}, 'Learning Machines!'), index)).toBe(true)
    expect(alreadyHave(candidate({}, 'learning—machines'), index)).toBe(true)
    expect(alreadyHave(candidate({}, 'A Different Paper'), index)).toBe(false)
  })

  it('never claims an empty identifier or title is already in the library', () => {
    expect(alreadyHave(candidate({ identifiers: { doi: '' } }, ''), index)).toBe(false)
    expect(alreadyHave(candidate({}, '   '), index)).toBe(false)
    expect(alreadyHave(candidate({}, ''), buildCandidateIndex([]))).toBe(false)
  })

  it('indexes each document once, so the cost does not grow with candidates', () => {
    const big = buildCandidateIndex(
      Array.from({ length: 5000 }, (_, i) => doc(String(i), { title: `Paper ${i}` }))
    )
    expect(big.title.size).toBe(5000)
    expect(big.doi.size).toBe(0)
    expect(alreadyHave(candidate({}, 'Paper 4999'), big)).toBe(true)
    expect(alreadyHave(candidate({}, 'Paper 5000'), big)).toBe(false)
  })
})

describe('the lookup is wired into the identifier view', () => {
  it('builds the index once per library and asks it in both places', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain("from '../lib/candidateDuplicates'")
    expect(view).toContain('useMemo(() => buildCandidateIndex(docs), [docs])')
    expect(view).toContain('alreadyHave(c, index)')
    expect(view).not.toContain('docs.some(')
    expect(view).not.toContain('alreadyHave(c, docs)')
  })

  it('the pure module belongs to the node typecheck whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/candidateDuplicates.ts"')
  })
})
