import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { isTypingFocus } from '../src/lib/keyboardScope'

/** Source-string guards for the shortcuts that must not cross a focus or
 *  a phase boundary.  The behaviour itself lives in an Electron window, so
 *  these pin the wiring the smoke run cannot reach without a free instance. */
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

describe('text fields keep their own shortcuts', () => {
  it('library undo and citation-copy stop at a text field, not at a button', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    expect(app).toMatch(
      /if \(isTypingFocus\(e\.target\)\) return\s+if \(\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'z'/
    )
    expect(app).toContain('const claimed = isClaimedFocus(e.target)')
    expect(app).toContain("e.shiftKey && (e.key === 'C' || e.key === 'c')")
    expect(isTypingFocus({ tagName: 'INPUT' })).toBe(true)
    expect(isTypingFocus({ tagName: 'BUTTON' })).toBe(false)
    expect(isTypingFocus({ tagName: 'DIV', isContentEditable: true })).toBe(true)
  })

  it('find-in-pdf leaves the window alone when the pane is not mounted', () => {
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain('if (!paneRef.current) return')
    expect(find).toContain('if (!mine && !findOpen) return')
  })

  it('every index-changing command ends the search wait', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    const bumps = ft.match(/setFtEpoch\(\(e\) => e \+ 1\)/g) ?? []
    expect(bumps.length).toBeGreaterThanOrEqual(4)
  })

  it('a rejected index command reaches a visible failure line', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    expect(ft.match(/onError\(e\)/g) ?? []).toHaveLength(3)
    expect(ft).not.toContain('catch((_e: unknown)')
    expect(read('src/lib/hooks/useSearchControls.ts')).toContain("tr('索引操作失败')")
    expect(read('src/lib/hooks/useSearchControls.ts')).toContain('useFullText(view.kind === \'fulltext\', reportIndexFailure)')
  })

  it('the document language follows the in-app language', () => {
    expect(read('src/lib/hooks/useConfig.ts')).toContain(
      "document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'"
    )
  })
})

describe('a slow or failing action cannot leave the window stuck', () => {
  it('a rejected PDF download still releases the busy button', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const download = viewer.slice(viewer.indexOf('const download = async ()'))
    expect(download).toContain('try {')
    expect(download).toContain('catch (e)')
    expect(download).toContain('finally')
    expect(download).toContain('setBusy(false)')
  })

  it('imports are gated and reported by what actually landed', () => {
    const app = read('src/lib/hooks/useLibraryImport.ts')
    expect(app).toContain('const importing = useRef(false)')
    expect(app).toContain('if (importing.current)')
    expect(app).toContain('importing.current = false')
    expect(app).toContain('if (finished) flashImport(finished, IMPORT_FINISHED_MESSAGE_VISIBLE_MS)')
    expect(app).toContain('importStop.current = false')
    expect(app).toContain('setImportRun(null)')
  })

  it('the confirm box is served by the queue, not one writable slot', () => {
    const app = readAppSource(read)
    expect(app).toContain('createConfirmQueue<ConfirmRequest>(setConfirm)')
    expect(app).toContain('confirmQueue.current.settle(true)')
    expect(app).toContain('confirmQueue.current.settle(false)')
    expect(app).toContain('setFailureSink(null)')
  })

  it('an empty filter cannot disable the way out of the library', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('disabled={!p.docs.length}')
    expect(toolbar).not.toContain('disabled={!p.filtered.length}')
    expect(read('src/lib/hooks/useLibraryExport.ts')).toContain('const exportTarget = target.length ? target : docs')
  })

  it('the first-run guide is translated and a result card is double-clickable', () => {
    expect(read('src/components/SetupGuide.tsx')).toContain('const t = useI18n()')
    expect(read('src/components/SearchResults.tsx')).toContain('{...READ_ON_DOUBLE_CLICK_PROPS}')
  })
})

describe('a click names itself and a key has somewhere to go', () => {
  it('folder and file actions go through the guarded runner', () => {
    const app = readAppSource(read)
    expect(app).toContain('createActionGuard<string>')
    for (const what of ['重命名文件夹', '删除文件夹', '移动文件夹', '重命名本地 PDF']) {
      expect(app).toContain(`actionGuard.run('${what}'`)
    }
    expect(app).toContain('const folderBatch = (list: Doc[], folderId: string')
    expect(app).toContain("actionGuard.attempt('检查更新'")
  })

  it('the deferred list says when it is catching up with the box', () => {
    const app = readAppSource(read)
    expect(app).toContain('useDeferredValue(query)')
    expect(app).toContain('query: deferredQuery')
    expect(app).toContain('searching={deferredQuery !== query}')
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("t('正在筛选…')")
    expect(toolbar).toContain('aria-busy={p.searching || undefined}')
  })

  it('dropdowns own their keys and dialogs keep Tab inside', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('menuKeyAction(e.key)')
    expect(menu).toContain('nextMenuIndex(items, active, action)')
    expect(menu).toContain('className="menu-note"')
    for (const p of [
      'src/components/ConfirmDialog.tsx',
      'src/components/AskDialog.tsx',
      'src/components/Settings.tsx',
      'src/components/BatchEdit.tsx'
    ]) {
      expect(read(p)).toContain('useDialogFocus(')
    }
  })

  it('an empty metadata search offers the shorter way into the PDFs', () => {
    const app = readAppSource(read)
    expect(app).toContain('const searchInFullText = (q: string)')
    expect(app).toContain("translator('用这个词搜 PDF 正文')")
    expect(app).toContain("translator('只清空筛选')")
  })
})

describe('a failure names itself without showing the exception', () => {
  it('every config write hands the error to the app, in the app language', () => {
    expect(read('src/lib/configWrite.ts')).toContain('reporter?.(e)')
    expect(read('src/lib/configWrite.ts')).toContain('failureDetail(e)')
    expect(read('src/lib/configWrite.ts')).not.toContain('String(e)')
    // The wording lives in App, which owns the translator. The reporter is
    // installed once, so it reads the live translator through its ref
    // instead of forcing the whole subscription effect to re-run.
    expect(readAppSource(read)).toContain("friendlyError(e, tr('设置未能保存'), tr)")
    expect(readAppSource(read)).toContain('const tr = translatorRef.current')
  })

  it('undo and annotation sync report a cause, not String(e)', () => {
    expect(read('src/lib/hooks/useUndo.ts')).not.toContain('String(e)')
    expect(read('src/lib/hooks/useUndo.ts')).toContain('onError(e)')
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).not.toContain('String(e)')
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).toContain('describeFailure?')
    expect(read('src/components/PdfViewer.tsx')).toContain(
      'describeFailure: (e, what) => friendlyError(e, t(what), t)'
    )
  })

  it('the details pane translates its labels and colours the outcome, not the text', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const t = useI18n()')
    expect(panel).toContain("className={'meta-note ' + msg.kind}")
    const css = read('src/styles/details.css')
    expect(css).toContain('.meta-note.ok { color: var(--ok); }')
    expect(css).toContain('.meta-note.err { color: var(--err); }')
    expect(panel).not.toContain("msg.startsWith('已')")
    expect(panel).not.toContain('String(e)')
    expect(panel).toContain('useState(false)')
    expect(panel).toContain('className="technical-details"')
    expect(panel).toContain("t('笔记（只存在本机，不会同步到云端）')")
  })

  it('a references fault is a retryable banner, not a replacement for the results', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('className="refs-error"')
    expect(refs).toContain('title={errorDetail || undefined}')
    expect(refs).toContain('onClick={onRetry}')
    const app = readAppSource(read)
    expect(app).toContain('errorDetail={refsErrorDetail}')
    expect(app).toContain('onRetry={panes.onRefsRetry}')
    expect(app).toContain('setRefsRetry((n) => n + 1)')
  })
})

describe('a right-click menu owns its keys and never translates reader data', () => {
  it('uses the same pure navigation rules as the toolbar dropdown', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('menuKeyAction(e.key)')
    expect(menu).toContain('nextMenuIndex(items, active, action)')
    expect(menu).toContain('opener.current?.focus()')
    expect(menu).toContain('itemRefs.current[next]?.focus()')
    expect(menu).toContain('className="row-menu-head" title={head}')
    // Only the menu's own name is translated. The heading is a paper title or
    // a counted label already translated by the caller, and must never pass
    // through the dictionary a second time.
    expect(menu).toContain("aria-label={t('行操作菜单')}")
    expect(menu).not.toContain('t(head)')
    expect(menu).not.toContain('translator(')
  })

  it('builds counted labels from dictionary keys', () => {
    const app = read('src/lib/hooks/useDocumentMenu.ts')
    expect(app).toContain("translator(base + '（{n} 条）'")
    expect(app).toContain("translator('移出「{name}」', { name: currentFolder.name })")
  })

  it('the three cards say when they are open and give Escape its focus back', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect((toolbar.match(/aria-expanded=\{p\./g) ?? []).length).toBe(3)
    for (const card of ['FilterMenu.tsx', 'SortMenu.tsx', 'ColumnPicker.tsx']) {
      const src = read('src/components/' + card)
      expect(src).toContain('onKeyDown={onCardKey}')
      expect(src).toContain('role="dialog"')
      expect(src).toContain('tabIndex={-1}')
      expect(src).toContain('usePopoverFocus(anchor, card)')
    }
    // The saved-view row is no longer an ARIA button: its ✕ delete button
    // was hidden from screen readers by children-presentational. The apply
    // press is a native button with the same keyboard and focus promise.
    const picker = read('src/components/ColumnPicker.tsx')
    expect(picker).toContain('className="ol-row-open"')
    expect(picker).not.toContain('role="button"')
    expect(read('src/styles/overlays.css')).toContain('.col-views .ol-row-open {')
  })
})

describe('a long action has a way out and a short action says it worked', () => {
  it('add-by-identifier has progress, a stop, a finally and a retry of failures', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain('const MAX_QUERIES = 200')
    expect(view).toContain('stopRef.current = false')
    // The bar goes through one publisher; a completion count is monotone even
    // when three lanes finish out of order.
    expect(view).toContain('createCatalogProgressPublisher')
    expect(view).toContain("(done, total) => publishProgress({ done, total, phase: 'resolve' })")
    expect(view).toContain("(done, total) => publishProgress({ done, total, phase: 'add' })")
    expect(view).toContain('setPicked(failedKeys)')
    expect(view).toContain('describeActionFailure(e, t)')
    // resolve, add, and the per-line retry each have their own unlock path.
    expect(view).toContain('const retryOne = async (qi: number) =>')
    expect(view).toContain('setRetrying(null)')
    expect((view.match(/finally \{/g) ?? []).length).toBe(3)
  })

  it('the setup guide can be reopened and the update card says what changed', () => {
    expect(read('src/components/Toolbar.tsx')).toContain("label: t('接入 Mendeley 账号…')")
    expect(read('src/components/AppHeader.tsx')).toContain('onSetup={chrome.onSetup}')
    expect(read('src/lib/hooks/useToolbarActions.ts')).toContain('onSetup: () => chromeLive.current.setShowSetup(true)')
    expect(read('src/components/UpdatePrompt.tsx')).toContain("t('更新日志 ↗')")
    expect(read('src/components/AppHeader.tsx')).toContain("PROJECT_URL + '/releases'")
  })

  it('copying the annotation list answers with the copied state', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain("flashCopied(tr('已复制'), 1800)")
    expect(notes).toContain('{copied ?? tr(\'复制列表\')}')
  })
})
