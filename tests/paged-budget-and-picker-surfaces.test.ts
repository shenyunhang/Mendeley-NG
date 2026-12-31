/**
 * The forty-third pass puts a clock around a whole paged cloud walk, bounds
 * one file dialog's payload, and gives the folder column a real ARIA tree.
 *
 * The clock and the cap are injected/pure, so both are exercised directly:
 * a walk of "successful" slow pages must reject rather than hand back a
 * prefix, and a thousand-file selection must answer with a count and keep
 * its first prefix. The React, IPC and dictionary wiring is checked as
 * source guards because driving the UI belongs to the smoke run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  collectPaged,
  PagedCollectTimeoutError,
  PAGED_COLLECT_TIMEOUT_MS
} from '../shared/paged'
import { collectFileDocumentIds } from '../shared/filePages'
import {
  limitPickedFilePaths,
  MAX_PICKED_FILES
} from '../shared/importFileRules'
import { classifyActionFailure, describeActionFailure } from '../src/lib/actionFailure'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { MANUAL_SYNC_TIMEOUT_MS } from '../src/lib/timing'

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

interface Row { id: string }

/** A paged source that always answers a full, fresh page. Every request is
 *  individually "successful": without a whole-walk clock this loop is the
 *  tens-of-minutes hang the ceiling is there to end. */
function endlessPages(clock: { now: number }): {
  fetchPage: (marker?: string) => Promise<Row[]>
  calls: () => number
} {
  let n = 0
  let calls = 0
  return {
    fetchPage: async () => {
      calls++
      clock.now += 1000
      const first = n
      n += 2
      return [{ id: `r${first}` }, { id: `r${first + 1}` }]
    },
    calls: () => calls
  }
}

describe('a paged cloud walk has one ceiling for all of its pages', () => {
  it('the default ceiling matches the renderer ceiling on the same pull', () => {
    expect(PAGED_COLLECT_TIMEOUT_MS).toBe(MANUAL_SYNC_TIMEOUT_MS)
    expect(PAGED_COLLECT_TIMEOUT_MS).toBeGreaterThan(0)
  })

  it('a normal walk under the ceiling keeps the old answer exactly', async () => {
    const clock = { now: 0 }
    const pages = [
      [{ id: 'a' }, { id: 'b' }],
      [{ id: 'c' }]
    ]
    const markers: (string | undefined)[] = []
    const rows = await collectPaged<Row>(
      async (marker) => {
        markers.push(marker)
        clock.now += 100
        return pages.shift() ?? []
      },
      2,
      200,
      undefined,
      { timeoutMs: 5000, now: () => clock.now }
    )
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(markers).toEqual([undefined, 'b'])
  })

  it('hundreds of individually successful pages cannot outlive the budget', async () => {
    const clock = { now: 0 }
    const source = endlessPages(clock)
    let progress = 0
    await expect(
      collectPaged<Row>(source.fetchPage, 2, 200, (n) => { progress = n }, {
        timeoutMs: 10000,
        now: () => clock.now
      })
    ).rejects.toBeInstanceOf(PagedCollectTimeoutError)
    // 10 requests at 1 s each. The tenth used the last of the budget, so the
    // check after its answer stops before a tenth progress push: 9 × 2 rows.
    // No partial answer is ever handed to the reconcile.
    expect(source.calls()).toBe(10)
    expect(clock.now).toBe(10000)
    expect(progress).toBe(18)
  })

  it('a page that used the last of the budget does not push progress', async () => {
    const clock = { now: 0 }
    let progress = 0
    await expect(
      collectPaged<Row>(
        async () => {
          clock.now += 5000
          return [{ id: 'a' }, { id: 'b' }]
        },
        2,
        200,
        (n) => { progress = n },
        { timeoutMs: 5000, now: () => clock.now }
      )
    ).rejects.toBeInstanceOf(PagedCollectTimeoutError)
    expect(progress).toBe(0)
  })

  it('an explicit infinite budget keeps the pure walker available to tests', async () => {
    const clock = { now: 0 }
    const source = endlessPages(clock)
    const rows = await collectPaged<Row>(source.fetchPage, 2, 7, undefined, {
      timeoutMs: Infinity,
      now: () => clock.now
    })
    expect(rows).toHaveLength(14)
    expect(source.calls()).toBe(7)
  })

  it('the timeout is classified as a connection failure, not a mystery', () => {
    const error = new PagedCollectTimeoutError(PAGED_COLLECT_TIMEOUT_MS)
    expect(error.message).toContain('timeout')
    expect(error.ms).toBe(PAGED_COLLECT_TIMEOUT_MS)
    expect(classifyActionFailure(error)).toBe('network')
    expect(describeActionFailure(error, makeTranslator('en')))
      .toBe('Could not reach the network. Check your connection and retry.')
  })

  it('the /files walk shares the same clock instead of returning a prefix', async () => {
    const clock = { now: 0 }
    let page = 0
    await expect(
      collectFileDocumentIds(
        async () => {
          clock.now += 1000
          const n = page++
          return [
            { id: `f${n}-1`, document_id: `d${n}-1` },
            { id: `f${n}-2`, document_id: `d${n}-2` }
          ]
        },
        2,
        200,
        { timeoutMs: 3000, now: () => clock.now }
      )
    ).rejects.toBeInstanceOf(PagedCollectTimeoutError)
    expect(clock.now).toBe(3000)
  })

  it('the four paged endpoints still go through the one walker', () => {
    const client = read('electron/main/mendeley.ts')
    expect((client.match(/collectPaged</g) ?? [])).toHaveLength(4)
    expect(read('shared/filePages.ts')).toContain('undefined, options')
    expect(read('shared/paged.ts')).toContain('withinBudget(now, deadline, budget)')
    // One check before the request and one after its answer.
    expect((read('shared/paged.ts').match(/withinBudget\(now, deadline, budget\)/g) ?? []))
      .toHaveLength(2)
  })
})

describe('one import dialog cannot carry an unbounded payload', () => {
  it('keeps a prefix in dialog order and counts the rest', () => {
    const paths = Array.from({ length: 205 }, (_, i) => `p${i}.pdf`)
    const answer = limitPickedFilePaths(paths)
    expect(answer.paths).toEqual(paths.slice(0, MAX_PICKED_FILES))
    expect(answer.overflow).toBe(205 - MAX_PICKED_FILES)
    expect(new Set(answer.paths).size).toBe(answer.paths.length)
  })

  it('a small selection is unchanged and gets no warning', () => {
    expect(limitPickedFilePaths(['a.bib', 'b.pdf'])).toEqual({
      paths: ['a.bib', 'b.pdf'], overflow: 0
    })
    expect(limitPickedFilePaths([])).toEqual({ paths: [], overflow: 0 })
  })

  it('a bad cap falls back to the named bound instead of reading everything', () => {
    const paths = Array.from({ length: MAX_PICKED_FILES + 3 }, (_, i) => `p${i}`)
    for (const cap of [0, -1, NaN, Infinity]) {
      expect(limitPickedFilePaths(paths, cap).paths).toHaveLength(MAX_PICKED_FILES)
    }
    expect(limitPickedFilePaths(paths, 2.9))
      .toEqual({ paths: ['p0', 'p1'], overflow: paths.length - 2 })
  })

  it('the dialog answer, the renderer notice and the dictionary agree', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('if (r.canceled || !r.filePaths.length) return { files: [], skipped: [], overflow: 0 }')
    expect(system).toContain('limitPickedFilePaths(r.filePaths)')
    expect(system).toContain('return { files, skipped, overflow }')
    expect(system).toContain('PICKED_FILE_LANES,')

    const app = read('src/lib/hooks/useLibraryImport.ts')
    expect(app).toContain('const { files, skipped, overflow } = await userDialogAnswer(window.api.openRefFiles({')
    expect(app).toContain("translator('一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。'")
    expect(app).toContain('n: MAX_PICKED_FILES, m: overflow')
    expect(app).toContain('const notices: string[] = []')
    expect(app).toContain('setErr(notices.join(\' \'))')
    // Both kinds of "not imported" can happen in one dialog, and the answer
    // must not land on a view the reader has since left.
    expect(app.indexOf('const notices: string[] = []')).toBeLessThan(app.indexOf('setErr(notices.join'))
    expect(app.slice(app.indexOf('const openImportFiles = async () =>'), app.indexOf('const { pdfs, bibliographies }')))
      .toContain('if (!viewRef.current.still(from)) return')

    const en = makeTranslator('en')
    const sentence = '一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。'
    expect(translatedKeys()).toContain(sentence)
    expect(en(sentence, { n: 200, m: 17 }))
      .toBe('A single selection can hold 200 files. 17 were left out; pick them in another, smaller batch.')
    expect(read('shared/importFileRules.ts')).toContain('overflow: number')
  })
})

describe('the folder column describes its nesting to a keyboard reader', () => {
  it('the tree is named and every row carries a level and a position', () => {
    const src = read('src/components/FolderTree.tsx')
    expect(src).toContain('role="tree"')
    expect(src).toContain("aria-label={t('文件夹与保存的搜索')}")
    expect(src).toContain('aria-multiselectable={false}')
    expect((src.match(/aria-level=/g) ?? [])).toHaveLength(3)
    expect(src).toContain('aria-level={depth + 2}')
    expect((src.match(/aria-posinset=/g) ?? [])).toHaveLength(3)
    expect((src.match(/aria-setsize=/g) ?? [])).toHaveLength(3)
    expect(src).toContain('aria-posinset={rows.length + i + 2}')
    expect(src).toContain('aria-setsize={rows.length + visibleSaved.length + 1}')
    expect(src).toContain('aria-expanded={kids.length ? !collapsed.has(f.id) : undefined}')
  })

  it('chrome that is not a tree item is transparent to the tree role', () => {
    const src = read('src/components/FolderTree.tsx')
    expect((src.match(/role="presentation"/g) ?? [])).toHaveLength(4)
    expect(src).toContain('className="group-head" role="presentation"')
    expect(src).toContain('className="empty" role="presentation"')
    expect(src).toContain('className="ft-more-pager" role="presentation"')
  })

  it('the new name is translated', () => {
    expect(translatedKeys()).toContain('文件夹与保存的搜索')
    expect(makeTranslator('en')('文件夹与保存的搜索')).toBe('Folders and saved searches')
  })
})
