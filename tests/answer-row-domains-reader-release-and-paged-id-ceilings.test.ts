/**
 * A forty-ninth pass: the answer leaves the network and meets the same
 * domains its siblings already use. Cloud rows are shape-checked before they
 * are merged into library.json, intermediate paged ids stop at the id
 * ceiling, the protocol body releases its reader lock and caps its reason
 * phrase, the full-text plan uses one injected-room rule with an early exit,
 * and the last hand-built diagnostic sample uses the shared one-line cap.
 * Pure rules plus source-shape guards: no browser, no Electron, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { FAILURE } from '../shared/failures'
import {
  isCloudAnswerAllowed,
  MAX_CLOUD_ANSWER_TOTAL_TEXT,
  MAX_CLOUD_BODY_ARRAY,
  MAX_CLOUD_BODY_KEYS,
  MAX_CLOUD_BODY_STRING,
  MAX_CLOUD_ID_LENGTH,
  MAX_DIALOG_TEXT,
  CLOUD_INPUT_REFUSED
} from '../shared/ipcInputCaps'
import { collectPaged } from '../shared/paged'
import { ftDocsPlan } from '../shared/ftDocsPlan'
import { MAX_PDF_LISTING_ENTRIES } from '../shared/readBudget'
import { boundedSkipSampleName, MAX_SKIP_SAMPLE_ROWS } from '../shared/skipSample'
import { MAX_IPC_ERROR_TEXT } from '../shared/errorAnswer'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, localPdf?: string): Doc =>
  ({ id, title: id, localPdf } as Doc)

describe('a cloud answer answers to the PATCH body door before it is persisted', () => {
  it('an ordinary document or folder row is accepted unchanged', () => {
    expect(isCloudAnswerAllowed({ id: 'd1', title: 'A paper', year: 2024 })).toBe(true)
    expect(isCloudAnswerAllowed({ id: 'f1', name: 'Reading', parent_id: null })).toBe(true)
    expect(isCloudAnswerAllowed({
      id: 'd2',
      authors: [{ first_name: 'A', last_name: 'B' }],
      identifiers: { doi: '10.1000/abc' }
    })).toBe(true)
  })

  it('refuses the shapes the request-side door would refuse', () => {
    expect(isCloudAnswerAllowed(null)).toBe(false)
    expect(isCloudAnswerAllowed([])).toBe(false)
    expect(isCloudAnswerAllowed('a row')).toBe(false)
    expect(isCloudAnswerAllowed({ n: Number.NaN })).toBe(false)
    expect(isCloudAnswerAllowed({ n: Infinity })).toBe(false)
    expect(isCloudAnswerAllowed({ nested: { f: () => undefined } })).toBe(false)
    const manyKeys: Record<string, number> = {}
    for (let i = 0; i < MAX_CLOUD_BODY_KEYS + 1; i++) manyKeys['k' + i] = i
    expect(isCloudAnswerAllowed(manyKeys)).toBe(false)
    expect(isCloudAnswerAllowed({ tags: new Array(MAX_CLOUD_BODY_ARRAY + 1).fill('t') })).toBe(false)
    expect(isCloudAnswerAllowed({ abstract: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) })).toBe(false)
    expect(isCloudAnswerAllowed(JSON.parse('{"__proto__":{"polluted":true}}'))).toBe(false)
  })

  it('a whole row is bounded in total text, not only per field', () => {
    const half = 'x'.repeat(Math.floor(MAX_CLOUD_ANSWER_TOTAL_TEXT / 2))
    expect(isCloudAnswerAllowed({ a: half })).toBe(true)
    expect(isCloudAnswerAllowed({ a: half, b: half })).toBe(true)
    expect(isCloudAnswerAllowed({ a: half, b: half, c: 'z' })).toBe(false)
    expect(MAX_CLOUD_ANSWER_TOTAL_TEXT).toBeLessThan(MAX_CLOUD_BODY_STRING * 4)
  })

  it('the six answer sites use the same helper and the input doors stay at 13', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('function acceptCloudAnswer<T>(answer: T): T')
    expect(docs).toContain('if (!isCloudAnswerAllowed(answer)) throw new Error(CLOUD_INPUT_REFUSED)')
    for (const call of [
      'c.patchDocument(id, body)',
      'c.restoreDocument(id)',
      'c.patchFolder(id, body)',
      'c.createFolder(name)',
      'c.createDocument(body)',
      'c.createDocumentFromFile(name, buf)',
      'c.patchDocument(created.id, patch)'
    ]) {
      expect(docs).toContain('acceptCloudAnswer(await ' + call + ')')
    }
    expect((docs.match(/acceptCloudAnswer\(await /g) ?? [])).toHaveLength(7)
    expect((docs.match(/assertCloudInput\(/g) ?? [])).toHaveLength(13)
    expect(docs).toContain('const row = patchedRow(found, updated)')
    const caps = read('shared/ipcInputCaps.ts')
    expect(caps).toContain('export function isCloudAnswerAllowed(answer: unknown): boolean')
    expect(caps).toContain('return isCloudPatchAllowed(answer, MAX_CLOUD_ANSWER_TOTAL_TEXT)')
  })
})

describe('an intermediate paged id is an answer with the marker ceiling', () => {
  it('drops an overlong row instead of copying it into the library answer', async () => {
    const long = 'm'.repeat(MAX_CLOUD_ID_LENGTH + 1)
    const rows = await collectPaged<{ id: string }>(async () => [
      { id: 'a' }, { id: long }, { id: 'b' }
    ], 3, 2)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('keeps no-id rows and the duplicate-page stop on the same rules', async () => {
    let page = 0
    const rows = await collectPaged<{ id?: string }>(async () => ++page === 1
      ? [{ id: 'a' }, {}, { id: 'b' }]
      : [], 3, 2)
    expect(rows).toHaveLength(3)
    expect(rows[1]).toEqual({})
    let pages = 0
    const again = await collectPaged<{ id: string }>(async () => {
      pages++
      return [{ id: 'a' }]
    }, 2, 5)
    expect(again).toEqual([{ id: 'a' }])
    expect(pages).toBe(1)
  })

  it('a short marker still drives the next page after a bad row was dropped', async () => {
    const long = 'm'.repeat(MAX_CLOUD_ID_LENGTH + 1)
    let page = 0
    const markers: (string | undefined)[] = []
    const rows = await collectPaged<{ id: string }>(async (marker) => {
      markers.push(marker)
      return ++page === 1
        ? [{ id: 'a' }, { id: long }, { id: 'b' }]
        : [{ id: 'c' }]
    }, 3, 3)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(markers).toEqual([undefined, 'b'])
  })

  it('the rule sits inside the filter and the marker gate keeps its order', () => {
    const src = read('shared/paged.ts')
    expect(src).toContain('const fresh = rows.filter((r) => rowIdAllowed(r) && (!r.id || !seen.has(r.id)))')
    expect(src).toContain('const newIds = fresh.filter((r) => !!r.id && !seen.has(r.id)).length')
    expect(src.indexOf('const rowIdAllowed')).toBeLessThan(src.indexOf('const newIds'))
    expect(src.indexOf('if (!isWithinLength(next, MAX_CLOUD_ID_LENGTH)) break'))
      .toBeLessThan(src.indexOf('marker = next'))
  })
})

describe('the full-text plan normalises its injected room before walking', () => {
  it('keeps the deliberate answers for zero, negative and NaN limits', () => {
    const rows = [doc('a', 'a.pdf'), doc('b'), doc('c', 'c.pdf')]
    expect(ftDocsPlan(rows, 0)).toBe(rows)
    expect(ftDocsPlan(rows, -1)).toBe(rows)
    expect(ftDocsPlan(rows, Number.NaN)).toEqual([])
    expect(ftDocsPlan(rows, 1)).toEqual([rows[0]])
    expect(ftDocsPlan(rows, 2).map((d) => d.id)).toEqual(['a', 'c'])
    expect(ftDocsPlan(rows, 2.9).map((d) => d.id)).toEqual(['a', 'c'])
  })

  it('clamps an absurd finite limit and stops as soon as the room is full', () => {
    const rows = Array.from({ length: 40 }, (_, i) => doc('d' + i, 'd' + i + '.pdf'))
    expect(ftDocsPlan(rows, 1e9)).toHaveLength(40)
    expect(ftDocsPlan(rows, 7)).toHaveLength(7)
    expect(ftDocsPlan(rows, 1e9).map((d) => d.id)).toEqual(rows.map((d) => d.id))
    expect(MAX_PDF_LISTING_ENTRIES).toBeGreaterThanOrEqual(40)
  })

  it('uses the shared normaliser and no longer allocates the filtered table', () => {
    const src = read('shared/ftDocsPlan.ts')
    expect(src).toContain("import { normalizedInjectedRoom } from './workQueueCeiling'")
    expect(src).toContain('normalizedInjectedRoom(limit, 0, MAX_PDF_LISTING_ENTRIES, 0)')
    expect(src).toContain('if (room <= 0) return []')
    expect(src).toContain('out.length < room')
    expect(src).not.toContain('all.filter((d) => d.localPdf).slice(0, room)')
    expect(MAX_PDF_LISTING_ENTRIES).toBeGreaterThan(100)
  })
})

describe('the protocol body releases its lock and caps its reason phrase', () => {
  it('the deadline release also releases the reader exactly once', () => {
    const src = read('electron/main/index.ts')
    expect(src).toContain('let releaseReader: (() => void) | null = null')
    expect(src).toContain('try { reader.releaseLock() } catch (e) {')
    expect(src).toContain('ignoreFailure(FAILURE.pdfServeReaderRelease, e)')
    expect(src).toContain('releaseReader?.()')
    expect(src).toContain('releaseReader = null')
    expect(src.indexOf('releaseReader?.()')).toBeGreaterThan(src.indexOf('clearTimeout(deadline)'))
    expect(src).toContain('if (!streaming) release()')
  })

  it('the HTTP reason phrase answers to the one IPC text cap', () => {
    const src = read('electron/main/index.ts')
    expect(src).toContain('statusText: served.statusText.slice(0, MAX_IPC_ERROR_TEXT)')
    expect(src).toContain("import { MAX_IPC_ERROR_TEXT } from '../../shared/errorAnswer'")
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
    expect(new Set(Object.values(FAILURE)).size).toBe(Object.values(FAILURE).length)
    expect(Object.values(FAILURE)).toContain(FAILURE.pdfServeReaderRelease)
  })
})

describe('the last hand-built diagnostic sample uses the shared one-line cap', () => {
  it('a quoted subject is never longer than a dialog-sized string', () => {
    expect(boundedSkipSampleName('x'.repeat(MAX_DIALOG_TEXT + 20))).toHaveLength(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(undefined)).toBe('')
    expect(MAX_SKIP_SAMPLE_ROWS).toBe(30)
  })

  it('the marks sample still keeps its honest count and 30-row cap', () => {
    const src = read('electron/main/ipc/marks.ts')
    expect(src).toContain("import { boundedSkipSampleName } from '../../../shared/skipSample'")
    expect(src).toContain('if (out.skipped.length < MAX_MARKS_SKIPPED) out.skipped.push(boundedSkipSampleName(entry))')
    expect(src).toContain('out.skippedTotal++')
    expect(src).toContain('skippedTotal: 0')
  })
})
