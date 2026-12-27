/**
 * A twelfth pass: the cloud PATCH door and the highlight batch door bound
 * whole bodies, not single fields; two full-text cold reads carry the
 * generation that started them; a renamed run owns its own progress sender;
 * and the two menus answer activation, Tab and their own inner scroll without
 * losing focus. One contrast cover for the two press surfaces. No browser,
 * no Electron window, no real library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  isCloudPatchAllowed,
  isValidHighlightBatch,
  MAX_CLOUD_BODY_STRING,
  MAX_CLOUD_BODY_TOTAL_TEXT,
  MAX_PUSH_HIGHLIGHTS
} from '../shared/ipcInputCaps'
import { createProgressSender } from '../shared/progressSender'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../shared/workQueueCeiling'
import { FAILURE, failureCounts, ignoreFailure, resetFailureCounts } from '../shared/failures'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** WCAG relative luminance and contrast ratio on sRGB hex colours. */
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}
function ratio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe('a whole cloud body is bounded by the same budget as the other doors', () => {
  it('counts strings that the node walk never counts as nodes', () => {
    const field = 'x'.repeat(1024)
    const body = { tags: Array(8).fill(field), identifiers: { doi: field } }
    expect(isCloudPatchAllowed(body)).toBe(true)
    expect(isCloudPatchAllowed(body, 9 * 1024)).toBe(true)
    expect(isCloudPatchAllowed(body, 9 * 1024 - 1)).toBe(false)
    // The walk stops at the first field past the budget, so a body of a
    // thousand legal fields never reaches a full stringify.
    expect(isCloudPatchAllowed({ tags: Array(1024).fill(field) }, 8 * 1024)).toBe(false)
  })

  it('shares the export door budget and keeps a legal deep patch', () => {
    expect(MAX_CLOUD_BODY_TOTAL_TEXT).toBe(2 * 64 * 1024 * 1024)
    expect(isCloudPatchAllowed({ identifiers: { doi: 'a'.repeat(MAX_CLOUD_BODY_STRING) } })).toBe(true)
    const src = read('shared/ipcInputCaps.ts')
    expect(src).toContain('let totalText = 0')
    expect(src).toContain('return totalText <= textRoom')
    expect(src).toContain('MAX_CLOUD_BODY_TOTAL_TEXT = MAX_EXPORT_TOTAL_TEXT')
  })
})

describe('a pushed highlight is the same flat record the annotation doors name', () => {
  const good = { page: 3, x: 0.1, y: 0.2, w: 0.3, h: 0.04 }
  it('refuses an extra key even when all five numbers are finite', () => {
    expect(isValidHighlightBatch([good])).toBe(true)
    expect(isValidHighlightBatch(Array(MAX_PUSH_HIGHLIGHTS).fill(good))).toBe(true)
    expect(isValidHighlightBatch([{ ...good, blob: 'x'.repeat(100_000) }])).toBe(false)
    expect(isValidHighlightBatch([{ ...good, extra: 1 }])).toBe(false)
    expect(isValidHighlightBatch([{ page: 1, x: 0, y: 0, w: 1, h: 1, z: 2 }])).toBe(false)
  })

  it('reads the one key list both annotation doors read', () => {
    const src = read('shared/ipcInputCaps.ts')
    const arm = src.slice(src.indexOf('export function isValidHighlightBatch'), src.indexOf('export function isWithinExportPayloadCaps'))
    expect(arm).toContain('ANNOTATION_BOX_KEYS.length')
    expect(arm).toContain('ANNOTATION_BOX_KEYS.includes(key)')
    expect(arm).toContain('isFiniteCoordinate(h[key])')
  })
})

describe('cold full-text reads carry the generation that started them', () => {
  it('both flights answer with a stamped object, never a bare promise', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('let metaLoading: { generation: number; promise: Promise<void> } | null = null')
    expect(src).toContain('let reading: { generation: number; promise: Promise<string> } | null = null')
    expect(src).toContain('if (metaLoading?.generation === metaGeneration) return metaLoading.promise')
    expect(src).toContain('if (reading?.generation === corpusGeneration.value) return reading.promise')
    expect(src).toContain('if (metaLoading === flight) metaLoading = null')
    expect(src).toContain('if (reading === flight) reading = null')
  })

  it('a corpus invalidated during the two reads is re-read through libuv', () => {
    const src = read('electron/main/fulltext.ts')
    const start = src.indexOf('export async function ftSearchAsync')
    const arm = src.slice(start, start + 1200)
    expect(arm).toContain('const corpusAt = corpusGeneration.value')
    expect(arm).toContain('if (corpusGeneration.value !== corpusAt) await textAsync()')
  })

  it('a clear deferred during a run cannot be overwritten by a budget change', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('let deferred = { clear: false, budget: false }')
    expect(src).toContain('deferred.budget = true')
    expect(src).toContain('deferred.clear = true')
    expect(src).toContain('const wasClear = deferred.clear')
    expect(src).toContain('deferred = { clear: false, budget: false }')
  })

  it('the add chain retires itself before the append, not only after it', () => {
    const src = read('electron/main/ftops.ts')
    const arm = src.slice(src.indexOf('await warmFullTextMeta()'), src.indexOf('wasVoid = ftVoid()'))
    expect(arm).toContain('if (ftCommandEpoch() !== epoch)')
    expect(arm).toContain('sendFtProgress(await ftStatusAnswerAsync())')
  })

  it('the candidate stat pool only fills the cache for the current snapshot', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('currentLibrarySnapshot, dataDir')
    expect(src).toContain('if (currentLibrarySnapshot() === snapshot)')
    const store = read('electron/main/store.ts')
    expect(store).toContain('export function currentLibrarySnapshot(): Library | null')
  })
})

describe('a long run owns its notifications', () => {
  it('one progress sender per rename run instead of one module-level singleton', () => {
    const src = read('electron/main/ipc/files.ts')
    expect(src).toContain('function sendRenameProgress(p: RenameProgress, sender: ProgressSender<RenameProgress>)')
    expect(src).toContain('const sender = createProgressSender<RenameProgress>(runProgressShouldPublish)')
    expect(src).toContain('sender.reset()')
    expect(src).not.toContain('const renameProgressSender = createProgressSender')
    expect((src.match(/, sender\)/g) ?? [])).toHaveLength(2)
  })

  it('two senders have independent baselines', () => {
    const always = () => true
    const first = createProgressSender<number>(always)
    const second = createProgressSender<number>(always)
    first.shouldSend(3)
    expect(second.shouldSend(1)).toBe(true)
    first.reset()
    expect(first.shouldSend(1)).toBe(true)
  })

  it('joining a citation refresh is bounded by the one work-queue ceiling', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling')
    expect(src).toContain('if (!queueAtCeiling(activeRefresh.sinks.length, DEFAULT_WORK_QUEUE_LIMIT))')
    expect(src).toContain('activeRefresh.sinks.push(sinks)')
    expect(queueAtCeiling(DEFAULT_WORK_QUEUE_LIMIT - 1, DEFAULT_WORK_QUEUE_LIMIT)).toBe(false)
    expect(queueAtCeiling(DEFAULT_WORK_QUEUE_LIMIT, DEFAULT_WORK_QUEUE_LIMIT)).toBe(true)
  })

  it('the optional catalogue bearer failure goes through a named door', () => {
    const src = read('electron/main/ipc/docs.ts')
    expect(src).toContain('ignoreFailure(FAILURE.catalogueBearerOptional, e)')
    resetFailureCounts()
    ignoreFailure(FAILURE.catalogueBearerOptional, new Error('no token'))
    expect(failureCounts()[FAILURE.catalogueBearerOptional].ignored).toBe(1)
    resetFailureCounts()
  })
})

describe('menus answer one press at a time and keep their focus', () => {
  it('the toolbar dropdown hands Tab back to the opener and claims repeats', () => {
    const src = read('src/components/MenuButton.tsx')
    const tab = src.slice(src.indexOf("if (e.key === 'Tab')"), src.indexOf('const action = menuKeyAction'))
    expect(tab).toContain('return close()')
    expect(src).toContain('if (e.repeat) return')
    expect(src).toContain('if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return')
    expect(src).toContain('if (e.repeat || e.nativeEvent.isComposing)')
  })

  it('a right-click menu keeps scrolling inside its own scrollable card', () => {
    const src = read('src/components/RowMenu.tsx')
    const arm = src.slice(src.indexOf('const onScroll'), src.indexOf('const onResize'))
    expect(arm).toContain('(e: Event) =>')
    expect(arm).toContain('ref.current?.contains(t)')
    expect(arm).toContain("close('scroll')")
    expect(src).toContain('if (e.repeat) return')
  })
})

describe('the two press surfaces reach 4.5:1 in both themes', () => {
  it('the search clear button names --fg for the generic active well', () => {
    const src = read('src/styles/layout.css')
    expect(src).toContain('.search-clear:active:not(:disabled)')
    const active = src.slice(src.indexOf('.search-clear:active:not(:disabled) {'), src.indexOf('.toolbar button'))
    expect(active).toContain('background: var(--btn-active)')
    expect(active).toContain('color: var(--fg)')
    // --fg-dim on --btn-active was 3.83:1 light / 4.17:1 dark; --fg passes.
    expect(ratio('#586c83', '#c5dcf2')).toBeLessThan(4.5)
    expect(ratio('#1c1e21', '#c5dcf2')).toBeGreaterThan(4.5)
    expect(ratio('#e8e8e8', '#324a60')).toBeGreaterThan(4.5)
  })

  it('the outline row re-points --fg-dim for its small page number', () => {
    const src = read('src/styles/pdf.css')
    const arm = src.slice(src.indexOf('.ol-row:active,'), src.indexOf('.ol-row:active,') + 400)
    expect(arm).toContain('--fg-dim: var(--fg)')
    expect(ratio('#586c83', '#d5e6f8')).toBeLessThan(4.5)
    expect(ratio('#1c1e21', '#d5e6f8')).toBeGreaterThan(4.5)
  })
})
