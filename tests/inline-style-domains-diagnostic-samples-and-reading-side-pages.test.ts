/**
 * A sixty-fifth pass: one normalisation rule reaches the last inline-style
 * exits, the diagnostic samples and the read-side page table. Pure rules,
 * injected timing records and source guards: no browser, no Electron window,
 * no real library file, no real network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: () => {} }
}))

import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import { MAX_READING_PAGE, normalizeReadingPage } from '../shared/readingPage'
import { boundedSkipSampleName } from '../shared/skipSample'
import { formatFileNames, IMPORT_NAMES_SHOWN } from '../src/lib/importPdfBatch'
import {
  MAX_RESULT_CARD_CSS_PX,
  MAX_VIRTUAL_TOTAL_CSS_PX,
  boundedVirtualCssPx,
  resultCardStyle,
  virtualTotalCssPx
} from '../src/lib/listRowFacts'
import { annotationDotColor, DEFAULT_HIGHLIGHT_COLOR } from '../src/lib/pdfgeom'
import { summariseIpcTimings, type IpcTimingRecord } from '../electron/main/ipc/timing'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const table = () => read('src/components/DocTable.tsx')
const results = () => read('src/components/SearchResults.tsx')
const notes = () => read('src/components/NotesView.tsx')
const facts = () => read('src/lib/listRowFacts.ts')
const batch = () => read('src/lib/importPdfBatch.ts')
const store = () => read('electron/main/store.ts')
const timing = () => read('electron/main/ipc/timing.ts')

function record(channel: string, syncMs: number): IpcTimingRecord {
  return { channel, syncMs, totalMs: syncMs, settled: 'sync' }
}

describe('the annotation colour dot reads one CSS-safe domain', () => {
  it('keeps a plain six-digit hex and rejects every other external string', () => {
    expect(annotationDotColor('#ffcc00')).toBe('#ffcc00')
    expect(annotationDotColor(undefined)).toBe(DEFAULT_HIGHLIGHT_COLOR)
    for (const bad of ['red', 'url(https://example.test/a.png)', '#fff', '#gggggg', '']) {
      expect(annotationDotColor(bad)).toBe(DEFAULT_HIGHLIGHT_COLOR)
    }
  })

  it('the notes row uses the same dot rule as the reader outline', () => {
    expect(notes()).toContain('style={{ background: annotationDotColor(a.color) }}')
    expect(notes()).not.toContain('style={{ background: a.color }}')
    expect(notes()).toContain("import { annotationDotColor } from '../lib/pdfgeom'")
    expect(read('src/components/PdfViewer.tsx'))
      .toContain('style={{ background: annotationDotColor(a.color) }}')
  })
})

describe('one pixel domain answers every virtualiser offset', () => {
  it('a bad measurement collapses to zero rather than inventing a row', () => {
    expect(MAX_RESULT_CARD_CSS_PX).toBe(1_000_000)
    for (const bad of [NaN, Infinity, -Infinity, 1e308, MAX_RESULT_CARD_CSS_PX + 1]) {
      expect(boundedVirtualCssPx(bad, true)).toBe(0)
      expect(boundedVirtualCssPx(bad, false)).toBe(0)
    }
    expect(boundedVirtualCssPx(-10, true)).toBe(0)
    expect(boundedVirtualCssPx(-10, false)).toBe(-10)
    expect(boundedVirtualCssPx(48.5, true)).toBe(48.5)
  })

  it('the result card still answers the exact shape its row expects', () => {
    expect(resultCardStyle(76, 152)).toEqual({
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height: 76,
      transform: 'translateY(152px)'
    })
    expect(resultCardStyle(NaN, Infinity)).toMatchObject({
      height: 0,
      transform: 'translateY(0px)'
    })
    expect(facts()).toContain('height: boundedVirtualCssPx(size, true)')
    expect(facts()).toContain('transform: `translateY(${boundedVirtualCssPx(start, false)}px)`')
  })

  it('the container has its own sum ceiling, not the single-row one', () => {
    expect(MAX_VIRTUAL_TOTAL_CSS_PX).toBe(33_000_000)
    expect(MAX_VIRTUAL_TOTAL_CSS_PX).toBeGreaterThan(MAX_RESULT_CARD_CSS_PX)
    expect(virtualTotalCssPx(800_000)).toBe(800_000)
    expect(virtualTotalCssPx(1e308)).toBe(MAX_VIRTUAL_TOTAL_CSS_PX)
    for (const bad of [NaN, Infinity, -Infinity, 0, -1]) {
      expect(virtualTotalCssPx(bad)).toBe(0)
    }
  })

  it('the catalogue row, drop marker and rowgroup all ask the shared rules', () => {
    const src = table()
    expect(src).toContain('height: boundedVirtualCssPx(size, true)')
    expect(src).toContain('transform: `translateY(${boundedVirtualCssPx(start, false)}px)`')
    expect(src).toContain('style={{ left: boundedVirtualCssPx(dropX, false) }}')
    expect(src).toContain('height: virtualTotalCssPx(v.getTotalSize())')
    expect(src).not.toContain('height: v.getTotalSize()')
    expect(src).not.toContain('style={{ left: dropX }}')
    expect(src).toContain('gridTemplateColumns: COLS')
  })

  it('the result-card rowgroup asks the same total-size rule', () => {
    expect(results()).toContain('height: virtualTotalCssPx(v.getTotalSize())')
    expect(results()).toContain('style={resultCardStyle(size, start)}')
  })
})

describe('a bounded sample also bounds the name it quotes', () => {
  it('long document titles cannot turn a three-name sample into a long banner', () => {
    const long = 'T'.repeat(MAX_DIALOG_TEXT + 4000)
    const names = [long, long, long, ...Array.from({ length: 100 }, (_, n) => `p${n}.pdf`)]
    const sample = formatFileNames(names)
    expect(sample.length).toBeLessThan(3 * MAX_DIALOG_TEXT + 20)
    expect(sample).toContain('… +100')
    expect(sample.split('、')[0]).toHaveLength(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(long)).toHaveLength(MAX_DIALOG_TEXT)
  })

  it('short names keep the exact legacy answer and the whole count', () => {
    expect(formatFileNames(['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']))
      .toBe('a.pdf、b.pdf、c.pdf… +1')
    expect(formatFileNames(['a', 'b', 'c', 'd', 'e'], 2)).toBe('a、b… +3')
    expect(formatFileNames([])).toBe('')
    expect(IMPORT_NAMES_SHOWN).toBe(3)
  })

  it('the pure rule reads the shared diagnostic-sample cap', () => {
    expect(batch()).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    expect(batch()).toContain('names.slice(0, shown).map(boundedSkipSampleName).join')
  })
})

describe('the reading table answers the write door\'s page domain', () => {
  it('normalizeReadingPage clamps a finite astronomical page', () => {
    expect(normalizeReadingPage(17.9)).toBe(17)
    expect(normalizeReadingPage(1e9)).toBe(MAX_READING_PAGE)
    expect(normalizeReadingPage(MAX_READING_PAGE + 1)).toBe(MAX_READING_PAGE)
    expect(normalizeReadingPage(NaN)).toBe(1)
  })

  it('the read side reuses the already imported rule and keeps dropping bad rows', () => {
    const src = store()
    expect(src).toContain('if (Number.isFinite(n) && n >= 1) out[k] = normalizeReadingPage(n)')
    expect(src).toContain('for (const k of Object.keys(raw))')
    expect(src.indexOf('if (++seen > MAX_LOCAL_READING_ROWS)'))
      .toBeLessThan(src.indexOf('out[k] = normalizeReadingPage(n)'))
    expect(src).toContain('const next = normalizeReadingPage(page)')
  })
})

describe('the fifth diagnostic exit is bounded too', () => {
  it('an injected measurement cannot leave a non-finite slowest row', () => {
    const s = summariseIpcTimings([
      record('a', 12),
      record('b', NaN),
      record('c', 1e308),
      record('d', Infinity),
      record('e', 7)
    ])
    expect(s.calls).toBe(5)
    expect(s.slowest.length).toBeGreaterThan(0)
    for (const r of s.slowest) {
      expect(Number.isFinite(r.syncMs)).toBe(true)
      expect(r.syncMs).toBeGreaterThanOrEqual(0)
      expect(r.syncMs).toBeLessThanOrEqual(600_000)
    }
  })

  it('the sample stays descending and preserves a legal first row', () => {
    const s = summariseIpcTimings([record('a', 12), record('b', 5), record('c', 9)])
    expect(s.slowest).toEqual([
      { channel: 'a', syncMs: 12, settled: 'sync' },
      { channel: 'c', syncMs: 9, settled: 'sync' },
      { channel: 'b', syncMs: 5, settled: 'sync' }
    ])
  })

  it('the ordered-insertion rule and the accumulator door stay untouched', () => {
    const src = timing()
    expect(src).toContain('const slowest = slowestIpc(list, 8)')
    expect(src).toContain('slowest: boundedSlowest')
    expect(src).toContain('const ms = Number.isFinite(r.syncMs) && r.syncMs >= 0 && r.syncMs <= MAX_TIMING_SYNC_MS')
    expect(src.indexOf('const ms = Number.isFinite(r.syncMs)'))
      .toBeLessThan(src.indexOf('blockedMs += ms'))
    expect(src).toContain('function boundedTimingSyncMs(value: number): number')
  })
})
