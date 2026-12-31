/**
 * Source-level guards for the ninth pass over the renderer.
 *
 * The runtime rules live in their own pure tests and in the smoke run. These
 * assertions hold the wiring that a pure test cannot see: that the reader is
 * memoised *and* handed stable callbacks, that the last unwindowed list uses
 * the shared window, that the pages of a continuous scroll are indexed, and
 * that no press is left without an answer.
 */
import { appFiles, readAppSource } from './appSource'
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

const app = () => readAppSource(read)
const viewer = () => read('src/components/PdfViewer.tsx')
const imp = () => read('src/components/ImportView.tsx')

describe('the reader is memoised and its props do not change on a keystroke', () => {
  it('memo is paired with named callbacks, not inline arrows', () => {
    expect(viewer()).toContain('export default memo(function PdfViewer({')
    const source = app()
    expect(source).toContain('const readerLocalPdf = useCallback(')
    expect(source).toContain('const readerOpenDoc = useCallback(')
    expect(source).toContain('onLocalPdf={readerLocalPdf}')
    expect(source).toContain('onOpenDoc={readerOpenDoc}')
    expect(source).toContain('const openPaper = useCallback(')
    expect(source).toContain('const activatePaper = useCallback(')
    expect(source).not.toContain('onLocalPdf={(id, p) =>')
    expect(source).not.toContain('onOpenDoc={(id) =>')
  })

  it('the continuous scroll indexes marks and hits by page once', () => {
    const source = viewer()
    expect(source).toContain('const annsByPageNumber = useMemo(')
    expect(source).toContain('const findHitsByPage = useMemo(')
    expect(source).toContain('findHitsByPage.get(n) ?? []')
    expect(source).toContain('annsByPageNumber.get(n) ?? NO_PAGE_ANNOTATIONS')
    expect(source).not.toContain('{annsOn(n).map(')
  })

  it('outline and annotation rows are buttons, on the shared size baseline', () => {
    const source = viewer()
    expect(source).toContain('type="button"')
    expect((source.match(/className="ol-row"/g) ?? []).length).toBe(2)
    expect(source).not.toMatch(/<div\s+key={i}\s+className="ol-row"/)
    const css = read('src/styles/pdf.css')
    expect(css).toContain('button.ol-row {')
    expect(css.slice(css.indexOf('button.ol-row {')).slice(0, 240))
      .toContain('min-height: 26px')
    expect(css).toContain('.ol-row:focus-visible {')
  })
})

describe('the import preview is the last list to join the shared window', () => {
  it('uses the same paging rule as the other long panes', () => {
    const source = imp()
    expect(source).toContain("from '../lib/resultPaging'")
    expect(source).toContain('const limit = shownLimit(')
    expect(source).toContain('const more = nextPage(')
    expect(source).toContain('.slice(0, limit).map(')
    expect(source).toContain('className="ft-more-pager"')
    expect(source).toContain('remainingCount(')
    expect(source).toContain('onClick={() => setPage(more)}')
  })

  it('indexes membership and creates entries on a bounded pool', () => {
    const source = imp()
    expect(source).toContain('const pickedSet = useMemo(() => new Set(picked), [picked])')
    expect(source).toContain('const [skip] = useState<Set<number>>')
    expect(source).toContain('pickedSet.has(i)')
    expect(source).toContain('skip.has(i)')
    expect(source).not.toContain('style={skip.includes(i)')
    expect(source).toContain('runStoppableBatch(')
    expect(source).toContain('IMPORT_LANES,')
    expect(source).toContain('() => stopRef.current')
    expect(source).toContain('setProgress(done)')
    expect(source).toContain('shouldPublishProgress(done, picked.length, every)')
    expect(read('src/lib/budgets.ts')).toContain('export const IMPORT_LANES = 3')
  })

  it('the main-process pull starts its three independent reads together', () => {
    const library = read('electron/main/library.ts')
    expect(library).toContain('const foldersAnswer = c.allFolders()')
    expect(library).toContain('const trashAnswer = c.listTrash()')
    expect(library).toContain('const documentsAnswer = c.allDocuments(')
    expect(library).toContain('await Promise.all([')
    expect(read('electron/main/mendeley.ts')).toContain('private refreshPromise: Promise<void> | null = null')
    const exp = read('src/lib/hooks/useExport.ts')
    expect(exp).toContain('await Promise.all([')
    expect(exp).toContain('window.api.loadNotes()')
  })
})

describe('no press is left without an answer', () => {
  it('the acknowledged-action boundary covers the remaining bare calls', () => {
    const source = app()
    expect(source).toContain("from '../openAction'")
    expect(source).toContain("'显示文件失败', translator, setErr")
    expect(source).toContain("'打开文件失败', translator, setErr")
    expect(source).toContain("'复制失败', translator, setErr")
    expect(source).toContain("'安装更新', translator, setErr")
    expect(source).not.toContain('void window.api.revealPdf(')
    expect(source).not.toContain('void window.api.openPdfExternally(')
    expect(source).not.toContain('void window.api.installUpdate()')
    expect(source).not.toContain('void window.api.deferUpdate()')
    expect(source).not.toContain('void window.api.copyText(list.map')
    expect(viewer()).toContain("'打开链接失败', t, setMsg")
    const title = read('src/components/TitleBar.tsx')
    expect(title).toContain('function windowCommand(')
    expect(title).not.toMatch(/void window\.api\.window(Minimize|Close|ToggleMaximize)\(\)/)
  })

  it('the update settings check the verdict they are given', () => {
    const source = app()
    expect(source).toContain('const r = await updateCheckAnswer(window.api.checkUpdate())')
    expect(source).toContain('const r = await updateDownloadAnswer(window.api.downloadUpdate())')
    expect(source).toContain("if (r?.error) setErr(friendlyError(r.error, translator('检查更新'), translator))")
    expect(source).toContain("if (r?.error) setErr(friendlyError(r.error, translator('下载更新'), translator))")
  })

  it('a dialog cannot be dismissed by the gesture that opened it', () => {
    for (const file of [
      'src/components/Settings.tsx',
      'src/components/AskDialog.tsx',
      'src/components/ConfirmDialog.tsx',
      'src/components/BatchEdit.tsx'
    ]) {
      const source = read(file)
      expect(source, file).toContain('useVeilArm')
      expect(source, file).toContain('canDismiss() &&')
      expect(source, file).toContain('e.target === e.currentTarget')
    }
    expect(read('src/lib/hooks/useVeilArm.ts')).toContain('export const VEIL_ARM_MS = 300')
    const source = app()
    expect(source).toContain('setSettings((v) => !v)')
    expect(read('src/components/AppOverlays.tsx')).toContain('setSetSec(null)\n              askNameTemplate()')
  })
})

describe('the last hardcoded Chinese strings are whole dictionary keys', () => {
  const keys = new Set(translatedKeys())

  it('every new key has an English answer', () => {
    const en = makeTranslator('en')
    for (const key of [
      '导入中 {done}/{total}…', '再显示 {n} 条…', '稍后安装',
      '删除这条笔记？', '不可恢复，云端那条也会一并删掉。',
      '还没设 PDF 目录。下载的 PDF 没有地方放，全文检索也只能读磁盘上的文件——这两件事都还不能用。',
      '把选中的文献从「{name}」里去掉，文献本身保留',
      '把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来',
      '选中的这些本地都已经有 PDF 了', '正在下载 PDF {done} / {total}…', '{n} 列'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toBe(key)
      expect(en(key)).not.toMatch(/[\u4e00-\u9fff]/)
    }
    expect(en('{n} 列', { n: 5 })).toBe('5 columns')
    expect(en('导入中 {done}/{total}…', { done: 3, total: 9 })).toBe('Importing 3/9…')
  })

  it('the batch bar and the empty-library hint go through the translator', () => {
    const source = app()
    expect(source).toContain("translator('移出「{name}」', { name: currentFolder.name })")
    expect(source).toContain("translator('停止')")
    expect(source).toContain("translator('(无标题)')")
    expect(source).toContain("translator('{n} 列', { n: cols.length })")
    expect(source).not.toContain('>停止</button>')
    expect(source).not.toContain('initial: cols.length +')
  })

  it('destructive questions in the annotation hook are keys with values', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain("title: target.type === 'note' ? '删除这条笔记？' : '删除这条标注？'")
    // Built up rather than written as one literal: a source-string guard in
    // tests/title-bar-theme.test.ts refuses toContain arguments carrying \n.
    const quotedBody = String.raw`'「{text}」\n\n不可恢复，云端那条也会一并删掉。'`
    expect(hook).toContain(quotedBody)
    expect(hook).toContain("'不可恢复，云端那条也会一并删掉。'")
    expect(hook).toContain('vars?: Record<string, string | number>')
    expect(hook).not.toContain('`「${target.note')
  })

  it('small presses stay off inline padding and font sizes', () => {
    for (const file of [...appFiles, 'src/components/AddByIdView.tsx', 'src/components/DetailsPanel.tsx']) {
      const source = read(file)
      expect(source, file).not.toContain("padding: '2px 6px'")
    }
    expect(app()).toContain("className=\"pane-head-btn\"")
    expect(app()).not.toContain("fontSize: '0.733rem'")
    expect(read('src/components/AddByIdView.tsx')).toContain('className="mini-btn"')
    // The fourth mini button is the retry beside one failed identifier; it
    // uses the same 26px baseline as the head actions.
    expect((read('src/components/AddByIdView.tsx').match(/className="(?:primary )?mini-btn"/g) ?? []).length)
      .toBe(4)
  })

  it('the identifier view uses the shared pane rhythm instead of inline chrome', () => {
    const view = read('src/components/AddByIdView.tsx')
    const css = read('src/styles/first-run.css')
    expect((view.match(/className="pane-head-stat"/g) ?? [])).toHaveLength(3)
    expect(view).toContain('className="cand-actions"')
    expect(view).toContain('className="cand-hint"')
    expect(view).toContain("className={dup ? 'cand-row cand-dup' : 'cand-row'}")
    expect(view).not.toContain("fontSize: '0.733rem'")
    expect(css).toContain('.cand-actions {')
    expect(css).toContain('flex-wrap: wrap')
    expect(css).toContain('.cand-dup {')
  })
})

describe('the three main lists are memoised and handed stable callbacks', () => {
  it('each list is a memo component rather than a plain default function', () => {
    for (const [file, name] of [
      ['src/components/FolderTree.tsx', 'FolderTree'],
      ['src/components/DocTable.tsx', 'DocTable'],
      ['src/components/SearchResults.tsx', 'SearchResults']
    ] as const) {
      expect(read(file), file).toContain(`export default memo(function ${name}({`)
    }
  })

  it('the folder tree has no inline async props left', () => {
    const source = app()
    expect(source).toContain('onSelect={selectFolder}')
    expect(source).toContain('onDrop={dropOnFolder}')
    expect(source).toContain('onRename={renameFolder}')
    expect(source).toContain('onDelete={deleteFolder}')
    expect(source).toContain('onMove={moveFolder}')
    for (const name of ['selectFolder', 'dropOnFolder', 'renameFolder', 'deleteFolder', 'moveFolder']) {
      expect(source).toContain(`const ${name} = useCallback(`)
    }
    expect(source).not.toContain('onDelete={async (fid) =>')
    expect(source).not.toContain('onDrop={(fid, ids) =>')
  })

  it('the table, result cards and two hit panes share named callbacks', () => {
    const source = app()
    for (const name of ['onRowSelect', 'clearSelection', 'sortBy', 'moveCol', 'changeCols', 'applySearch', 'deleteSearch', 'openRowMenu', 'toggleStar']) {
      expect(source).toContain(`const ${name} = useCallback(`)
    }
    // DocTable, SearchResults, FullTextView and RefsView all hand their
    // right click to the same named handler.
    expect((source.match(/onContextMenu=\{openRowMenu\}/g) ?? [])).toHaveLength(4)
    expect(source).toContain('onToggleStar={toggleStar}')
    expect(source).not.toContain('onToggleStar={(d) =>')
  })
})
