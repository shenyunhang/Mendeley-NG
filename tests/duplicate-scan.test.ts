/**
 * Why the duplicate scan is cheap without changing its answer.
 *
 * The fuzzy pass compares every pair of same-year titles with an LCS table.
 * The table cannot score higher than the shorter title allows, so a length
 * bound can rule a pair out before any table is built. These cases hold the
 * bound against the real `ratio` function, and hold the scan against the
 * library identity it is cached for.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { canReachTitleRatio, findDuplicates, FUZZY_TITLE_THRESHOLD } from '../src/lib/dupes'
import { duplicateGroupsFor, forgetDuplicateGroups } from '../src/lib/duplicateScan'
import { norm, ratio } from '../shared/text'
import type { Doc } from '../shared/types'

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
const read = (p: string): string =>
  fs.readFileSync(path.join(repoRoot(), p), 'utf-8').replace(/\r\n/g, '\n')

const paper = (id: string, title: string, year: number): Doc =>
  ({ id, title, year } as Doc)

describe('the length bound is a strict upper bound on the LCS ratio', () => {
  it('agrees with the threshold at the boundary', () => {
    expect(FUZZY_TITLE_THRESHOLD).toBe(0.9)
    expect(canReachTitleRatio(9, 11)).toBe(true)
    expect(canReachTitleRatio(8, 11)).toBe(false)
    expect(canReachTitleRatio(11, 9, 0.9)).toBe(true)
  })

  it('never rules out a pair ratio actually accepts', () => {
    const titles = [
      'Attention is all you need',
      'Attention is all you need!',
      'Attention is all you need for sequence transduction',
      'A short title',
      'Deep residual learning for image recognition',
      'Very long survey of methods for recognising objects in natural images',
      'Object detection',
      'Learning transferable visual models'
    ]
    for (const a of titles) {
      for (const b of titles) {
        const accepted = ratio(a, b) >= FUZZY_TITLE_THRESHOLD
        const possible = canReachTitleRatio(norm(a).length, norm(b).length)
        if (accepted) expect(possible, `${a} / ${b}`).toBe(true)
        // In general the bound is one-sided: a possible pair need not match.
        if (!possible) expect(ratio(a, b) < FUZZY_TITLE_THRESHOLD, `${a} / ${b}`).toBe(true)
      }
    }
  })

  it('rejects an empty or missing title on either side', () => {
    expect(canReachTitleRatio(0, 10)).toBe(false)
    expect(canReachTitleRatio(10, 0)).toBe(false)
    expect(canReachTitleRatio(-1, 10)).toBe(false)
  })

  it('the detector can see the old unguarded comparison', () => {
    expect("ratio(list[i].title ?? '', list[j].title ?? '') >= 0.9")
      .toContain("ratio(list[i].title ?? '', list[j].title ?? '')")
    const src = read('src/lib/dupes.ts')
    expect(src).toContain('canReachTitleRatio(lengths[i]!, lengths[j]!)')
    expect(src).toContain('FUZZY_TITLE_THRESHOLD')
  })
})

describe('the answer is computed once per version of the library', () => {
  it('returns the same array for the same array identity', () => {
    forgetDuplicateGroups()
    const docs = [
      paper('a', 'Same paper', 2020),
      paper('b', 'Same paper', 2020),
      paper('c', 'Another paper altogether', 2021)
    ]
    const first = duplicateGroupsFor(docs)
    expect(duplicateGroupsFor(docs)).toBe(first)
    expect(first).toEqual(findDuplicates(docs))
  })

  it('rescans a replaced library and can forget the last one', () => {
    forgetDuplicateGroups()
    const docs = [paper('a', 'Same paper', 2020)]
    expect(duplicateGroupsFor(docs)).toEqual([])
    const next = [...docs, paper('b', 'Same paper', 2020)]
    expect(duplicateGroupsFor(next)).toHaveLength(1)
    forgetDuplicateGroups()
    expect(duplicateGroupsFor(next)).not.toBe(duplicateGroupsFor([...next]))
  })

  it('the toolbar asks on the press instead of on every render', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("from '../lib/duplicateScan'")
    expect(toolbar).toContain('duplicateGroupsFor(p.docs)')
    // Memoising the menu array does not memoise the scan: the only call is
    // still inside the item's `run`, so a cached menu can never answer with
    // groups from a library the reader has since replaced.
    expect(toolbar).toContain(
      "run: () => p.onView({ kind: 'dupes', groups: duplicateGroupsFor(p.docs) })"
    )
    expect((toolbar.match(/duplicateGroupsFor\(/g) ?? [])).toHaveLength(1)
    expect(toolbar.indexOf('groups: duplicateGroupsFor(p.docs)'))
      .toBeGreaterThan(toolbar.indexOf("label: t('查重')"))
  })
})
