/**
 * A twenty-fourth pass: four Escape branches that answered a held key or a
 * composition candidate, a page-number box that handed the caret to <body>,
 * three state rings calibrated against chrome wells instead of the white
 * paper they sit on, one drag wash below the AA floor, an indexed field name
 * used as an unbounded array index, offsets and a top-N count with no finite
 * range, a catalogue lane whose escaped rejection never completed its
 * counter, and two notification paths that outlived their run. Pure rules,
 * computed contrast and source-shape guards; no browser, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import { isSingleEscapePress } from '../src/lib/compositionKey'
import { documentFieldsToPatch } from '../src/lib/allDocumentFields'
import { runCatalogLanes } from '../src/lib/catalogLanes'
import { snippetAroundWithOffset } from '../shared/indexedFileRules'
import { MAX_CLOUD_BODY_ARRAY } from '../shared/ipcInputCaps'
import { slowestIpc, type IpcTimingRecord } from '../electron/main/ipc/timing'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/* ---------------------------------------------- one Escape answers one key */

const press = (extra: Record<string, unknown> = {}) => ({
  key: 'Escape',
  repeat: false,
  target: 'box',
  currentTarget: 'box',
  ...extra
})

describe('one Escape answers one layer, once', () => {
  it('accepts only a single, non-composing press on the surface itself', () => {
    expect(isSingleEscapePress(press())).toBe(true)
    expect(isSingleEscapePress(press({ repeat: true }))).toBe(false)
    expect(isSingleEscapePress(press({ target: 'child' }))).toBe(false)
    expect(isSingleEscapePress(press({ isComposing: true }))).toBe(false)
    expect(isSingleEscapePress(press({ keyCode: 229 }))).toBe(false)
    expect(isSingleEscapePress(press({ nativeEvent: { isComposing: true } }))).toBe(false)
    expect(isSingleEscapePress(press({ key: 'Enter' }))).toBe(false)
  })

  it('the page box hands the caret to the pane on both exits', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const arm = viewer.slice(
      viewer.indexOf('if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft()'),
      viewer.indexOf('<span id="pdf-total-pages"')
    )
    expect(arm).toContain('paneRef.current?.focus()')
    expect(arm).toContain('if (!isSingleEscapePress(e)) return')
    expect(arm).toContain('setPageDraft(String(page))')
    expect(arm).not.toContain('e.currentTarget.blur()')
    expect(viewer).toContain("import { isSingleEscapePress } from '../lib/compositionKey'")
  })

  it('the three remaining Escape branches answer the same single-press rule', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect((viewer.match(/if \(!isSingleEscapePress\(e\)\) return/g) ?? [])).toHaveLength(2)
    const card = viewer.slice(viewer.indexOf('className="cite-pop"'))
    expect(card).toContain('if (isComposingKey(e) || e.repeat) return')
    expect(card).toContain('card.contains(document.activeElement)')
    expect(card).toContain('paneRef.current?.focus()')
    expect(viewer.match(/if \(e.key === 'Escape'\) \{/g) ?? []).toHaveLength(3)
  })

  it('the settings page-budget Escape stops a repeat and a composition', () => {
    const settings = read('src/components/Settings.tsx')
    const arm = settings.slice(settings.indexOf("if (e.key === 'Escape' && dirtyRef.current)"))
    expect(arm.slice(0, 700)).toContain('if (isComposingKey(e) || e.repeat)')
    expect(arm.slice(0, 700)).toContain('e.stopPropagation()')
    expect(settings).toContain("import { isComposingKey } from '../lib/compositionKey'")
  })
})

/* ------------------------------------------------ rings on the white paper */

const luminance = (hex: string) => {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16) / 255)
  const l = c.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!
}
const contrast = (a: string, b: string) => {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe('state rings are measured against the surface they sit on', () => {
  it('the paper-facing hover ring clears 3:1 in both themes', () => {
    expect(contrast('#175f9e', '#ffffff')).toBeGreaterThan(3)
    expect(contrast('#7cc7f5', '#ffffff')).toBeLessThan(3)
    for (const [file, marker] of [
      ['src/styles/first-run.css', '.cite-hot:hover {'],
      ['src/styles/tree-actions.css', '.pdf-link:hover {']
    ]) {
      const css = read(file)
      const hover = css.slice(css.indexOf(marker), css.indexOf('}', css.indexOf(marker)) + 1)
      expect(hover).toContain('outline: 1px solid var(--paper-ring)')
      expect(hover).not.toContain('outline: 1px solid var(--accent)')
    }
    expect(read('src/styles/base.css')).toContain('--paper-ring: #175f9e')
  })

  it('the dismissible banner hover uses the solid token, not the 1.44:1 mix', () => {
    const css = read('src/styles/first-run.css')
    const hover = css.slice(
      css.indexOf('.pdf-msg[tabindex]:hover {'),
      css.indexOf('}', css.indexOf('.pdf-msg[tabindex]:hover {')) + 1
    )
    expect(hover).toContain('var(--focus-ring)')
    expect(hover).not.toContain('var(--accent-ring)')
    expect(contrast('#175f9e', '#e5f1fc')).toBeGreaterThan(3)
    expect(contrast('#5aa8d8', '#172b3d')).toBeGreaterThan(3)
    const focus = css.slice(
      css.indexOf('.pdf-msg[tabindex]:focus-visible {'),
      css.indexOf('}', css.indexOf('.pdf-msg[tabindex]:focus-visible {')) + 1
    )
    expect(focus).toContain('0 0 0 2px var(--focus-ring)')
  })

  it('the dragged column keeps its label on the same ink as other washes', () => {
    const css = read('src/styles/panes.css')
    const moving = css.slice(
      css.indexOf('.col-moving {'),
      css.indexOf('}', css.indexOf('.col-moving {')) + 1
    )
    expect(moving).toContain('--fg-dim: var(--fg)')
    expect(contrast('#586c83', '#dceaf8')).toBeLessThan(4.5)
    expect(contrast('#202830', '#dceaf8')).toBeGreaterThan(4.5)
  })
})

/* ------------------------------------------------------ numeric edges */

describe('a field name or an offset is not an allocation', () => {
  it('an indexed edit outside the array cap never touches the array', () => {
    const doc = { id: 'a', keywords: ['kept'] } as unknown as Doc
    const fields = [{ name: 'keywords[0]', value: 'kept', raw: 'kept', editable: true }]
    expect(documentFieldsToPatch({ 'keywords[0]': 'first' }, fields, doc))
      .toEqual({ keywords: ['first'] })
    const patched = documentFieldsToPatch(
      { 'keywords[0]': 'first', 'keywords[4294967294]': 'far' }, fields, doc
    ) as { keywords: string[] }
    expect(patched.keywords).toEqual(['first'])
    expect(patched.keywords.length).toBe(1)
    expect(documentFieldsToPatch({ 'keywords[4294967294]': 'far' }, fields, doc))
      .not.toHaveProperty('keywords')
    expect(MAX_CLOUD_BODY_ARRAY).toBe(1024)
    expect(read('src/lib/allDocumentFields.ts')).toContain('Number.isSafeInteger(index)')
  })

  it('normal snippets keep their text and match offset', () => {
    const text = 'An exact phrase about a paper appears here'
    const at = text.indexOf('exact phrase')
    const got = snippetAroundWithOffset(text, at, 'exact phrase'.length, 4, 4)
    expect(got.offset).toBeGreaterThanOrEqual(0)
    expect(got.text).toContain('exact phrase')
    expect(got.length).toBe('exact phrase'.length)
  })

  it('non-finite or negative offsets answer the empty cut before slicing', () => {
    const text = 'a short corpus'
    const empty = { text: '', offset: -1, length: 0 }
    for (const args of [
      [Number.NaN, 2, 4, 4],
      [0, Number.POSITIVE_INFINITY, 4, 4],
      [2, 2, -1, 4],
      [2, 2, 4, Number.NaN]
    ] as [number, number, number, number][]) {
      expect(snippetAroundWithOffset(text, ...args)).toEqual(empty)
    }
    expect(snippetAroundWithOffset(text, text.length + 50, 2, 4, 4)).toEqual(empty)
    expect(read('shared/indexedFileRules.ts')).toContain('every(Number.isFinite)')
    expect(read('shared/indexedFileRules.ts')).toContain('at > text.length')
  })

  it('top-N accepts only a finite, integer room', () => {
    const rows: IpcTimingRecord[] = Array.from({ length: 40 }, (_v, i) => ({
      channel: `c${i}`, syncMs: i, totalMs: i, settled: 'sync' as const
    }))
    expect(slowestIpc(rows, 8)).toHaveLength(8)
    expect(slowestIpc(rows, 8)[0]!.syncMs).toBe(39)
    expect(slowestIpc(rows, 0)).toEqual([])
    expect(slowestIpc(rows, Number.NaN)).toEqual([])
    expect(slowestIpc(rows, Number.POSITIVE_INFINITY)).toEqual([])
    expect(slowestIpc(rows, 2.7)).toHaveLength(2)
    expect(read('electron/main/ipc/timing.ts')).toContain('Number.isFinite(n) || n <= 0')
  })

  it('a catalogue lane that escapes still completes its counter', async () => {
    const beats: number[] = []
    const run = runCatalogLanes(
      [1, 2, 3], 1,
      async (n: number) => { if (n === 2) throw new Error('escaped'); return n * 2 },
      () => false,
      (done) => beats.push(done)
    )
    await expect(run).rejects.toThrow('escaped')
    expect(beats).toEqual([1, 2])
    expect(read('src/lib/catalogLanes.ts').indexOf('done += 1'))
      .toBeGreaterThan(read('src/lib/catalogLanes.ts').indexOf('firstError = error'))
  })
})

/* ------------------------------------------------------ notification tails */

describe('a run retires the listeners and baselines it owns', () => {
  it('a cold read that rejects still sends the zero baseline', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('documentsWithDoi(), loadCitationCounts()')
    const arm = src.slice(src.indexOf('function readRefreshInputs'), src.indexOf('const targets'))
    expect(arm).toContain('await readRefreshInputs().catch(')
    expect(arm).toContain('done: 0, total: 0, recorded: 0')
    expect(arm).toContain('throw error')
  })

  it('a joiner replays only a beat that was really published', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('lastProgress: CitationRefreshProgress')
    expect(src).toContain('active.lastProgress = initial')
    expect(src).toContain('active.lastProgress = {')
    expect(src).toContain('inFlight.lastProgress.done > 0 || inFlight.lastProgress.total > 0')
    expect(src).toContain('safeSend(() => sinks.onProgress?.(inFlight.lastProgress))')
  })

  it('the authorization finish retires the four window registrations', () => {
    const auth = read('electron/main/auth.ts')
    const finish = auth.slice(auth.indexOf('const finish = '), auth.indexOf('const timer = setTimeout'))
    for (const needle of [
      "removeAllListeners('will-navigate')",
      "removeAllListeners('will-redirect')",
      "removeAllListeners('did-create-window')",
      "removeAllListeners('closed')"
    ]) {
      expect(finish).toContain(needle)
    }
    expect(finish).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))")
  })

  it('the annotation debounce is retired on will-quit', () => {
    expect(read('electron/main/store.ts')).toContain('export function disposeAnnotationNotify()')
    expect(read('electron/main/store.ts')).toContain('clearTimeout(annNotifyTimer)')
    const main = read('electron/main/desktopIpc.ts')
    const quit = main.slice(main.indexOf("app.once('will-quit'"))
    expect(quit).toContain('disposeAnnotationNotify()')
    expect(quit).toContain("nativeTheme.off('updated', pushSystemAppearance)")
    expect(quit).toContain('lastAppearance = null')
  })
})
