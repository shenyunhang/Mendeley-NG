/**
 * A twenty-fifth pass: an authorization teardown that could leave the only
 * answer unpublished, two local tables where a transient read failure became
 * a permanent empty write baseline, four capture-phase Escape listeners that
 * answered a held key or an input-method cancellation, three window shortcuts
 * with no autorepeat gate, nested config objects with no key whitelist, two
 * parsed page counts used as allocation sizes, two derived answers whose
 * reporting arm had no tail, one ordered batch consumer with no exit cleanup,
 * one unvalidated year in a URL, and two visual surfaces (a drop-target wash
 * and the coarse-pointer cap chip). Pure rules, behaviour on injected clocks
 * and queues, computed contrast and source-shape guards; no browser, no net.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import { isCaptureEscapePress, isSingleEscapePress } from '../src/lib/compositionKey'
import { safeConfigPatch } from '../shared/pathPolicy'
import { pageNumbers } from '../src/lib/pageNumbers'
import { MAX_READING_PAGE } from '../shared/readingPage'
import { boundedLocalRead, runBoundCancel } from '../src/lib/boundedLocalRead'
import { consumeOrderedBatches } from '../src/lib/orderedBatchLanes'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'
import type { TimeoutClock } from '../src/lib/ipcTimeout'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** An injected clock that never fires, so the work arm decides the answer. */
const idleClock: TimeoutClock = { set: () => 0, clear: () => undefined }

/* ------------------------------------ one Escape answers one capture layer */

const capture = (extra: Record<string, unknown> = {}) => ({
  key: 'Escape',
  repeat: false,
  target: 'input',
  currentTarget: 'window',
  ...extra
})

describe('one Escape answers one capture listener, once', () => {
  it('owns a capture press but declines repeats and composition keys', () => {
    expect(isCaptureEscapePress(capture())).toBe(true)
    expect(isSingleEscapePress(capture())).toBe(false)
    expect(isCaptureEscapePress(capture({ repeat: true }))).toBe(false)
    expect(isCaptureEscapePress(capture({ isComposing: true }))).toBe(false)
    expect(isCaptureEscapePress(capture({ keyCode: 229 }))).toBe(false)
    expect(isCaptureEscapePress(capture({ nativeEvent: { isComposing: true } }))).toBe(false)
    expect(isCaptureEscapePress(capture({ key: 'Enter' }))).toBe(false)
  })

  it('the six window capture listeners share the same rule', () => {
    const sites: readonly [string, string][] = [
      ['src/components/ConfirmDialog.tsx', '../lib/compositionKey'],
      ['src/components/MenuButton.tsx', '../lib/compositionKey'],
      ['src/components/RowMenu.tsx', '../lib/compositionKey'],
      ['src/components/AskDialog.tsx', '../lib/compositionKey'],
      ['src/components/BatchEdit.tsx', '../lib/compositionKey'],
      ['src/lib/hooks/usePdfFind.ts', '../compositionKey']
    ]
    for (const [file, from] of sites) {
      const src = read(file)
      expect(src).toContain(`import { isCaptureEscapePress } from '${from}'`)
      expect(src).toContain('isCaptureEscapePress(e)')
      expect(src.match(/e\.key (?:===|!==) 'Escape'/g) ?? []).toHaveLength(0)
      expect(src).toContain("window.addEventListener('keydown'")
    }
    expect(read('src/lib/hooks/usePdfFind.ts'))
      .toContain("import { findWalkDelta } from '../compositionKey'")
    expect(read('src/components/FolderTree.tsx'))
      .toContain("import { shouldCommitOnEnter } from '../lib/compositionKey'")
  })

  it('the rename box keeps its React-layer single-press rule', () => {
    const tree = read('src/components/FolderTree.tsx')
    const arm = tree.slice(tree.indexOf('if (shouldCommitOnEnter(e)) {'))
    expect(arm.slice(0, 600)).toContain('if (isSingleEscapePress(e)) {')
    expect(arm.slice(0, 600)).toContain('setEditing(null)')
    expect(tree).toContain("import { isSingleEscapePress } from '../lib/compositionKey'")
  })

  it('F2, Ctrl+A and Ctrl+F answer one autorepeat', () => {
    const app = read('src/App.tsx')
    const f2 = app.slice(app.indexOf("if (e.key === 'F2') {"))
    expect(f2.slice(0, 320)).toContain('if (e.repeat) return')
    expect(f2.slice(0, 500)).toContain('setRenameReq((r) => ({ id: folderId, n: (r?.n ?? 0) + 1 }))')
    const selectAll = app.slice(app.indexOf("(e.key === 'a' || e.key === 'A')"))
    expect(selectAll.slice(0, 1200)).toContain('if (e.repeat) {')
    expect(selectAll.slice(0, 1200)).toContain('setMulti(all.map((d) => d.id))')
    const ctrlF = app.slice(app.indexOf("(e.key === 'f' || e.key === 'F')"))
    expect(ctrlF.slice(0, 700)).toContain('if (e.repeat) {')
    expect(ctrlF.slice(0, 700)).toContain('searchRef.current?.select()')
    const find = read('src/lib/hooks/usePdfFind.ts')
    const findCtrlF = find.slice(find.indexOf("(e.key === 'f' || e.key === 'F')"))
    expect(findCtrlF.slice(0, 1000)).toContain('if (e.repeat) {')
    expect(findCtrlF.slice(0, 1000)).toContain('requestAnimationFrame')
  })
})

/* ------------------------- the authorization answer is published on exit */

describe('the terminal authorization answer has no throwing exit', () => {
  it('resolve is in a finally arm and both cleanup blocks own their errors', () => {
    const src = read('electron/main/auth.ts')
    const finish = src.slice(src.indexOf('const finish = (r: AuthResult) => {'), src.indexOf('/** A login page'))
    expect(finish).toContain('} finally {')
    expect(finish.indexOf('resolve(r)')).toBeGreaterThan(finish.indexOf('} finally {'))
    expect(finish.indexOf('settled = true')).toBeLessThan(finish.indexOf('clearTimeout(timer)'))
    expect(finish.match(/ignoreFailure\(FAILURE\.workerCleanup, e\)/g) ?? []).toHaveLength(2)
    expect(finish).toContain("removeAllListeners('will-navigate')")
    expect(finish).toContain('popups.clear()')
    expect(src).toContain("import { FAILURE, ignoreFailure } from '../../shared/failures'")
  })
})

/* ------------------ an unreadable table is not an empty write baseline */

describe('transient read failures do not become permanent empty tables', () => {
  it('the citation-count write head uses a strict reader and refuses a null answer', () => {
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain('async function readCacheForUpdate(): Promise<CitationCountsCache | null>')
    expect(src).toContain('return missingFile(e) ? emptyCache() : null')
    expect(src).toContain('if (buf.byteLength > MAX_CITATION_COUNTS_BYTES) return null')
    const batch = src.slice(src.indexOf('export async function recordCitationCountsBatch'))
    expect(batch).toContain('const c = await readCacheForUpdate()')
    expect(batch).toContain('if (!c) throw new Error(')
    expect(batch).toContain('return changed ? c : SKIP_JSON_WRITE')
    expect(batch).not.toContain('const c = await readCache()')
    // The display path still answers an empty column on a transient failure.
    expect(src).toContain('return (await readCache()).entries')
  })

  it('the references cache adopts emptiness only for a missing file', () => {
    const src = read('electron/main/refsindex.ts')
    const flight = src.slice(src.indexOf('readingCache = fsp.readFile(cacheFile())'), src.indexOf('let sortedFor'))
    expect(flight).toContain("if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT')")
    expect(flight).toContain('return adoptCache(emptyCache())')
    expect(flight).toContain('throw e')
    expect(flight).toContain("if (raw === null) throw new Error(")
    expect(flight).not.toContain('.catch(() => (cache ?? adoptCache(emptyCache())))')
    expect(flight).toContain('readingCache = null')
  })
})

/* --------------------------- nested config shapes carry only their keys */

describe('nested config values have one key whitelist each', () => {
  it('safeConfigPatch refuses extra keys on window, sort and saved entries', () => {
    const base = {
      window: { x: 10, y: 20, width: 900, height: 700, maximized: false },
      sort: { key: 'title', dir: 1 },
      savedSearches: [{ id: 's1', name: '综述', query: 'graph', starred: true }],
      views: [{ id: 'v1', name: '默认', cols: ['title', 'year'] }]
    }
    expect(safeConfigPatch(base).window).toEqual(base.window)
    expect(safeConfigPatch(base).sort).toEqual(base.sort)
    expect(safeConfigPatch(base).savedSearches).toEqual(base.savedSearches)
    expect(safeConfigPatch(base).views).toEqual(base.views)
    expect(safeConfigPatch({ ...base, window: { ...base.window, blob: 'x'.repeat(900) } }).window)
      .toBeUndefined()
    expect(safeConfigPatch({ ...base, sort: { ...base.sort, dir: 1, other: 1 } }).sort)
      .toBeUndefined()
    const ownProtoKey = JSON.parse(
      '{"id":"s1","name":"综述","query":"graph","__proto__":"polluted"}'
    )
    expect(Object.keys(ownProtoKey)).toContain('__proto__')
    expect(safeConfigPatch({ ...base, savedSearches: [ownProtoKey] }).savedSearches)
      .toBeUndefined()
    expect(safeConfigPatch({ ...base, views: [{ ...base.views[0], extra: 'x' }] }).views)
      .toBeUndefined()
  })

  it('one shared helper and four fixed key lists bound the key count', () => {
    const src = read('shared/pathPolicy.ts')
    expect(src).toContain('function hasOnlyKeys(v: Record<string, unknown>, keys: readonly string[])')
    expect(src).toContain('own.length <= keys.length')
    expect(src).toContain('!FORBIDDEN.has(k) && keys.includes(k)')
    expect(src.match(/hasOnlyKeys\(v, [A-Z_KEYS]+\)/g) ?? []).toHaveLength(4)
    expect(src).toContain('for (const key of Object.keys(CONFIG_KEYS))')
  })
})

/* ---------------------- parsed page counts are bounded before allocation */

describe('parsed page counts are bounded before they size an array', () => {
  it('pageNumbers shares the reading-position ceiling', () => {
    expect(pageNumbers(4)).toEqual([1, 2, 3, 4])
    expect(pageNumbers(-2)).toEqual([])
    expect(pageNumbers(Number.NaN)).toEqual([])
    expect(pageNumbers(Number.POSITIVE_INFINITY)).toEqual([])
    expect(pageNumbers(3.7)).toEqual([1, 2, 3])
    expect(pageNumbers(MAX_READING_PAGE + 1_000_000)).toHaveLength(MAX_READING_PAGE)
    expect(pageNumbers(1e9).at(-1)).toBe(MAX_READING_PAGE)
    expect(read('src/lib/pageNumbers.ts'))
      .toContain("import { MAX_READING_PAGE } from '../../shared/readingPage'")
  })

  it('the full-text extractor refuses a damaged page tree before Array.from', () => {
    const src = read('electron/main/fulltext.ts')
    const arm = src.slice(src.indexOf('box.doc = d'), src.indexOf('const pages = await parallelInOrder'))
    expect(arm).toContain('!Number.isInteger(d.numPages) || d.numPages < 0 || d.numPages > MAX_READING_PAGE')
    expect(arm).toContain("throw new Error('页数异常')")
    expect(arm).toContain('const count = isFullTextAllPages(n) ? d.numPages : Math.min(n, d.numPages)')
    expect(src).toContain("import { MAX_READING_PAGE } from '../../shared/readingPage'")
    expect(src.indexOf('!Number.isInteger(d.numPages)')).toBeLessThan(src.indexOf('Array.from({ length: count }'))
  })

  it('the Crossref year filter is a plain four-digit date', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('function isCrossrefYear(year: unknown): year is number')
    expect(src).toContain('Number.isInteger(year) && year >= 1500 && year <= 2100')
    expect(src).toContain('(isCrossrefYear(year) ?')
    expect(src).toContain("'&filter=from-pub-date:' + year + '-01-01,until-pub-date:' + year + '-12-31'")
  })
})

/* ------------------------- derived answers own their reporting arms */

describe('a reporting arm cannot reject into the global banner', () => {
  it('boundedLocalRead keeps its fallback when onFailure throws', async () => {
    resetFailureCounts()
    const before = failureCounts()[FAILURE.settledAnswerTail]?.ignored ?? 0
    const answer = await boundedLocalRead(
      Promise.reject(new Error('lost channel')),
      'light',
      () => { throw new Error('reporter is down') },
      idleClock
    )
    expect(answer).toBe('light')
    expect(failureCounts()[FAILURE.settledAnswerTail]?.ignored).toBe(before + 1)
  })

  it('runBoundCancel still resolves when its reporter throws', async () => {
    resetFailureCounts()
    const before = failureCounts()[FAILURE.settledAnswerTail]?.ignored ?? 0
    await expect(runBoundCancel(
      () => Promise.reject(new Error('lost channel')),
      () => { throw new Error('reporter is down') },
      idleClock
    )).resolves.toBeUndefined()
    expect(failureCounts()[FAILURE.settledAnswerTail]?.ignored).toBe(before + 1)
  })

  it('an ordered batch walk retires its workers even when consume throws', async () => {
    let reads = 0
    const readBatch = async (b: number) => {
      reads++
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      return [b]
    }
    const boom = new Error('bad reference line')
    await expect(consumeOrderedBatches(
      [1, 2, 3, 4],
      () => true,
      readBatch,
      () => { throw boom },
      2
    )).rejects.toBe(boom)
    // Two lanes may claim three batches before the finally arm sets `stopped`
    // (one worker finishes its read and claims the next while the other is
    // still in flight). Without that arm they would claim all four and keep
    // reading after the consumer had already given up on the walk.
    expect(reads).toBeLessThan(4)
    expect(read('src/lib/orderedBatchLanes.ts')).toContain('} finally {')
  })
})

/* ---------------------------- visual surfaces at the floor */

describe('the drop-target wash and the coarse-pointer cap chip stay readable', () => {
  it('an unselected drag row re-points its dim ink', () => {
    const css = read('src/styles/tree-actions.css')
    const rule = css.slice(css.indexOf('.folder-row.drag {')).split('}')[0]
    expect(rule).toContain('background: var(--accent-soft)')
    expect(rule).toContain('--fg-dim: var(--fg)')
    expect(read('src/styles/tree.css')).toContain('--fg-dim: var(--fg)')
  })

  it('all three cap chips reserve the 44px clear button on coarse pointers', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const reserve = coarse.slice(
      coarse.indexOf('/* The × becomes a 44px square'),
      coarse.indexOf('/* Eight controls')
    )
    expect(reserve).toMatch(/\.notes-filter \.search-cap-hint \{\s*margin-right: 48px;/)
    expect(reserve).toMatch(/\.search-wrap \.search-cap-hint \{\s*margin-right: 48px;/)
    expect(reserve).toMatch(/\.pane-search \.search-cap-hint \{\s*margin-right: 55px;/)
    expect(read('src/styles/panes.css')).toContain('right: 11px')
    expect(read('src/styles/layout.css')).toContain('margin-right: 26px')
  })
})
