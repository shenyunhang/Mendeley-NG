/**
 * An eighth pass over the boundaries that outlive the press that created them:
 * the custom protocol's unbounded pathname, three annotation doors whose
 * per-row caps never bounded the whole write, the two async entries whose
 * rejections reached the generic banner, and the last described live regions.
 *
 * Value-for-value answers first, then source-string guards at the wiring
 * points. No browser, no Electron window, no real library.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  isAnnotationRowAllowed,
  isAnnotationTableAllowed,
  isWithinLength,
  MAX_ANNOTATION_ROWS,
  MAX_ANNOTATION_ROW_ID_LENGTH,
  MAX_ANNOTATION_ROW_TEXT,
  MAX_ANNOTATION_TOTAL_TEXT,
  MAX_EXPORT_PATH_LENGTH,
  MAX_NOTE_TEXT
} from '../shared/ipcInputCaps'
import {
  isAnnotationEditAllowed,
  MAX_ANNOTATION_EDIT_ID_LENGTH
} from '../shared/annotationEdit'
import {
  isAnnotationSyncIntentAllowed,
  MAX_ANNOTATION_SYNC_CLOUD,
  MAX_ANNOTATION_SYNC_TOTAL_TEXT
} from '../shared/annotationSyncIntent'
import { FAILURE } from '../shared/failures'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const row = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a',
  docId: 'paper-1',
  type: 'highlight',
  page: 1,
  rects: [],
  ...extra
})

describe('one whole annotation write has one text budget', () => {
  it('the budget shares its number with the export payload cap', () => {
    expect(MAX_ANNOTATION_TOTAL_TEXT).toBe(2 * 64 * 1024 * 1024)
    expect(MAX_ANNOTATION_SYNC_TOTAL_TEXT).toBe(MAX_ANNOTATION_TOTAL_TEXT)
    expect(MAX_ANNOTATION_SYNC_CLOUD).toBe(MAX_ANNOTATION_ROWS)
  })

  it('ordinary rows and sparse rows keep exactly the old verdict', () => {
    for (const items of [
      [],
      [{}],
      [row()],
      [row(), row({ note: 'a note', pos: [{ page: 1, x: 0, y: 0 }] })],
      new Array(MAX_ANNOTATION_ROWS).fill({})
    ]) {
      expect(isAnnotationTableAllowed(items)).toBe(true)
    }
    expect(isAnnotationTableAllowed(null)).toBe(false)
    expect(isAnnotationTableAllowed('rows')).toBe(false)
    expect(isAnnotationTableAllowed(new Array(MAX_ANNOTATION_ROWS + 1).fill({}))).toBe(false)
    expect(isAnnotationTableAllowed([row(), row(), row(), row()], 3)).toBe(false)
    expect(isAnnotationTableAllowed([row()], Number.NaN)).toBe(true)
    expect(isAnnotationTableAllowed([row()], Infinity)).toBe(true)
    expect(isAnnotationTableAllowed([row()], 0)).toBe(true)
  })

  it('a custom small budget refused the sum, not just the longest row', () => {
    const two = [{ text: 'x'.repeat(40) }, { text: 'y'.repeat(40) }]
    expect(isAnnotationTableAllowed(two, MAX_ANNOTATION_ROWS, 80)).toBe(true)
    expect(isAnnotationTableAllowed(two, MAX_ANNOTATION_ROWS, 79)).toBe(false)
    expect(isAnnotationTableAllowed(two, MAX_ANNOTATION_ROWS, 0)).toBe(true)
    expect(isAnnotationTableAllowed(two, MAX_ANNOTATION_ROWS, Number.NaN)).toBe(true)
  })

  it('the sum walks every field the row door bounds, including the id-shaped ones', () => {
    const caps = read('shared/ipcInputCaps.ts')
    const walk = caps.slice(caps.indexOf('const ANNOTATION_ROW_TEXT_CAPS'), caps.indexOf('export function isAnnotationRowAllowed'))
    for (const key of ['id', 'docId', 'type', 'color', 'created', 'remoteId', 'text', 'note']) {
      expect(walk).toContain(`['${key}'`)
    }
    const many = [{ created: 'c'.repeat(30), remoteId: 'r'.repeat(30) }]
    expect(isAnnotationTableAllowed(many, MAX_ANNOTATION_ROWS, 60)).toBe(true)
    expect(isAnnotationTableAllowed(many, MAX_ANNOTATION_ROWS, 59)).toBe(false)
  })

  it('a legal row at every per-row cap is still refused by the default budget', () => {
    const atCap = row({
      text: 't'.repeat(MAX_ANNOTATION_ROW_TEXT),
      note: 'n'.repeat(MAX_NOTE_TEXT)
    })
    expect(isAnnotationRowAllowed(atCap)).toBe(true)
    expect(isAnnotationTableAllowed([atCap], MAX_ANNOTATION_ROWS, MAX_ANNOTATION_TOTAL_TEXT)).toBe(true)
    // 410 such rows are legal one row at a time and exceed the one-write budget.
    const rows = new Array(410).fill(atCap)
    expect(isAnnotationTableAllowed(rows)).toBe(false)
  })
})

describe('both scoped annotation doors use the same id shape as the table door', () => {
  it('the edit door refuses an overlong created or remoteId', () => {
    const edit = (extra: Record<string, unknown>) => ({
      kind: 'add',
      docId: 'paper-1',
      annotation: { ...row(), ...extra }
    })
    expect(isAnnotationEditAllowed(edit({}))).toBe(true)
    expect(isAnnotationEditAllowed(edit({ created: '2026-01-01', remoteId: 'cloud-1' }))).toBe(true)
    expect(MAX_ANNOTATION_EDIT_ID_LENGTH).toBe(MAX_ANNOTATION_ROW_ID_LENGTH)
    const tooLong = 'x'.repeat(MAX_ANNOTATION_EDIT_ID_LENGTH + 1)
    expect(isAnnotationEditAllowed(edit({ created: tooLong }))).toBe(false)
    expect(isAnnotationEditAllowed(edit({ remoteId: tooLong }))).toBe(false)
    expect(isAnnotationEditAllowed(edit({ created: 12 }))).toBe(false)
  })

  it('the sync door refuses an overlong created and counts the doubled cloud text', () => {
    const intent = (cloud: unknown[]) => ({ docId: 'paper-1', cloud, uploaded: [] })
    const normal = { id: 'c1', type: 'highlight', text: 'a highlight', created: '2026-01-01' }
    expect(isAnnotationSyncIntentAllowed(intent([normal]))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, created: 'x'.repeat(MAX_ANNOTATION_EDIT_ID_LENGTH + 1) }]))).toBe(false)
    const many = new Array(MAX_ANNOTATION_SYNC_CLOUD).fill({
      id: 'c',
      type: 'highlight',
      text: 'x'.repeat(MAX_ANNOTATION_ROW_TEXT)
    })
    expect(isAnnotationSyncIntentAllowed(intent(many))).toBe(false)
    const src = read('shared/annotationSyncIntent.ts')
    expect(src).toContain('totalText += 2 * row.text.length')
    expect(src).toContain('if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false')
  })
})

describe('the last unbounded path strings are bounded before their first copy', () => {
  it('the protocol handler bounds both the raw and the decoded pathname', () => {
    const main = read('electron/main/index.ts')
    expect(main).toContain("import { MAX_EXPORT_PATH_LENGTH, isWithinLength } from '../../shared/ipcInputCaps'")
    expect(main).toContain('if (!isWithinLength(u.pathname, MAX_EXPORT_PATH_LENGTH))')
    expect(main).toContain('if (!isWithinLength(p, MAX_EXPORT_PATH_LENGTH))')
    expect(main.indexOf('isWithinLength(p, MAX_EXPORT_PATH_LENGTH')).toBeLessThan(main.indexOf('await knownLocalPdfsAsync()'))
    expect(main.indexOf('isWithinLength(p, MAX_EXPORT_PATH_LENGTH')).toBeLessThan(main.indexOf('pathToFileURL(p).href'))
    expect(isWithinLength('x'.repeat(MAX_EXPORT_PATH_LENGTH + 1), MAX_EXPORT_PATH_LENGTH)).toBe(false)
  })

  it('the save dialog bounds the suggested name before String, basename and join', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('const nameText = isWithinLength(name, MAX_EXPORT_PATH_LENGTH) ? String(name ?? \'\') : \'\'')
    expect(system.indexOf('const nameText =')).toBeLessThan(system.indexOf("path.basename(nameText.replace"))
    expect(system.indexOf("path.join(cfg.exportDir")).toBeGreaterThan(system.indexOf('const safeName ='))
  })
})

describe('discarded async answers get a named catch at every entry', () => {
  it('the two sync entries and the four action entries name their failure', () => {
    const app = readAppSource(read)
    expect(app).toContain('onSync: (full: boolean) => void chromeLive.current.syncAndFetchPdfs(full).catch(')
    expect(app).toContain('onClick={() => void syncAndFetchPdfs(err.full).catch(')
    // The once-built chrome delegate reads the live translator ref, so two
    // entries still call translator() directly and one goes through the ref.
    expect((app.match(/translator\('同步失败'\)/g) ?? [])).toHaveLength(2)
    expect(app).toContain("translatorRef.current('同步失败')")
    expect(app).toContain('const batchTrash = () => void trashDocs(selectedDocs).catch(')
    expect(app).toContain("translator('移入回收站失败')")
    expect(app).toContain('onClick={() => void copyCitation(selectedDocs).catch(')
    expect(app).toContain('onClick={() => void batchDownload(selectedDocs).catch(')
  })

  it('the download run has a catch as well as its finally', () => {
    const app = read('src/lib/hooks/usePdfDownloads.ts')
    const run = app.slice(app.indexOf('const batchDownload'), app.indexOf('Both a pull the reader asked for'))
    expect(run).toContain('} catch (e) {')
    expect(run).toContain('if (!quiet) setErr(friendlyError(e, translator(\'下载 PDF\'), translator))')
    expect(run.indexOf('} catch (e) {')).toBeLessThan(run.indexOf('} finally {'))
    expect(run).toContain('void batchDownload(next).catch(')
    expect(run).toContain('ignoreFailure(FAILURE.queuedPdfDownload, e)')
    expect(FAILURE.queuedPdfDownload).toBe('a queued PDF download restart is best effort')
  })
})

describe('described cap lines are not live regions, and presses keep contrast', () => {
  const described: [string, string][] = [
    ['src/components/AddByIdView.tsx', 'id="paste-cap-hint"'],
    ['src/components/AskDialog.tsx', 'id="ask-cap-hint"'],
    ['src/components/BatchEdit.tsx', 'id="be-cap-hint"'],
    ['src/components/DetailsPanel.tsx', 'id="abstract-cap-hint"'],
    ['src/components/DetailsPanel.tsx', 'id="notes-cap-hint"'],
    ['src/components/DetailsPanel.tsx', 'id="all-fields-cap-hint"'],
    ['src/components/FolderTree.tsx', 'id={FOLDER_RENAME_CAP_HINT_ID}'],
    ['src/components/PdfViewer.tsx', 'id="pdf-note-cap-hint"'],
    ['src/components/PdfViewer.tsx', 'id="pdf-find-cap-hint"'],
    ['src/components/SetupGuide.tsx', 'id="setup-cred-cap-hint"']
  ]

  it('each described source keeps its aria-describedby target but drops the live role', () => {
    for (const [file, id] of described) {
      const src = read(file)
      const at = src.indexOf(id)
      expect(at, file).toBeGreaterThan(0)
      const tag = src.slice(at, src.indexOf('>', at) + 1)
      expect(tag, file).toContain('aria-live="off"')
      expect(tag, file).not.toContain('role="status"')
    }
  })

  it('the two per-keystroke counters are quiet', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    const badge = toolbar.slice(toolbar.indexOf("className={'badge'")).split('</span>')[0]
    expect(badge).toContain('aria-live="off"')
    expect(badge).not.toContain('role="status"')
    expect(read('src/components/PdfViewer.tsx')).toContain('<span className="find-count" aria-live="off" title={findCountLine}>')
    expect(read('src/components/PdfViewer.tsx')).not.toContain('<span className="find-count" role="status"')
  })

  it('the two remaining press wells re-point the dim text token', () => {
    const css = read('src/styles/overlays.css')
    const title = css.slice(css.indexOf('.ft-title:active {')).split('}')[0]
    const more = css.slice(css.indexOf('.ft-more:active:not(:disabled) {')).split('}')[0]
    expect(title).toContain('--fg-dim: var(--fg);')
    expect(more).toContain('--fg-dim: var(--fg);')
  })

  it('dismissing the no-local-PDF failure hands the caret to the branch action', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const dismissMsg = (box: HTMLDivElement) =>')
    expect(viewer).toContain(".ft-empty-action:not(:disabled)")
    expect(viewer).toContain('if (wasHere) next?.focus()')
    expect(viewer).toContain('onClick={(e) => dismissMsg(e.currentTarget)}')
  })
})

describe('the queued append uses one persistent id set', () => {
  it('both drains clear the set in the same turn they splice the list', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('const pendingIds = new Set<string>()')
    expect(src).toContain('if (pendingIds.has(d.id)) continue')
    expect(src).not.toContain('new Set(pending.map((p) => p.id))')
    expect((src.match(/pendingIds\.clear\(\)/g) ?? [])).toHaveLength(2)
    expect((src.match(/const queued = pending\.splice\(0\)/g) ?? [])).toHaveLength(2)
  })
})
