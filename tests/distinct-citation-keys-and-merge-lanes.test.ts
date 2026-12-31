import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { formatCitation } from '../src/lib/cite'
import { toBibtex } from '../src/lib/export'
import {
  MERGE_TRASH_LANES,
  mergeTrashOutcome,
  type TrashVerdict
} from '../src/lib/mergeTrash'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

const paper = (id: string, last = 'Smith', year = 2023): Doc =>
  ({
    id,
    title: `Paper ${id}`,
    authors: [{ first_name: 'J', last_name: last }],
    year
  }) as Doc

const keysOf = (bib: string): string[] =>
  [...bib.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]!)

/** What `formatCitation` did before the fix: one single-row export per paper,
 *  so every disambiguation letter came from position 0. Keeping the old rule
 *  here proves the new assertions actually detect the regression. */
const oldBibtexCitation = (docs: Doc[]): string =>
  docs.map((d) => toBibtex([d]).trim()).join('\n\n')

describe('copying several BibTeX entries keeps their keys distinct', () => {
  it('the leftover detector really reproduces the duplicate key', () => {
    const docs = [paper('a'), paper('b')]
    expect(new Set(keysOf(oldBibtexCitation(docs))).size).toBe(1)
    expect(keysOf(oldBibtexCitation(docs))).toEqual(['smith2023a', 'smith2023a'])
  })

  it('the copied text is now the export of the whole selection', () => {
    const sets = [
      [paper('a')],
      [paper('a'), paper('b')],
      [paper('a'), paper('b', 'Jones', 2020), paper('c')],
      [paper('a', '张三', 2020)]
    ]
    for (const docs of sets) expect(formatCitation(docs, 'bibtex')).toBe(toBibtex(docs))
  })

  it('two papers with the same stem get two different keys', () => {
    const docs = [paper('a'), paper('b')]
    const keys = keysOf(formatCitation(docs, 'bibtex'))
    expect(keys).toEqual(['smith2023a', 'smith2023b'])
    expect(new Set(keys).size).toBe(docs.length)
    expect(formatCitation(docs, 'bibtex').split('\n\n')).toHaveLength(2)
  })

  it('a citation_key the reader set still wins, and an empty selection is empty', () => {
    const mine = { ...paper('a'), citation_key: 'MyOwnKey' }
    expect(keysOf(formatCitation([mine, paper('b')], 'bibtex')))
      .toEqual(['MyOwnKey', 'smith2023b'])
    expect(formatCitation([], 'bibtex')).toBe('')
  })

  it('entry 27 no longer repeats the key of entry 1', () => {
    const docs = Array.from({ length: 30 }, (_, i) => paper(String(i)))
    const keys = keysOf(toBibtex(docs))
    expect(keys).toHaveLength(30)
    expect(new Set(keys).size).toBe(30)
    // The first 26 answers are byte-for-byte the old ones.
    for (let i = 0; i < 26; i++) {
      expect(keys[i]).toBe(`smith2023${String.fromCharCode(97 + i)}`)
    }
    expect(keys[26]).toBe('smith2023a2')
    expect(keys[27]).toBe('smith2023b2')
  })

  it('the whole pass is wired once, not per row', () => {
    const cite = read('src/lib/cite.ts')
    expect(cite).toContain("if (style === 'bibtex') return toBibtex(docs).trim()")
    expect(cite).not.toContain('return toBibtex([d])')
    expect(read('src/lib/export.ts')).toContain('String.fromCharCode(97 + (i % 26))')
    expect(read('src/lib/export.ts')).toContain('(cycle > 0 ? String(cycle + 1)')
  })
})

describe('the merge trash batch keeps its original order', () => {
  const verdict = (ok: boolean, reason?: unknown): TrashVerdict =>
    reason === undefined ? { ok } : { ok, reason }

  it('the lane count is the same small bound as other cloud batches', () => {
    expect(MERGE_TRASH_LANES).toBe(3)
    expect(MERGE_TRASH_LANES).toBeGreaterThan(1)
  })

  it('an all-success batch restores exactly the input order', () => {
    const docs = [paper('a'), paper('b'), paper('c')]
    const out = mergeTrashOutcome(docs, docs.map(() => verdict(true)))
    expect(out.trashed).toEqual(docs)
    expect(out.failedIndex).toBe(-1)
    expect(out.failedDoc).toBeNull()
    expect(out.failedVerdict).toBeNull()
  })

  it('a failure does not drop successes that landed behind it', () => {
    const docs = [paper('a'), paper('b'), paper('c'), paper('d')]
    const out = mergeTrashOutcome(docs, [
      verdict(true), verdict(false), verdict(true), verdict(false)
    ])
    expect(out.trashed.map((d) => d.id)).toEqual(['a', 'c'])
    expect(out.failedIndex).toBe(1)
    expect(out.failedDoc?.id).toBe('b')
    expect(out.failedVerdict).toEqual({ ok: false })
  })

  it('the first failure in listed order is the one named, not the fastest', () => {
    const docs = [paper('a'), paper('b'), paper('c')]
    const boom = new Error('timeout')
    const out = mergeTrashOutcome(docs, [
      verdict(false), verdict(false, boom), verdict(true)
    ])
    expect(out.failedIndex).toBe(0)
    expect(out.failedDoc?.id).toBe('a')
    expect(out.failedVerdict?.reason).toBeUndefined()
    expect(out.trashed.map((d) => d.id)).toEqual(['c'])
  })

  it('a reason survives so the rejected-call sentence is still used', () => {
    const boom = new Error('timeout')
    const out = mergeTrashOutcome([paper('a')], [verdict(false, boom)])
    expect(out.failedVerdict?.reason).toBe(boom)
    expect(out.trashed).toEqual([])
  })

  it('a short answer array is reported as an unfinished batch', () => {
    const out = mergeTrashOutcome([paper('a'), paper('b')], [verdict(true)])
    expect(out.failedIndex).toBe(1)
    expect(out.failedDoc?.id).toBe('b')
    expect(out.failedVerdict).not.toBeNull()
    expect(out.trashed.map((d) => d.id)).toEqual(['a'])
  })

  it('extra answers and an empty batch are harmless', () => {
    expect(mergeTrashOutcome([], []).trashed).toEqual([])
    expect(mergeTrashOutcome([], []).failedVerdict).toBeNull()
    expect(mergeTrashOutcome([paper('a')], [verdict(true), verdict(true)]).trashed)
      .toEqual([paper('a')])
  })

  it('the bound, the outcome and both partial-state lines are wired in App', () => {
    const app = readAppSource(read)
    const start = app.indexOf('mergeDupesLive.current = async (g, keeper) => {')
    const end = app.indexOf('  return { mergeDupesLive }', start)
    const block = app.slice(start, end > start ? end : start + 7000)
    expect(start).toBeGreaterThan(0)
    expect(block).toContain('parallelInOrder<Doc, TrashVerdict>(')
    expect(block).toContain('MERGE_TRASH_LANES')
    expect(block).toContain('mergeTrashOutcome(others, verdicts)')
    expect(block).toContain('trashed.push(...outcome.trashed)')
    expect(block).toContain('IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(block).toContain("friendlyError(reason, translator('合并'), translator)")
    const keys = new Set(translatedKeys())
    for (const key of [
      '合并没能完成：「{title}」没有被移入回收站。已改动的部分可以撤销。',
      '合并没能完成：{reason}已改动的部分可以撤销。'
    ]) expect(keys.has(key), key).toBe(true)
    expect(makeTranslator('en')('撤销未完成的合并')).toBe('Undo the unfinished merge')
    expect(read('tsconfig.node.json')).toContain('"src/lib/mergeTrash.ts"')
  })
})
