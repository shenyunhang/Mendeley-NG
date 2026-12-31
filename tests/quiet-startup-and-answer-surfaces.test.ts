/**
 * The thirty-second polish pass: decisions that can be answered once should
 * be answered once, and a quiet path should still have a name somewhere.
 *
 * These are source-level guards for the parts that live inside a hook or a
 * component, plus value-level checks for the two new pure rules. The UI
 * driving itself belongs to the smoke run.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { ignoredGroupKey, ignoredGroupKeys } from '../src/lib/ignoredGroups'
import {
  ANNOTATION_SKIP_SUBJECTS_SHOWN,
  skipSubject,
  summarizeAnnotationSkips
} from '../src/lib/annotationSyncSkips'
import { STARTUP_SYNC_TIMEOUT_MS } from '../src/lib/timing'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

describe('dismissed duplicate groups are an index, not a nested scan', () => {
  it('the key is order independent and agrees with the old comparison', () => {
    const oldSamePapers = (a: string[], b: string[]) => {
      if (a.length !== b.length) return false
      return [...a].sort().join('\0') === [...b].sort().join('\0')
    }
    const ignored = [['p2', 'p1'], ['p9', 'p8'], ['p4']]
    const keys = ignoredGroupKeys(ignored)
    for (const ids of [
      ['p1', 'p2'], ['p2', 'p1'], ['p8', 'p9'], ['p4'],
      ['p1', 'p3'], ['p1'], ['p1', 'p2', 'p3'], []
    ]) {
      expect(keys.has(ignoredGroupKey(ids)))
        .toBe(ignored.some((entry) => oldSamePapers(entry, ids)))
    }
    expect(ignoredGroupKey(['b', 'a'])).toBe(ignoredGroupKey(['a', 'b']))
  })

  it('the browser builds the index once and looks it up', () => {
    const src = read('src/components/DupesView.tsx')
    expect(src).toContain('ignoredGroupKeys(ignored)')
    expect(src).toContain('goneKeys.add(g.key)')
    expect(src).toContain('const isIgnored = (g: DupeGroup) => goneKeys.has(g.key)')
    expect(src).not.toContain('ignoredKeys.has(ignoredGroupKey(idsOf(g)))')
    expect(src).not.toContain('ignored.some(')
    expect(src).not.toContain('samePapers')
    expect(src.indexOf('const { open, put, goneKeys }')).toBeGreaterThan(-1)
  })

  it('the pure rule is in the node project whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('src/lib/ignoredGroups.ts')
  })
})

describe('a quiet start-up pass leaves a bounded, named trace', () => {
  it('subjects are safe to print and the summary stays bounded', () => {
    expect(skipSubject('client: Error: token expired')).toBe('client')
    expect(skipSubject('annotations: bad table')).toBe('annotations')
    expect(skipSubject('no colon here')).toBe('no colon here')
    expect(skipSubject('   ')).toBe('unknown')
    const skipped = [
      'client: refused',
      'annotations: refused',
      'doc-1: refused',
      'doc-2: refused',
      'doc-1: refused again'
    ]
    const s = summarizeAnnotationSkips(skipped)
    expect(s.count).toBe(5)
    expect(s.subjects).toEqual(['client', 'annotations', 'doc-1'])
    expect(s.subjects.length).toBe(ANNOTATION_SKIP_SUBJECTS_SHOWN)
    expect(summarizeAnnotationSkips([])).toEqual({ count: 0, subjects: [] })
  })

  it('the start-up pull has a ceiling and its catch has a name', () => {
    expect(STARTUP_SYNC_TIMEOUT_MS).toBe(120000)
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('raceWithTimeout(window.api.sync(false), STARTUP_SYNC_TIMEOUT_MS)')
    expect(hook).toContain('summarizeAnnotationSkips(')
    expect(hook).toContain('r?.skipped ?? [], r?.skippedTotal')
    expect(hook).toContain('ignoreFailure(FAILURE.startupAnnotationSync')
    expect(hook).toContain('quiet start-up pull did not finish')
    expect(hook).toContain('quiet start-up marks pass skipped')
    // Still exactly one call: the smoke run's wiring detector counts it.
    expect((hook.match(/syncAnnotationsAtStart\(/g) ?? []).length).toBe(1)
    expect(read('tsconfig.node.json')).toContain('src/lib/annotationSyncSkips.ts')
  })
})

describe('a confirmation cannot erase what was drawn while it was open', () => {
  it('the delete path sends an intent to the chain head and uses its fresh row', () => {
    const app = readAppSource(read)
    const asked = app.indexOf('const go = await askConfirm({')
    const edit = app.indexOf('await editAnnotations({')
    expect(asked).toBeGreaterThan(-1)
    expect(edit).toBeGreaterThan(asked)
    expect(app).toContain('const rows = answer.rows')
    expect(app).toContain('replaceScopedRows(v.anns, mark.docId, rows)')
    expect(app).toContain('const remoteId = answer.removed?.remoteId')
    expect(app).not.toContain('const fresh = await readAnnotationTable()')
    expect(app).not.toContain('const next = fresh.filter((a) => a.id !== id)')
    expect(read('electron/main/ipc/marks.ts')).toContain('annotationEditRemoved(current, edit)')
  })
})

describe('a refused upload is part of the answer', () => {
  it('the count is collected inside the pool and printed as a whole sentence', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('let failed = 0')
    expect(hook).toContain('failed++')
    expect(hook).toContain("statusLine('云端 {n} 条 · 新上传 {pushed} 条'")
    expect(hook).toContain("statusLine('云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去'")
    expect(hook).toContain('if (failed) {')
  })

  it('the new sentence is translated with all three numbers', () => {
    const key = '云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去'
    expect(translatedKeys()).toContain(key)
    expect(makeTranslator('en')(key, { n: 9, pushed: 2, failed: 3 }))
      .toBe('9 in the cloud · 2 newly uploaded · 3 could not be uploaded and will be retried')
    expect(makeTranslator('zh')(key, { n: 9, pushed: 2, failed: 3 }))
      .toBe('云端 9 条 · 新上传 2 条 · 3 条没传上去')
  })
})

describe('the annotation table is not cloned twice at the IPC wall', () => {
  it('the store exposes a distinct-id read and cached rows', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('export function annotationStartSnapshot(): AnnotationStartSnapshot')
    expect(store).toContain('export function annotationDocIds(): string[]')
    expect(store).toContain('export function readAnnotationRows(): Annotation[]')
  })

  it('the start-up handler and the load channel take those doors', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('const start = annotationStartSnapshot()')
    expect(marks).toContain('docIds = start.docIds')
    expect(marks).toContain("ipcMain.handle('annotations:load', async () => await readAnnotationRowsAsync())")
    expect(marks).not.toContain("loadAnnotations().map((a) => a.docId)")
    // The start-up pass writes one fresh-read transform per paper.
    expect(marks).toContain('queueAnnotationsTransform((fresh) => markPushedMany(fresh, pushedNow), docId)')
    expect(marks).not.toContain('saveAnnotations(')
  })

  it('the three renderer read doors do not parse the table synchronously', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain("ipcMain.handle('notes:load', async () => await loadNotesAsync())")
    expect(marks).toContain("ipcMain.handle('reading:load', async () => await loadReadingAsync())")
    expect(marks).not.toContain("ipcMain.handle('notes:load', () => loadNotes())")
    expect(marks).not.toContain("ipcMain.handle('reading:load', () => loadReading())")
  })
})

describe('remaining silent paths and interface details', () => {
  it('a refused metadata guess is named in the main process', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("[mendeley-ng] doc:importPdf metadata patch was refused:")
    expect(docs).not.toContain('a bad guess is not worth failing the import over */')
  })

  it('a PDF link no longer carries an untranslated Chinese label', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).not.toContain('第 ${page} 页')
    expect(links).not.toContain('title: string')
    expect(links).toContain('out.push({ ...box, page })')
    expect(read('src/components/PdfViewer.tsx')).toContain("t('跳到第 {n} 页'")
  })

  it('metadata widths live in CSS so a narrow pane can wrap', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    const css = read('src/styles/details.css')
    expect(panel).not.toContain("style={{ display: 'flex', gap: 8 }}")
    expect(panel).not.toContain("style={{ flex: 1 }}")
    expect(panel).toContain('className="field-row"')
    expect(panel).toContain('className="folder-chips"')
    for (const rule of ['.field-row', '.field--grow', '.field--year', '.field--date', '.field--short', '.field--pages', '.folder-chips']) {
      expect(css).toContain(rule)
    }
    expect(css).toContain('flex-wrap: wrap')
    expect(css).toContain('min-width: 0')
  })
})
