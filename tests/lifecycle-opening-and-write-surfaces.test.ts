/**
 * This round closes three kinds of gaps that the earlier suites do not cover:
 * a pane whose in-flight batch outlives it, a reader that says nothing while
 * a PDF parses, and the last user-triggered synchronous whole-table write.
 * The pure answers are checked with the translator and the store; the React
 * wiring is checked with source-string guards because these panes are not
 * mounted in the Node test runner.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator } from '../src/lib/i18n'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')
const app = () => readAppSource(read)

describe('closing the identifier pane ends the batch', () => {
  it('the unmount cleanup stops both loops and the close button uses it', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain("import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'")
    expect(view).toContain('const aliveRef = useRef(true)')
    // StrictMode reuses the refs after the first cleanup, so the effect now
    // has a setup that revives both flags as well as a cleanup that stops the
    // two loops. The cleanup's order and the `}, [])` shape stay put.
    expect(view).toContain('useEffect(() => {')
    expect(view).toContain('aliveRef.current = true')
    expect(view).toContain('stopRef.current = false')
    expect(view).toMatch(/aliveRef\.current = false\s+stopRef\.current = true\s+\}\s+\}, \[\]\)/)
    expect(view.indexOf('aliveRef.current = true')).toBeLessThan(view.indexOf('aliveRef.current = false'))
    expect(view).toContain('const close = () => {')
    expect(view).toContain('onClick={close}')
    // The lanes ask both flags before pulling a new index, so a close ends
    // the batch at the next pull instead of after the last round trip.
    expect((view.match(/\(\) => stopRef\.current \|\| !aliveRef\.current/g) ?? []).length).toBe(2)
    expect(view).toContain('failedKeys.push(...picked.slice(run.attempted))')
    expect(view).toContain('if (!aliveRef.current) return')
    // Entries that reached the cloud are handed back even after a close.
    // The pane now holds two module-level memoised row components above its
    // own render, so the last `return (` is the one that ends the pane body.
    const addBody = view.slice(view.indexOf('const add = async () =>'), view.lastIndexOf('return ('))
    expect(addBody.indexOf('onAdded(created)')).toBeLessThan(
      addBody.indexOf('if (!aliveRef.current) return')
    )
    // The existing "three unlock paths" guard still holds.
    expect((view.match(/finally \{/g) ?? []).length).toBe(3)
    expect((view.match(/className="(?:primary )?mini-btn"/g) ?? []).length).toBe(4)
  })
})

describe('errors and waits are announced on the two first-run paths', () => {
  it('the setup guide error is an alert', () => {
    expect(read('src/components/SetupGuide.tsx'))
      .toContain('<p className="setup-err" role="alert">{err}</p>')
  })

  it('the reader shows a status that is not one of the dismissible messages', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('{!pdf && (')
    expect(viewer).toContain('<div className="pdf-opening" role="status" aria-busy="true">')
    expect(viewer).toContain('<span className="busy-dot" />')
    expect(viewer).toContain("{t('正在打开 PDF…')}")
    // The smoke run reads the first `.pdf-msg`; an opening line must not
    // become the banner it thinks is the reading-position message.
    expect(viewer).not.toContain('className="pdf-msg" role="status">{t(\'正在打开 PDF…\')}')
    const css = read('src/styles/pdf.css')
    expect(css).toContain('.pdf-opening {')
    expect(css).toContain('flex: 0 0 auto')
    expect(css).toContain('background: var(--msg-bg)')
    expect(css).toContain('color: var(--fg-dim)')
  })

  it('both new labels have an English answer', () => {
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(zh('正在打开 PDF…')).toBe('正在打开 PDF…')
    expect(en('正在打开 PDF…')).toBe('Opening PDF…')
    expect(zh('（{n}）', { n: 3 })).toBe('（3）')
    expect(en('（{n}）', { n: 3 })).toBe(' (3)')
    expect(zh('「{query}」', { query: 'A Title' })).toBe('「A Title」')
    expect(en('「{query}」', { query: 'A Title' })).toBe('"A Title"')
  })
})

describe('the last full-width punctuation leaves the English interface', () => {
  it('counts and quoted titles are whole dictionary keys', () => {
    expect(app()).toContain("translator('「{query}」', { query: list[0]?.title || translator('无标题') })")
    expect(app()).toContain("translator('（{n}）', { n: needPdfCount })")
    expect(read('src/components/Toolbar.tsx'))
      .toContain("t('（{n}）', { n: p.filters.length })")
    expect(app()).not.toContain('`「${')
    expect(app()).not.toContain('`（${')
    expect(read('src/components/Toolbar.tsx')).not.toContain('`（${')
  })
})

describe('the highlight table is written off the main thread', () => {
  it('the renderer-facing handler awaits a queued atomic write', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('saveAnnotationsAsync,')
    expect(marks).toContain("ipcMain.handle('annotations:save', async (_e, list: Annotation[]) => {")
    expect(marks).toContain('await saveAnnotationsAsync(list)')
    // The start-up pass joins the same chain as the renderer's writes.
    expect(marks).toContain('queueAnnotationsTransform((fresh) => markPushedMany(fresh, pushedNow), docId)')
    expect(marks).toContain('queueAnnotationsTransform((fresh) =>')
    expect(marks).not.toContain('saveAnnotations(')
    const store = read('electron/main/store.ts')
    expect(store).toContain('export async function saveAnnotationsAsync(list: Annotation[]): Promise<void>')
    // The chain-head guard now keeps the raw answer so the whole-table
    // overwrite can compare it with the renderer's snapshot and skip a
    // write that would change nothing.
    expect(store).toContain('const raw = await readTableJsonAsync(annFile())')
    expect(store).toContain('assertAnnotationRaw(raw)')
    expect(store).toContain('annotationTableChanged(raw as unknown[], list)')
    // 两个入口现在共用同一处带预算的原子写和跳写出口。
    expect(store).toContain('await queueAnnotationWrite(({ raw }) => {')
    expect(store).toContain('await queueAnnotationWrite(async ({ rows: current, index }) => {')
    expect(store.match(/}, 1, '\.queue\.tmp', assertAnnotationsBytes\)/g)).toHaveLength(1)
    expect(store).toContain('export async function queueAnnotationsTransform(')
    expect(store).toContain('if (!written) return\n  invalidateAnnotations()')
    expect(store).toContain('annCache = null')
    expect(read('shared/jsonWriteQueue.ts')).toContain("tmpSuffix = '.tmp'")
    expect(read('shared/jsonWriteQueue.ts')).toContain('if (value === SKIP_JSON_WRITE) return')
  })

  it('the reference scan caches its key order and invalidates it on every write', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('function adoptCache(c: RefsCache): RefsCache')
    expect(src).toContain('function sortedDocIds(c: RefsCache): string[]')
    expect((src.match(/for \(const docId of sortedDocIds\(c\)\)/g) ?? []).length).toBe(2)
    expect((src.match(/entriesVersion\+\+/g) ?? []).length).toBeGreaterThanOrEqual(4)
    expect(src).toContain('const ids = Object.keys(c.entries).sort()')
  })

  it('saved-search counts share the corpus-wide near-match shortcuts', () => {
    expect(read('src/lib/allowNearCache.ts')).toContain('for (const hay of haystack.values())')
    expect(read('src/lib/allowNearCache.ts')).toContain('const pending = new Set(')
    expect(read('src/lib/savedCounts.ts')).toContain('createAllowNearCache')
    expect(read('src/lib/savedSearch.ts')).toContain('options?.corpusWords')
    expect(read('src/lib/savedSearch.ts')).toContain("options?.compactFoldedHay?.get(d.id)")
    expect(app()).toContain('corpusWords, compactFoldedHay')
  })
})
