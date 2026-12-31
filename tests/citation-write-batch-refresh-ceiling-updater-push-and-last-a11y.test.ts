/**
 * The last four gaps that had a rule already, but not at the place that paid
 * for it.
 *
 * A six-thousand-paper citation refresh wrote its whole local table once per
 * paper, and the invoke the press awaited had no clock at all. The download
 * percent had a receiving-end ceiling but no sending-end one. The remaining
 * UI gaps were all of the same family: a sentence that could change without
 * being announced, a shortcut a handler answered without the sheet saying
 * so, and a long path that could push a status strip out of the window.
 *
 * Every answer here is pure or a source-string check, matching the other
 * guard suites in tests/. No Electron window and no browser.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CITATION_WRITE_BATCH_SIZE,
  createCitationCountWriteBatch
} from '../src/lib/citationCountBatch'
import { citationRefreshBudgetMs } from '../src/lib/citationRefreshBudget'
import {
  CITATION_REFRESH_MAX_TIMEOUT_MS,
  CITATION_REFRESH_MIN_TIMEOUT_MS,
  BATCH_ITEM_TIMEOUT_MS
} from '../src/lib/timing'
import { CITATION_REFRESH_LANES, CITATION_REFRESH_MAX_DOCUMENTS } from '../shared/citationRefreshPlan'
import { updateStateShouldPublish, UPDATE_PERCENT_STEP } from '../src/lib/updateStatePush'
import { createRunProgressPublisher } from '../src/lib/runProgressPush'
import { SHORTCUTS, SHORTCUT_ACCESSIBLE_KEYS, shortcutRows } from '../src/lib/shortcutHelp'
import { translatedKeys, makeTranslator } from '../src/lib/i18n'
import { FAILURE } from '../shared/failures'
import type { CitationCountEntry, UpdateState } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const entry = (count: number): CitationCountEntry => ({
  count,
  source: 'crossref',
  doi: '10.1038/nature14539',
  fetchedAt: '2026-12-21T01:00:00.000Z'
})

describe('one destination write per batch, in arrival order', () => {
  it('drains exactly at the boundary and once more for the remainder', async () => {
    const drained: string[][] = []
    const batch = createCitationCountWriteBatch(async (rows) => {
      drained.push(rows.map((r) => r.docId))
    })
    for (let i = 0; i < CITATION_WRITE_BATCH_SIZE * 2 + 3; i++) {
      await batch.add(`doc-${i}`, [entry(i)])
    }
    expect(batch.drains()).toBe(2)
    expect(drained.map((r) => r.length)).toEqual([CITATION_WRITE_BATCH_SIZE, CITATION_WRITE_BATCH_SIZE])
    await batch.flush()
    expect(drained.map((r) => r.length)).toEqual([
      CITATION_WRITE_BATCH_SIZE, CITATION_WRITE_BATCH_SIZE, 3
    ])
    expect(drained.flat().length).toBe(CITATION_WRITE_BATCH_SIZE * 2 + 3)
    expect(drained.flat()).toEqual(
      Array.from({ length: CITATION_WRITE_BATCH_SIZE * 2 + 3 }, (_, i) => `doc-${i}`)
    )
    expect(batch.drains()).toBe(3)
    await batch.flush()
    expect(batch.drains()).toBe(3)
  })

  it('ignores an empty answer and keeps the row contents that were handed over', async () => {
    const drained: (readonly { docId: string; entries: readonly CitationCountEntry[] }[])[] = []
    const batch = createCitationCountWriteBatch(async (rows) => { drained.push(rows) }, 2)
    await batch.add('doc-1', [])
    expect(batch.drains()).toBe(0)
    await batch.add('doc-1', [entry(7)])
    await batch.add('doc-2', [entry(8)])
    expect(drained[0][0].entries[0].count).toBe(7)
    expect(drained[0][0].docId).toBe('doc-1')
    expect(drained[0][1].docId).toBe('doc-2')
  })

  it('chains overlapping drains so two lanes cannot interleave transforms', async () => {
    let inFlight = 0
    let peak = 0
    const order: string[] = []
    const batch = createCitationCountWriteBatch(async (rows) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await Promise.resolve()
      order.push(rows.map((r) => r.docId).join('+'))
      inFlight -= 1
    }, 2)
    const adds = Array.from({ length: 10 }, (_, i) => batch.add(`doc-${i}`, [entry(i)]))
    await Promise.all(adds)
    await batch.flush()
    expect(peak).toBe(1)
    expect(order).toEqual([
      'doc-0+doc-1', 'doc-2+doc-3', 'doc-4+doc-5', 'doc-6+doc-7', 'doc-8+doc-9'
    ])
  })

  it('a failed drain is reported by its caller without stranding later rows', async () => {
    const drained: string[][] = []
    let first = true
    const batch = createCitationCountWriteBatch(async (rows) => {
      if (first) { first = false; throw new Error('disk is gone') }
      drained.push(rows.map((r) => r.docId))
    }, 2)
    await batch.add('doc-1', [entry(1)])
    await batch.add('doc-2', [entry(2)])
    await batch.add('doc-3', [entry(3)])
    await batch.flush()
    expect(drained).toEqual([['doc-3']])
    expect(batch.drains()).toBe(2)
  })

  it('a broken size is not an unbounded batch', async () => {
    const drained: string[][] = []
    const batch = createCitationCountWriteBatch(
      async (rows) => { drained.push(rows.map((r) => r.docId)) }, Number.NaN
    )
    for (let i = 0; i < CITATION_WRITE_BATCH_SIZE; i++) await batch.add(`doc-${i}`, [entry(i)])
    expect(batch.drains()).toBe(1)
    expect(drained[0]).toHaveLength(CITATION_WRITE_BATCH_SIZE)
  })
})

describe('the refresh invoke has a definite end', () => {
  it('follows the waves with a floor and an absolute cap', () => {
    expect(citationRefreshBudgetMs(0)).toBe(CITATION_REFRESH_MIN_TIMEOUT_MS)
    expect(citationRefreshBudgetMs(1)).toBe(CITATION_REFRESH_MIN_TIMEOUT_MS)
    expect(citationRefreshBudgetMs(CITATION_REFRESH_LANES * 4))
      .toBe(4 * BATCH_ITEM_TIMEOUT_MS)
    expect(citationRefreshBudgetMs(CITATION_REFRESH_MAX_DOCUMENTS))
      .toBe(CITATION_REFRESH_MAX_TIMEOUT_MS)
    expect(citationRefreshBudgetMs(Number.POSITIVE_INFINITY))
      .toBe(CITATION_REFRESH_MIN_TIMEOUT_MS)
  })

  it('is monotone, finite and never below the floor', () => {
    let previous = 0
    for (const n of [0, 1, 3, 4, 30, 300, 3000, 6000, 60000]) {
      const ms = citationRefreshBudgetMs(n)
      expect(Number.isFinite(ms)).toBe(true)
      expect(ms).toBeGreaterThanOrEqual(CITATION_REFRESH_MIN_TIMEOUT_MS)
      expect(ms).toBeLessThanOrEqual(CITATION_REFRESH_MAX_TIMEOUT_MS)
      expect(ms).toBeGreaterThanOrEqual(previous)
      previous = ms
    }
  })
})

describe('the sending end owns the same percent step', () => {
  it('one hundred and one chunks become twenty-one pushes', () => {
    const sent: UpdateState[] = []
    let last: UpdateState | null = null
    for (let p = 0; p <= 100; p++) {
      const next: UpdateState = { phase: 'downloading', percent: p, current: '0.1.150' }
      if (updateStateShouldPublish(last, next)) { sent.push(next); last = next }
    }
    expect(sent).toHaveLength(100 / UPDATE_PERCENT_STEP + 1)
    expect(sent[0].percent).toBe(0)
    expect(sent.at(-1)?.percent).toBe(100)
    expect(sent[1].percent).toBe(UPDATE_PERCENT_STEP)
  })

  it('a phase change, a new version and the terminal state are never quantised away', () => {
    const previous: UpdateState = { phase: 'downloading', percent: 8, current: '0.1.150' }
    expect(updateStateShouldPublish(previous, { ...previous, phase: 'downloaded' })).toBe(true)
    expect(updateStateShouldPublish(previous, { ...previous, version: '0.1.151' })).toBe(true)
    expect(updateStateShouldPublish(previous, { ...previous, percent: 9 })).toBe(false)
    expect(updateStateShouldPublish(previous, { ...previous, percent: 100 })).toBe(true)
    expect(updateStateShouldPublish(previous, { ...previous, percent: 3 })).toBe(true)
  })
})

describe('the last progress subscription answers the same way as its siblings', () => {
  it('a duplicate beat and a quantised beat do not reach state', () => {
    const publisher = createRunProgressPublisher()
    const writes: number[] = []
    for (const done of [1, 1, 2, 3, 20, 20, 21, 100]) {
      if (publisher.shouldPublish({ done, total: 100 })) writes.push(done)
    }
    expect(writes).toEqual([1, 20, 100])
    publisher.reset()
    expect(publisher.shouldPublish({ done: 1, total: 100 })).toBe(true)
  })
})

describe('the shortcuts the handlers answer are the ones the sheet names', () => {
  it('the find box owns Enter and Shift+Enter in both notations', () => {
    const column = SHORTCUTS.map(([key]) => key)
    expect(column).toContain('Enter / Shift + Enter')
    const row = SHORTCUTS.find(([key]) => key === 'Enter / Shift + Enter')
    expect(row?.[1]).toBe('阅读时在查找匹配间前后移动')
    expect(translatedKeys()).toContain('阅读时在查找匹配间前后移动')
    expect(shortcutRows(makeTranslator('en')).find(([key]) => key === 'Enter / Shift + Enter')?.[1])
      .toBe('While reading, move between find matches')
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFind).toContain('Enter Shift+Enter')
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain('findWalkDelta({')
    expect(find).toContain('key: e.key')
    expect(find).toContain('e.shiftKey')
    expect(read('src/lib/compositionKey.ts')).toContain("e.key === 'Enter' && e.targetIsFindInput")
  })
})

describe('every wiring point is pinned', () => {
  it('the refresh coalesces writes and publishes its last beat after the drain', () => {
    const refresh = read('electron/main/citationRefresh.ts')
    expect(refresh).toContain('createCitationCountWriteBatch(')
    expect(refresh).toContain('recordCitationCountsBatch(rows)')
    expect(refresh).toContain('await writeBatch.flush()')
    expect(refresh).toContain('if (result.done < result.total) publish()')
    expect(refresh).toContain('if (result.done > 0) publish()')
    expect(refresh).not.toContain('await recordCitationCounts(')
    const counts = read('electron/main/citationCounts.ts')
    expect(counts).toContain('export async function recordCitationCountsBatch(')
    expect(counts).toContain('recordCitationCountsBatch([{ docId, entries }])')
    expect(counts).toContain('const news = changedCitationSlots(row, slots)')
  })

  it('the press has a ceiling, a cancel and a receiving-end publisher', () => {
    const app = read('src/lib/hooks/useCitationRefresh.ts')
    expect(app).toContain('citationRefreshBudgetMs(lib?.docs?.length ?? 0)')
    expect(app).toContain('citationProgress.current.shouldPublish(progress)')
    expect(app).toContain('citationProgress.current.reset()')
    expect(app).toContain('runBoundCancel(() => window.api.stopCitationRefresh()')
    expect(app).toContain('FAILURE.citationRefreshStopAfterTimeout')
    expect(FAILURE.citationRefreshStopAfterTimeout)
      .toBe('citation-count stop after a lost channel was not delivered')
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("'citationRefreshStopAfterTimeout'")
    expect(smoke).toContain('ignores.length === 27 && reports.length === 7')
  })

  it('the updater asks the pure rule before crossing the process boundary', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater).toContain("import { updateStateShouldPublish } from '../../src/lib/updateStatePush'")
    expect(updater).toContain('updateStateShouldPublish(currentState, next)')
    expect(updater).toContain('if (isQuietCycle()) return')
  })

  it('the clipped status strip keeps the whole sentence for readers', () => {
    const css = read('src/styles/first-run.css')
    const base = css.slice(css.indexOf('.pdf-msg {'), css.indexOf('.pdf-msg[tabindex] {'))
    expect(base).toContain('text-overflow: ellipsis')
    expect(base).toContain('white-space: nowrap')
    expect(base).not.toContain('cursor: pointer')
    expect(css.slice(css.indexOf('.pdf-msg.paint-fail {'), css.indexOf('.ann-box {')))
      .toContain('white-space: normal')
    expect(css).toContain('.pdf-msg.import-error {')
    expect(css.slice(css.indexOf('.pdf-msg.import-error {'), css.indexOf('.import-retry {')))
      .toContain('white-space: normal')
    const viewer = read('src/components/PdfViewer.tsx')
    expect((viewer.match(/title=\{msg\}/g) ?? [])).toHaveLength(2)
    expect(readAppSource(read)).toContain('role="status" title={batchMsg}')
  })

  it('the two changing empty states and the three keyboard controls are named', () => {
    expect(read('src/components/TrashView.tsx')).toContain('<div className="empty" role="status">')
    expect(readAppSource(read)).toContain('<div className="empty" role="status">')
    expect(read('src/components/DocTable.tsx'))
      .toContain("aria-keyshortcuts={c.sort ? 'Enter Space' : undefined}")
    expect(read('src/components/PdfViewer.tsx')).toContain('aria-keyshortcuts="Enter Escape"')
    expect(read('src/components/Settings.tsx')).toContain('aria-keyshortcuts="Enter Escape"')
    const settings = read('src/styles/settings.css')
    expect(settings).toContain('row-gap: 4px')
    expect(settings.slice(settings.indexOf('.shortcut-row kbd {'), settings.indexOf('.shortcut-row span {')))
      .toContain('padding: 4px 8px')
  })

  it('the new pure modules are in the Node whitelist and the smoke has a criterion', () => {
    const whitelist = read('tsconfig.node.json')
    expect(whitelist).toContain('"src/lib/citationCountBatch.ts"')
    expect(whitelist).toContain('"src/lib/citationRefreshBudget.ts"')
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('drained.length === 4')
    expect(smoke).toContain('states.length === 21')
  })

  it('HANDOFF records the four decisions', () => {
    const handoff = read('HANDOFF.md')
    for (const key of [
      '六千篇补查不再写六千次整表',
      '最后一个无钟长 invoke 与补查进度接收门',
      '发送端也认得五点步',
      '状态行的省略号只是版式，机读快捷键与空态收尾'
    ]) expect(handoff, key).toContain(key)
  })
})
