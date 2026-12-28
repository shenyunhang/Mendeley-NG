/**
 * A twenty-eighth pass: three page-count loops that could grow without an
 * exit, a progress publisher with no step for an unknown total, a coverage
 * scan with no word or occurrence ceiling, an inner upload pool the pass's
 * deadline could not reach, two identity sets with no waiting ceiling, a
 * write door that outgrew its own read door, two non-finite numeric entries
 * that silently changed answers, and the focus/state CSS that a higher
 * specificity rule had been erasing.
 *
 * Pure rules and source-string guards. No module is stubbed on the output side.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// citationCounts imports store, whose module load resolves the default PDF
// directory. Off Windows that path calls app.getPath(), and the `electron`
// package outside Electron has no `app`, so the whole file failed to load on
// the Linux and macOS runners. Every sibling that imports citationCounts
// stubs store the same way; this file only needs one exported constant.
vi.mock('../electron/main/store', () => ({ dataDir: () => '' }))

import { createPageWalk } from '../src/lib/pageWalk'
import {
  createRefsProgressPublisher,
  REFS_PROGRESS_FALLBACK_STEP,
  type RefsProgress
} from '../src/lib/refsBuildAnswer'
import { keepLocalPdfPathsAsync, localPdfPathsToCheck } from '../shared/librarySync'
import { clampNum, RIGHT_MIN, RIGHT_MAX, MID_MIN } from '../src/lib/panes'
import { MAX_CITATION_COUNTS_DOCS } from '../electron/main/citationCounts'
import { MAX_NEAR_WORDS } from '../src/lib/searchMatch'
import { MAX_PUSH_HIGHLIGHTS } from '../shared/ipcInputCaps'
import { DEFAULT_WORK_QUEUE_LIMIT } from '../shared/workQueueCeiling'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const pageWalk = read('src/lib/pageWalk.ts')
const continuous = read('src/lib/hooks/useContinuousPages.ts')
const paneWidths = read('src/lib/hooks/usePaneWidths.ts')
const refsBuild = read('src/lib/refsBuildAnswer.ts')
const fulltext = read('electron/main/fulltext.ts')
const marks = read('electron/main/ipc/marks.ts')
const filesSource = read('electron/main/ipc/files.ts')
const system = read('electron/main/ipc/system.ts')
const citationCounts = read('electron/main/citationCounts.ts')
const librarySync = read('shared/librarySync.ts')
const ftops = read('electron/main/ftops.ts')
const statusbar = read('src/styles/statusbar.css')
const treeActions = read('src/styles/tree-actions.css')
const overlays = read('src/styles/overlays.css')
const titlebar = read('src/styles/titlebar.css')
const stylesEntry = read('src/styles.css')
const base = read('src/styles/base.css')

function cssRule(css: string, selector: string): string {
  const from = css.indexOf(selector)
  expect(from, selector).toBeGreaterThanOrEqual(0)
  return css.slice(from, css.indexOf('}', from))
}

describe('page-count loop bounds are normalised before allocation', () => {
  const host = () => {
    const claimed = new Set<number>()
    const published: Record<number, number[]>[] = []
    return {
      claimed,
      published,
      api: {
        isDead: () => false,
        isClaimed: (n: number) => claimed.has(n),
        claim: (n: number) => claimed.add(n),
        release: (n: number) => claimed.delete(n),
        publish: (b: Record<number, number[]>) => published.push(b)
      }
    }
  }

  it('a non-finite page count is an empty walk, not an unbounded todo list', async () => {
    expect(pageWalk).toContain('const end = Number.isFinite(last) ? Math.floor(last) : 0')
    for (const last of [Infinity, NaN, Number.MAX_VALUE * 2]) {
      const h = host()
      const starts: number[] = []
      await createPageWalk<number>(h.api).walk(last, (n) => {
        starts.push(n)
        return Promise.resolve([n])
      })
      expect(starts).toHaveLength(0)
      expect(h.published).toHaveLength(0)
      expect(h.claimed.size).toBe(0)
    }
  })

  it('a fractional page count floors to the same pages a guarded lane rule sees', async () => {
    const h = host()
    const starts: number[] = []
    await createPageWalk<number>(h.api).walk(3.8, (n) => {
      starts.push(n)
      return Promise.resolve([n])
    })
    expect(starts).toEqual([1, 2, 3])
    expect(h.published).toHaveLength(1)
    expect(Object.keys(h.published[0]!)).toEqual(['1', '2', '3'])
  })

  it('the continuous-size hole list takes its bound from the named page rule', () => {
    const from = continuous.indexOf('const missing: number[] = []')
    expect(from).toBeGreaterThanOrEqual(0)
    const arm = continuous.slice(from - 600, from + 200)
    expect(arm).toContain('const last = walkPageCount(numPages)')
    expect(arm).not.toContain('Number.isFinite(numPages)')
    expect(arm).toContain('for (let n = 1; n <= last; n++) if (!sizes[n]) missing.push(n)')
    expect(continuous).toContain("import { walkPageCount } from '../../../shared/readingPage'")
  })

  it('the pane drag keeps its upper bound above the lower bound', () => {
    const width = 600
    const leftW = 240
    const raw = ((width - leftW - MID_MIN) / width) * 100
    expect(raw).toBeLessThan(RIGHT_MIN)
    const hi = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, raw))
    expect(hi).toBe(RIGHT_MIN)
    expect(clampNum(0, RIGHT_MIN, hi)).toBe(RIGHT_MIN)
    expect(paneWidths).toContain('const hi = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX,')
    expect(paneWidths).toContain('setRightPct(Math.round(clampNum(pct, RIGHT_MIN, hi) * 10) / 10)')
  })
})

describe('progress beats with an unknown total use a named fallback step', () => {
  it('the references publisher does not re-render on every 200 ms beat', () => {
    expect(REFS_PROGRESS_FALLBACK_STEP).toBe(25)
    expect(refsBuild).toContain('? progressEvery(afterTotal, steps)')
    expect(refsBuild).toContain(': REFS_PROGRESS_FALLBACK_STEP')
    const publisher = createRefsProgressPublisher()
    const beat = (done: number): RefsProgress => ({ done, total: 0 })
    expect(publisher.shouldPublish(beat(0))).toBe(true)
    expect(publisher.shouldPublish(beat(1))).toBe(true)
    for (let done = 2; done < REFS_PROGRESS_FALLBACK_STEP; done++) {
      expect(publisher.shouldPublish(beat(done)), `done=${done}`).toBe(false)
    }
    expect(publisher.shouldPublish(beat(REFS_PROGRESS_FALLBACK_STEP))).toBe(true)
  })

  it('a known total still retires the bar on its last beat', () => {
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: 0, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 1, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 2, total: 100 })).toBe(false)
    expect(publisher.shouldPublish({ done: 100, total: 100 })).toBe(true)
  })
})

describe('the full-text coverage pass and the start-up upload pool are bounded', () => {
  it('coverage words and the occurrence table share the near pass ceiling', () => {
    expect(fulltext).toContain('const MAX_COVERAGE_WORDS = MAX_NEAR_WORDS')
    expect(fulltext).toContain('const MAX_COVERAGE_OCCURRENCES = 20_000')
    expect(fulltext).toContain('coverageWords.slice(0, MAX_COVERAGE_WORDS)')
    expect(fulltext).toContain('docsWithAllWords(occurrences, coverage.length)')
    expect(fulltext.match(/occurrences\.length >= MAX_COVERAGE_OCCURRENCES/g)).toHaveLength(4)
    expect(MAX_NEAR_WORDS).toBe(8)
  })

  it('the inner push pool uses the renderer batch ceiling and the pass budget', () => {
    expect(MAX_PUSH_HIGHLIGHTS).toBe(200)
    expect(marks).toContain('MAX_PUSH_HIGHLIGHTS')
    const from = marks.lastIndexOf('parallelInOrder<')
    const pool = marks.slice(from, from + 900)
    expect(pool).toContain('candidates.slice(0, MAX_PUSH_HIGHLIGHTS)')
    expect(pool).toContain('if (budget.expired() || budget.stopped()) return null')
    expect(pool).toContain('const still = findAnnotation(item.id)')
  })

  it('the two identity-owned run sets refuse work at the shared queue ceiling', () => {
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBe(24)
    expect(filesSource).toContain('queueAtCeiling(activeRenameRuns.size, DEFAULT_WORK_QUEUE_LIMIT)')
    expect(filesSource).toContain("error: 'rename runs queue is full'")
    expect(system).toContain('queueAtCeiling(activeLeaveRuns.size, DEFAULT_WORK_QUEUE_LIMIT)')
    const from = system.indexOf('queueAtCeiling(activeLeaveRuns.size')
    const arm = system.slice(from, from + 400)
    expect(arm).toContain("say({ phase: 'done', done: 0, total: 0, bytes: 0 })")
    expect(arm).toContain('return { error:')
    expect(arm.indexOf('say(')).toBeLessThan(arm.indexOf('return { error:'))
  })

  it('the citation-count write door cannot outgrow the read door', () => {
    expect(MAX_CITATION_COUNTS_DOCS).toBe(20_000)
    expect(citationCounts).toContain('let docs = Object.keys(c.entries).length')
    expect(citationCounts).toContain('const known = Object.hasOwn(c.entries, docId)')
    expect(citationCounts).toContain('if (!known && docs >= MAX_CITATION_COUNTS_DOCS) continue')
    expect(citationCounts).toContain('if (!known) docs++')
  })
})

describe('non-finite numeric entries keep their existing answer', () => {
  it('NaN lanes still check every cached PDF path', async () => {
    type Row = { id: string; localPdf?: string | null }
    const previous: Row[] = [
      { id: 'a', localPdf: '/pdfs/a.pdf' },
      { id: 'b', localPdf: '/pdfs/b.pdf' }
    ]
    const docs: Row[] = [{ id: 'a' }, { id: 'b' }]
    expect(localPdfPathsToCheck(previous, docs)).toHaveLength(2)
    expect(librarySync).toContain("import { normalizedLaneLimit } from './workQueueCeiling'")
    expect(librarySync).toContain('const width = Math.min(normalizedLaneLimit(lanes), paths.length)')
    const asked: string[] = []
    await keepLocalPdfPathsAsync(previous, docs, async (p) => {
      asked.push(p)
      return true
    }, NaN)
    expect(asked.sort()).toEqual(['/pdfs/a.pdf', '/pdfs/b.pdf'])
    expect(docs[0]!.localPdf).toBe('/pdfs/a.pdf')
    expect(docs[1]!.localPdf).toBe('/pdfs/b.pdf')
  })

  it('an infinite lane count opens at most one promise per path', async () => {
    type Row = { id: string; localPdf?: string | null }
    const previous: Row[] = [{ id: 'a', localPdf: '/pdfs/a.pdf' }]
    const docs: Row[] = [{ id: 'a' }]
    expect(librarySync).toContain('const width = Math.min(normalizedLaneLimit(lanes), paths.length)')
    await keepLocalPdfPathsAsync(previous, docs, async () => true, Infinity)
    expect(docs[0]!.localPdf).toBe('/pdfs/a.pdf')
  })

  it('an unusable diagnostic env cap means no cap, not an empty corpus', () => {
    expect(ftops).toContain('function ftEnvLimit(): number')
    expect(ftops).toContain('return Number.isFinite(n) ? n : 0')
    expect(ftops.match(/return ftDocsPlan\(all, ftEnvLimit\(\)\)/g)).toHaveLength(2)
    expect(ftops).not.toContain('ftDocsPlan(all, Number(process.env.MENDELEY_FT_LIMIT)')
  })
})

describe('state edges and the narrow panes keep their indicators', () => {
  it('the focus ring no longer erases the status line inset edge', () => {
    expect(stylesEntry.indexOf("@import './styles/statusbar.css'")).toBeGreaterThan(
      stylesEntry.indexOf("@import './styles/base.css'")
    )
    expect(base).toContain('[tabindex]:focus-visible:not(.splitter):not(.pdf-pane)')
    const rule = cssRule(statusbar, '.status-line[tabindex]:focus-visible')
    expect(rule).toContain('inset 2px 0 0 currentColor')
    expect(rule).toContain('0 0 0 2px var(--focus-ring)')
  })

  it('the duplicate head wraps so the count and the warning stay visible', () => {
    expect(cssRule(treeActions, '.dupe-head {')).toContain('flex-wrap: wrap')
  })

  it('the keyboard focus wash re-points the same small ink as hover', () => {
    const from = treeActions.lastIndexOf('.dupe-group .trash-row:hover,')
    const rule = treeActions.slice(from, treeActions.indexOf('}', from))
    expect(rule).toContain('.dupe-group .trash-row:focus-within')
    expect(rule).toContain('.trash-list .trash-row:focus-within')
    expect(rule).toContain('--fg-dim: var(--fg)')
    expect(rule).toContain('--accent-text: var(--fg)')
  })

  it('the column-picker footer wraps instead of breaking English labels in half', () => {
    expect(cssRule(overlays, '.col-picker-foot {')).toContain('flex-wrap: wrap')
  })

  it('the close button gets the same press receipt as its siblings', () => {
    const rule = cssRule(titlebar, 'html.custom-title-bar .window-button.close:active')
    expect(rule).toContain('background: var(--btn-active)')
    expect(rule).toContain('color: var(--fg)')
    expect(titlebar.indexOf('html.custom-title-bar .window-button.close:active')).toBeGreaterThan(
      titlebar.indexOf('html.custom-title-bar .window-button.close:hover')
    )
  })
})
