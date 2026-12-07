import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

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
  it('library undo and citation-copy stop at a claimed target', () => {
    const app = read('src/App.tsx')
    expect(app).toMatch(
      /if \(claimed\) return\s+if \(\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'z'/
    )
    expect(app).toContain("e.shiftKey && (e.key === 'C' || e.key === 'c')")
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
    const app = read('src/App.tsx')
    expect(app).toContain('const importing = useRef(false)')
    expect(app).toContain('if (importing.current)')
    expect(app).toContain('importing.current = false')
    expect(app).toContain('if (ok > 0)')
  })

  it('the confirm box is served by the queue, not one writable slot', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('createConfirmQueue<ConfirmRequest>(setConfirm)')
    expect(app).toContain('confirmQueue.current.settle(true)')
    expect(app).toContain('confirmQueue.current.settle(false)')
    expect(app).toContain('setFailureSink(null)')
  })

  it('an empty filter cannot disable the way out of the library', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('disabled={!p.docs.length}')
    expect(toolbar).not.toContain('disabled={!p.filtered.length}')
    expect(read('src/App.tsx')).toContain('const exportTarget = target.length ? target : docs')
  })

  it('the first-run guide is translated and a result card is double-clickable', () => {
    expect(read('src/components/SetupGuide.tsx')).toContain('const t = useI18n()')
    expect(read('src/components/SearchResults.tsx')).toContain('{...READ_ON_DOUBLE_CLICK_PROPS}')
  })
})

describe('a click names itself and a key has somewhere to go', () => {
  it('folder and file actions go through the guarded runner', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('createActionGuard<string>')
    for (const what of ['重命名文件夹', '删除文件夹', '移动文件夹', '重命名本地 PDF']) {
      expect(app).toContain(`actionGuard.run('${what}'`)
    }
    expect(app).toContain('const folderBatch = (list: Doc[], folderId: string')
    expect(app).toContain("actionGuard.attempt('检查更新'")
  })

  it('the deferred list says when it is catching up with the box', () => {
    const app = read('src/App.tsx')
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
    const app = read('src/App.tsx')
    expect(app).toContain('const searchInFullText = (q: string)')
    expect(app).toContain("translator('用这个词搜 PDF 正文')")
    expect(app).toContain("translator('只清空筛选')")
  })
})
