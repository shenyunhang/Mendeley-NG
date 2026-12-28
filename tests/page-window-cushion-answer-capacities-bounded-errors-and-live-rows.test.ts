/**
 * The forty-first pass: three more pdf.js page-count consumers in the
 * continuous column, two answer caches whose injected capacity was still the
 * only allocation bound, the remaining `{ error }` / skipped-sample exception
 * strings on the IPC boundary, and three high-frequency live regions.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_READING_PAGE, walkPageCount } from '../shared/readingPage'
import { MAX_ANSWER_CACHE_LIMIT, normalizedAnswerCacheLimit } from '../shared/workQueueCeiling'
import { MAX_IPC_ERROR_TEXT, ipcErrorText } from '../shared/errorAnswer'
import {
  MAX_PAGE_WINDOW_CUSHION,
  PAGE_WINDOW_CUSHION,
  pageInWindow,
  pageWindowCushion,
  pageWindowFor
} from '../src/lib/pageWindow'
import { unmeasuredPagesFor } from '../src/lib/continuousVisibility'
import { continuousPageTop } from '../src/lib/continuousScroll'
import { PrefetchCache } from '../src/lib/pdfcache'
import { createFolderPressEpoch, FOLDER_PRESS_EPOCH_KEYS } from '../src/lib/folderAnswer'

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

/** A short slice around a wiring point, so a later rewrite of the same file
 *  cannot keep a guard alive by repeating the literal far away. */
function around(src: string, anchor: string, after = 700): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}

describe('the mounted window uses one cushion ceiling and the shared page domain', () => {
  it('pageWindowCushion keeps ordinary values and caps injected ones', () => {
    expect(PAGE_WINDOW_CUSHION).toBe(3)
    expect(MAX_PAGE_WINDOW_CUSHION).toBe(64)
    expect(pageWindowCushion(0)).toBe(0)
    expect(pageWindowCushion(1)).toBe(1)
    expect(pageWindowCushion(6)).toBe(6)
    expect(pageWindowCushion(2.7)).toBe(2)
    expect(pageWindowCushion(-4)).toBe(0)
    expect(pageWindowCushion(1e9)).toBe(MAX_PAGE_WINDOW_CUSHION)
    expect(pageWindowCushion(Number.NaN)).toBe(PAGE_WINDOW_CUSHION)
    expect(pageWindowCushion(Number.POSITIVE_INFINITY)).toBe(PAGE_WINDOW_CUSHION)
  })

  it('the old window answers are unchanged on ordinary input', () => {
    expect(pageWindowFor([20, 21, 22], 400)).toEqual({ start: 17, end: 25 })
    expect(pageWindowFor([1, 2], 9)).toEqual({ start: 1, end: 5 })
    expect(pageWindowFor([10], 400, 0)).toEqual({ start: 10, end: 10 })
    expect(pageWindowFor([], 400)).toEqual({ start: 1, end: 7 })
    expect(pageInWindow(21, pageWindowFor([20, 21, 22], 400))).toBe(true)
  })

  it('a finite astronomical page count and cushion cannot mount the column', () => {
    const top = pageWindowFor([], 1e9, 1e9)
    expect(top.start).toBe(1)
    expect(top.end).toBeLessThanOrEqual(MAX_PAGE_WINDOW_CUSHION * 2 + 1)
    expect(top.end).toBeLessThanOrEqual(walkPageCount(1e9))
    const mid = pageWindowFor([100], 1e9, 1e9)
    expect(mid.start).toBe(100 - MAX_PAGE_WINDOW_CUSHION)
    expect(mid.end).toBe(100 + MAX_PAGE_WINDOW_CUSHION)
    expect(mid.end - mid.start + 1).toBeLessThanOrEqual(MAX_PAGE_WINDOW_CUSHION * 2 + 1)
  })

  it('unmeasuredPagesFor caps the array it builds in one scroll frame', () => {
    expect(unmeasuredPagesFor(78)).toEqual([1, 2, 3])
    expect(unmeasuredPagesFor(78, 6)).toEqual([1, 2, 3, 4, 5, 6])
    expect(unmeasuredPagesFor(2)).toEqual([1, 2])
    expect(unmeasuredPagesFor(0)).toEqual([])
    expect(unmeasuredPagesFor(Number.NaN)).toEqual([])
    const huge = unmeasuredPagesFor(1e9, 1e9)
    expect(huge).toHaveLength(MAX_PAGE_WINDOW_CUSHION)
    expect(huge[0]).toBe(1)
    expect(huge[huge.length - 1]).toBe(MAX_PAGE_WINDOW_CUSHION)
  })

  it('the linear reference walk stops at the same page ceiling', () => {
    const sizes: Record<number, { h: number }> = {}
    for (let i = 1; i < MAX_READING_PAGE; i++) sizes[i] = { h: 2 }
    // Without the cap the loop would ask for size 100000, find nothing and
    // answer null instead of the sum of the pages it was given.
    expect(continuousPageTop(MAX_READING_PAGE + 1, sizes, 1, 0)).toBe((MAX_READING_PAGE - 1) * 2)
    expect(continuousPageTop(8.5, sizes, 1, 0)).toBe(16)
    expect(continuousPageTop(0, sizes, 1, 0)).toBe(0)
  })

  it('the three modules reuse the named rules rather than a local constant', () => {
    const window = read('src/lib/pageWindow.ts')
    expect(window).toContain("import { walkPageCount } from '../../shared/readingPage'")
    expect(around(window, 'export function pageWindowFor(')).toContain('const lastPage = walkPageCount(numPages)')
    expect(around(window, 'export function pageWindowFor(')).toContain('const pad = pageWindowCushion(cushion)')
    const visibility = read('src/lib/continuousVisibility.ts')
    expect(visibility).toContain("import { PAGE_WINDOW_CUSHION, pageWindowCushion } from './pageWindow'")
    expect(around(visibility, 'export function unmeasuredPagesFor(', 500)).toContain('walkPageCount(numPages)')
    expect(around(visibility, 'export function unmeasuredPagesFor(', 500)).toContain('pageWindowCushion(cushion)')
    const scroll = read('src/lib/continuousScroll.ts')
    expect(scroll).toContain("import { MAX_READING_PAGE } from '../../shared/readingPage'")
    expect(around(scroll, 'export function continuousPageTop(', 700)).toContain('Math.min(n, MAX_READING_PAGE)')
  })
})

describe('injected answer-cache capacities answer to the shared ceiling', () => {
  it('normalizedAnswerCacheLimit keeps the non-finite fallback and the minimum', () => {
    expect(normalizedAnswerCacheLimit(2, 6, 1)).toBe(2)
    expect(normalizedAnswerCacheLimit(2.7, 6, 1)).toBe(2)
    expect(normalizedAnswerCacheLimit(1e9, 6, 1)).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(normalizedAnswerCacheLimit(Number.NaN, 6, 1)).toBe(6)
    expect(normalizedAnswerCacheLimit(0, 0, 0)).toBe(0)
  })

  it('the bitmap cache normalises its injected entry ceiling', async () => {
    const snapshots: string[][] = []
    const cache = new PrefetchCache<number>(-5, (s) => snapshots.push(s.keys))
    for (const key of ['a', 'b', 'c']) await cache.warm(key, async () => 1)
    expect(snapshots[snapshots.length - 1]).toHaveLength(1)
    expect(cache.peek('c')).toBe(1)
    expect(cache.peek('a')).toBeUndefined()
  })

  it('a fractional ceiling stays fractional-free and a non-finite one falls back', async () => {
    const small: string[][] = []
    const fractional = new PrefetchCache<number>(2.7, (s) => small.push(s.keys))
    for (const key of ['a', 'b', 'c']) await fractional.warm(key, async () => 1)
    expect(small[small.length - 1]).toHaveLength(2)
    const fallback: string[][] = []
    const nan = new PrefetchCache<number>(Number.NaN, (s) => fallback.push(s.keys))
    for (let i = 0; i < 8; i++) await nan.warm('key-' + i, async () => 1)
    expect(fallback[fallback.length - 1]).toHaveLength(6)
  })

  it('the folder press epoch keeps its bounded window on an absurd cap', () => {
    const defaultEpoch = createFolderPressEpoch()
    const first = defaultEpoch.claim('first', 'folder')
    for (let i = 0; i < FOLDER_PRESS_EPOCH_KEYS + 2; i++) defaultEpoch.claim('paper-' + i, 'folder')
    expect(defaultEpoch.isCurrent('first', 'folder', first)).toBe(false)
    const huge = createFolderPressEpoch(1e9)
    const earliest = huge.claim('first', 'folder')
    for (let i = 0; i < MAX_ANSWER_CACHE_LIMIT + 2; i++) huge.claim('paper-' + i, 'folder')
    expect(huge.isCurrent('first', 'folder', earliest)).toBe(false)
    const nan = createFolderPressEpoch(Number.NaN)
    const only = nan.claim('first', 'folder')
    expect(nan.isCurrent('first', 'folder', only)).toBe(true)
    for (let i = 0; i < FOLDER_PRESS_EPOCH_KEYS + 2; i++) nan.claim('paper-' + i, 'folder')
    expect(nan.isCurrent('first', 'folder', only)).toBe(false)
  })

  it('both caches import the shared rule', () => {
    expect(read('src/lib/pdfcache.ts')).toContain("import { normalizedAnswerCacheLimit } from '../../shared/workQueueCeiling'")
    const folder = read('src/lib/folderAnswer.ts')
    expect(folder).toContain("import { normalizedAnswerCacheLimit } from '../../shared/workQueueCeiling'")
    expect(around(folder, 'claim: (docId, folderId) =>', 900)).toContain('normalizedAnswerCacheLimit(cap, FOLDER_PRESS_EPOCH_KEYS, 1)')
  })
})

describe('the last exception strings on the IPC boundary use one formatter', () => {
  it('ipcErrorText caps the answer and keeps the Error prefix', () => {
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
    expect(ipcErrorText(new Error('boom'))).toBe('Error: boom')
    expect(ipcErrorText('x'.repeat(1000))).toHaveLength(MAX_IPC_ERROR_TEXT)
    expect(ipcErrorText(undefined)).toBe('undefined')
  })

  it('library:load and library:sync share one bounded message', () => {
    const ipc = read('electron/main/ipc/library.ts')
    expect(ipc).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    expect(ipc).toContain('return { error: ipcErrorText(e) }')
    expect(around(ipc, "ipcMain.handle('library:sync'", 1400)).toContain('const msg = ipcErrorText(e)')
    expect(around(ipc, "ipcMain.handle('library:sync'", 1400)).toContain('message: msg')
    expect(ipc).not.toContain('String(e)')
  })

  it('the startup marks sample and the references skip line bound each row', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    expect((marks.match(/ipcErrorText\(e\)/g) ?? [])).toHaveLength(4)
    expect(marks).not.toContain('String(e)')
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain("import { ipcErrorText } from '../../shared/errorAnswer'")
    expect(refs).toContain('`${d.id}: ${ipcErrorText(e)}`')
  })

  it('system.ts answers errors through the cap, keeping only the local console', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    expect((system.match(/ipcErrorText\(e\)/g) ?? [])).toHaveLength(8)
    expect((system.match(/String\(e\)/g) ?? [])).toHaveLength(1)
    expect(system).toContain("console.warn('[mendeley-ng] export progress had no receiver:', String(e))")
    expect(system).toContain('return { size: 0, error: ipcErrorText(e) }')
    expect(system).not.toContain('{ error: String(e) }')
    expect(system).not.toContain('{ ok: false, error: String(e) }')
  })
})

describe('the last three per-keystroke live regions are quiet', () => {
  it('the notes and bin head stats stay readable without announcing each key', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('className="pane-head-stat" title={headStat} role="status" aria-live="off"')
    expect(notes).toContain('useDeferredValue(q)')
    const trash = read('src/components/TrashView.tsx')
    expect(trash).toContain('className="pane-head-stat" title={headStat} role="status" aria-live="off"')
    expect(trash).toContain('useDeferredValue(q)')
  })

  it('the full-text waiting line keeps its query but stops re-announcing it', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('正在查找「{query}」…')
    expect(around(view, ') : searching ? (', 700)).toContain('<div className="empty" role="status" aria-live="off">')
    expect((view.match(/<div className="empty" role="status">/g) ?? []).length).toBeGreaterThan(0)
  })
})
