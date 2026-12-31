/**
 * The twenty-sixth review pass: undo batches that report what they actually
 * changed, a highlight that is not announced when its write failed, one
 * whole-library export at a time, a question before the page budget voids an
 * index, and the last few main-thread / unmount costs. These are source guards
 * because the DOM paths are driven by the real-library smoke run; the one pure
 * numeric rule (the cap on unused skip reasons) is exercised in refs-index.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('an undo is a batch with a visible answer', () => {
  it('both undo paths use the bounded pool and report partial failure', () => {
    const app = readAppSource(read)
    expect((app.match(/reportBatch\('已撤销', /g) ?? []).length).toBe(2)
    expect((app.match(/batchProgress\('正在撤销', /g) ?? []).length).toBe(2)
    expect(app).toContain("(done, total) => batchProgress('正在撤销', done, total)")
    expect(app).toContain('const back = await runBatch(')
    expect(app).toContain('const undoValues = new Map(list.map((d, i) => [d.id, prev[i] ?? null]))')
    expect(app).not.toContain('patchDoc(d.id, { [field]: prev[i] ?? null })')
    expect(app).not.toContain('.catch(() => null)\n        )')
    const flagsUndo = app.slice(app.indexOf("translator('{label} {n} 条'"), app.indexOf('const applyBatchEdit ='))
    expect(flagsUndo).toContain('reportBatch(')
    expect(flagsUndo).toContain('runBatch(')
  })

  it('the two new sentences have English answers', () => {
    expect(keys.has('正在撤销')).toBe(true)
    expect(keys.has('已撤销')).toBe(true)
    expect(en('正在撤销')).toBe('Undoing')
    expect(en('已撤销')).toBe('Undone')
  })
})

describe('a write that did not land is not described as a success', () => {
  it('commitHighlight returns null when the queue reports a failure', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain("const saved = await enqueueEdit({ kind: 'add', docId, annotation: a }, docId)")
    expect(hook).toContain('if (!saved) return null')
    expect(hook.indexOf('if (!saved) return null')).toBeLessThan(hook.indexOf('if (alive.current && docIdRef.current === docId) setSel(a.id)'))
  })

  it('one annotation asks for its page size once, not once per rectangle', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    const block = hook.slice(hook.indexOf('const posFor'), hook.indexOf('const commitHighlight'))
    expect(block).toContain('const s = await o.sizeOf(a.page)')
    expect(block).toContain('if (!s) return []')
    expect(block).toContain('return a.rects.map((r) => rectToPos(r, a.page, s))')
    expect(block).not.toContain('for (const r of a.rects)')
  })
})

describe('the longest export has exactly one run', () => {
  it('the hook gates the second call and tells the menu why it is disabled', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('const leaveBusyRef = useRef(false)')
    expect(hook).toContain('if (leaveBusyRef.current) return')
    expect(hook).toContain('setLeaveBusy(true)')
    expect(hook).toContain('leaveBusyRef.current = false')
    expect(hook).toContain('    leaveBusy,')
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('disabled: p.leaveBusy')
    expect(toolbar).toContain("t('上一次导出还在进行，可以在进度条上停止它')")
    expect(read('src/components/AppHeader.tsx')).toContain('leaveBusy={leaveBusy}')
    expect(keys.has('上一次导出还在进行，可以在进度条上停止它')).toBe(true)
  })

  it('the named duration still has exactly one call site in this hook', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect((hook.match(/\bEXPORT_LIBRARY_MESSAGE_VISIBLE_MS\b/g) ?? []).length).toBe(2)
  })
})

describe('the most expensive setting asks first', () => {
  it('changing the page budget goes through the confirmation queue', () => {
    const app = read('src/lib/hooks/useLibraryPreferences.ts')
    const block = app.slice(app.indexOf('const changeFtPages'), app.indexOf('const selectCiteStyle ='))
    expect(block).toContain('if (next === ftPages) return')
    expect(block).toContain("title: '把每篇索引页数改成 {pages}？'")
    expect(block).toContain("formatFullTextPageBudget(next, translator('全部'))")
    expect(block).toContain("ok: '改页数并重建'")
    expect(block).toContain('if (!go) return')
    expect(block.indexOf('const go = await askConfirm({')).toBeLessThan(block.indexOf('actionGuard.run('))
    expect(block).toContain("await writeConfig({ ftPages: next })")
  })

  it('the smoke run answers the new question on both budget commits', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('const answerBudgetConfirm = async () =>')
    expect(smoke).toContain('.confirm-modal .modal-acts button.danger')
    expect((smoke.match(/await answerBudgetConfirm\(\)/g) ?? []).length).toBe(2)
  })

  it('the whole question is in the dictionary', () => {
    for (const key of [
      '把每篇索引页数改成 {pages}？',
      '现有的全文索引会丢掉，要重新建一次才能搜到 PDF 正文。书目、笔记和标注不受影响。',
      '改页数并重建',
      '先不改'
    ]) expect(keys.has(key)).toBe(true)
    expect(en('把每篇索引页数改成 {pages}？', { pages: '5' })).toBe('Change the page budget to 5?')
  })
})

describe('the main process does less work for the same answers', () => {
  it('the reference skip list is bounded and exported as a rule', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('export const MAX_REFS_SKIPPED = 30')
    expect(src).toContain('if (!reason || skipped.length >= MAX_REFS_SKIPPED) continue')
  })

  it('the PDF trust guard caches by library identity and directory', () => {
    const src = read('electron/main/ipc/system.ts')
    const block = src.slice(src.indexOf('let pdfGuardCache: PdfGuardCache'), src.indexOf('export function registerSystemIpc'))
    expect(block).toContain('pdfGuardCacheHit(pdfGuardCache, lib, cfg.pdfDir)')
    expect(block).toContain('pdfGuardCache = { lib, pdfDir: cfg.pdfDir, allowed }')
    expect(block).not.toContain('PDF_GUARD_TTL_MS')
    expect(block).toContain('async function libraryPdfGuard(): Promise<(p: string) => boolean>')
    const rule = read('shared/pdfGuardCache.ts')
    expect(rule).toContain('cache.lib !== lib')
    expect(rule).toContain('cache.pdfDir !== pdfDir')
  })

  it('a manual sync reuses the rows it just wrote', () => {
    const app = readAppSource(read)
    expect(app).toContain('fetchMissingPdfsAfterSync(false, r.docs)')
    expect(app).toContain('syncedDocs?: Doc[]')
    expect(app).toContain('fetchMissingPdfsAfterSync(true, docs)')
    expect(app).toContain('await batchDownload(need, quiet)')
  })

  it('the reader callback no longer depends on the folder tree', () => {
    const app = read('src/lib/hooks/usePaperTabs.ts')
    expect(app).toContain('const readerFolderRef = useRef({ folderId, folders })')
    expect(app).toContain('readerFolderRef.current = { folderId, folders }')
    expect(app).toContain('}, [openPaper])')
    expect(app).toContain('const d = docsByIdRef.current.get(id)')
  })

  it('closing the reader ends an in-flight find walk', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    const from = hook.indexOf('const focusFrame = useRef')
    const block = hook.slice(from, from + 900)
    expect(block).toContain('scan.current?.cancel()')
    expect(hook).toContain('return () => {\n      cache.retire()\n      textCache.current = null\n    }\n  }, [o.docKey])')
    expect(block).toContain('}, [])')
  })
})

describe('the remaining visual gaps are closed on the shared baselines', () => {
  it('a put-aside duplicate group does not dim its text', () => {
    const css = read('src/styles/overlays.css')
    const block = css.slice(css.indexOf('.dupe-gone '), css.indexOf('/* the sort card'))
    expect(block).not.toContain('opacity')
    expect(block).toContain('border-left: 3px solid var(--accent)')
  })

  it('the right-click menu names destructive items and keeps the 26px target', () => {
    const css = read('src/styles/settings.css')
    expect(css).toContain('min-height: 26px;')
    expect(css).toContain('.row-menu-item.danger {')
    expect(css).toContain('.row-menu-item.danger:hover:not(:disabled) {')
    expect(css).toContain('background: var(--danger-bg)')
  })

  it('composite rows answer a press, not only a hover', () => {
    expect(read('src/styles/overlays.css')).toContain('.notes-row:active {')
    expect(read('src/styles/first-run.css')).toContain(".cand-row:active:not([aria-disabled='true']) {")
  })

  it('the longest clipped pane-head sentences carry their whole text', () => {
    expect(read('src/components/DupesView.tsx')).toContain('className="pane-head-stat" title={headStat}')
    expect(read('src/components/DupesView.tsx')).toContain('className="pane-warn" title={titleOnlyWarn}')
    expect(read('src/components/TrashView.tsx')).toContain('className="pane-head-stat" title={headStat}')
  })
})
