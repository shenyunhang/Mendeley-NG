/**
 * The fifth polish pass: whole sentences stay dictionary keys, reader data
 * travels as placeholder values, and the keyboard can reach the same
 * controls the pointer can. These are source-level guards because the UI
 * driving lives in the smoke run; the pure translator behaviour is checked
 * in tests/i18n.test.ts.
 */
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

const app = () => read('src/App.tsx')
const viewer = () => read('src/components/PdfViewer.tsx')
const dupes = () => read('src/components/DupesView.tsx')
const settings = () => read('src/components/Settings.tsx')
const table = () => read('src/components/DocTable.tsx')
const results = () => read('src/components/FullTextView.tsx')
const bar = () => read('src/components/StatusBar.tsx')
const keys = new Set(translatedKeys())
/** Source keys spell a newline as \\n; the runtime dictionary holds the
 *  character itself. Both describe the same sentence. */
const inDictionary = (text: string): boolean => keys.has(text.replace(/\\n/g, '\n'))

/** Chinese string literals in a component, excluding comments and the ones
 *  that are already handed to a translator as dictionary keys. */
function chineseLiterals(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return [...code.matchAll(/'([^'\n]*[\u4e00-\u9fff][^'\n]*)'/g)].map((m) => m[1])
}

describe('destructive questions are whole dictionary sentences', () => {
  it('the confirm queue carries placeholder values', () => {
    expect(read('src/lib/confirmQueue.ts')).toContain('vars?: Record<string, string | number>')
    expect(read('src/components/ConfirmDialog.tsx')).toContain('t(title, vars)')
    expect(read('src/components/ConfirmDialog.tsx')).toContain('t(body, vars)')
    expect(app()).toContain('vars={confirm.req.vars}')
  })

  it('no confirm title is built by interpolating the paper name into it', () => {
    const src = app()
    expect(src).not.toMatch(/title:\s*`[^`]*\$\{/g)
    expect(src).toContain("title: '彻底删除「{title}」？'")
    expect(src).toContain("title: '把 {n} 条文献移入回收站？'")
    expect(src).toContain("body: '{subject}会移入回收站，可以在回收站里恢复。'")
  })

  it('every confirm sentence in App is in the dictionary', () => {
    const src = app()
    const blocks = [...src.matchAll(/askConfirm\(\{([\s\S]*?)\}\)/g)]
    expect(blocks.length).toBeGreaterThan(10)
    for (const block of blocks) {
      for (const m of block[1].matchAll(/(?:title|body|ok|cancel):\s*'([^']+)'/g)) {
        expect(inDictionary(m[1]), m[1]).toBe(true)
      }
      // The second half of a concatenated body is a key too.
      for (const m of block[1].matchAll(/\+\s*'([^']*[\u4e00-\u9fff][^']*)'/g)) {
        expect(inDictionary(m[1]), m[1]).toBe(true)
      }
    }
  })

  it('batch results and progress are translated as whole sentences', () => {
    const src = app()
    expect(src).toContain("translator('{what} {n} 条', { what: verb, n: ok })")
    expect(src).toContain('const batchProgress = (what: string, done: number, total: number)')
    expect(src).not.toContain('showBatch(`')
    for (const key of [
      '{what} {n} 条，{m} 条失败', '{what} {done}/{total}…',
      '{what}时有 {m} 条没成功（其余 {n} 条已生效）：',
      '已重命名 {n} 个文件{extra}', '已复制 {n} 条引文'
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
  })

  it('the English wording of a result names both counts', () => {
    const en = makeTranslator('en')
    expect(en('{what}时有 {m} 条没成功（其余 {n} 条已生效）：', {
      what: en('已下载'), m: 2, n: 3
    })).toBe('Downloaded: 2 failed (3 succeeded):')
    expect(en('清空回收站里的 {n} 条文献？', { n: 7 }))
      .toBe('Delete 7 papers in the trash permanently?')
  })
})

describe('the duplicate browser is translated and keyboard reachable', () => {
  it('uses the shared translator and no hardcoded Chinese JSX text', () => {
    const src = dupes()
    expect(src).toContain("from '../lib/i18nContext'")
    expect(src).toContain('const t = useI18n()')
    expect(src).not.toMatch(/<span>\s*[^<{]*[\u4e00-\u9fff]/)
    expect(src).not.toMatch(/<div className="empty">\s*[^<{]*[\u4e00-\u9fff]/)
  })

  it('every Chinese literal is a dictionary key', () => {
    for (const text of chineseLiterals(dupes())) {
      expect(keys.has(text), text).toBe(true)
    }
  })

  it('a row announces and answers the keyboard', () => {
    const src = dupes()
    expect(src).toContain('role="button"')
    expect(src).toContain('tabIndex={0}')
    expect(src).toContain("e.key === 'Enter' || e.key === ' '")
    expect(src).toContain('await onMerge(g, keeper)')
    expect(src).toContain('} finally {')
    expect(src).toContain('setBusy(null)')
    expect(read('src/styles/tree-actions.css')).toContain('.dupe-group .trash-row:focus-visible')
  })

  it('its Chinese wording is unchanged', () => {
    const zh = makeTranslator('zh')
    expect(zh('{n} 组 · 合并会保留最完整的一条，其余移入回收站', { n: 3 }))
      .toBe('3 组 · 合并会保留最完整的一条，其余移入回收站')
    expect(zh('不是重复 {n} 组', { n: 1 })).toBe('不是重复 1 组')
    expect(zh('不是重复')).toBe('不是重复')
    expect(zh('没有发现重复')).toBe('没有发现重复')
  })
})

describe('the trash browser speaks the interface language and answers the keyboard', () => {
  const trash = () => read('src/components/TrashView.tsx')
  const panel = () => read('src/components/TrashedDocPanel.tsx')

  it('every Chinese literal is a dictionary key', () => {
    for (const src of [trash(), panel()]) {
      for (const text of chineseLiterals(src)) expect(keys.has(text), text).toBe(true)
    }
  })

  it('no hardcoded Chinese JSX text is left in either pane', () => {
    for (const src of [trash(), panel()]) {
      expect(src).toContain('const t = useI18n()')
      expect(src).not.toMatch(/<span>\s*[^<{]*[\u4e00-\u9fff]/)
      expect(src).not.toMatch(/<div className="empty">\s*[^<{]*[\u4e00-\u9fff]/)
      expect(src).not.toMatch(/<div className="trash-doc-banner">\s*[^<{]*[\u4e00-\u9fff]/)
    }
  })

  it('a row announces and answers the keyboard, with its buttons independent', () => {
    const src = trash()
    expect(src).toContain('role="button"')
    expect(src).toContain('tabIndex={0}')
    expect(src).toContain('aria-pressed={d.id === openId}')
    expect(src).toContain("if (e.target !== e.currentTarget) return")
    expect(src).toContain("e.key === 'Enter' || e.key === ' '")
    expect(src).toContain('e.stopPropagation()')
    expect(src).toContain('aria-label={t(\'在回收站里筛选\')}')
  })

  it('counts and tooltips are whole dictionary sentences', () => {
    expect(trash()).toContain("t('{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹'")
    const en = makeTranslator('en')
    expect(en('{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹', {
      shown: 2, total: 5
    })).toContain('2 / 5')
    expect(en('这条在回收站里。恢复之后才能编辑、归入文件夹或同步。'))
      .toBe('This paper is in the trash. Restore it before editing, filing or syncing.')
  })

  it('small presses stay on the shared size baseline', () => {
    expect(trash()).not.toContain("fontSize: '0.733rem'")
    expect(panel()).not.toContain('fontSize: 11')
    const css = read('src/styles/tree-actions.css')
    expect(css.slice(css.indexOf('.trash-list .trash-row button {')).slice(0, 160))
      .toContain('min-height: 26px')
    expect(css).toContain('.trash-doc-actions {')
    expect(css.slice(css.indexOf('.trash-doc-id {')).slice(0, 160)).toContain('color: var(--fg-dim)')
  })
})

describe('the reader bar speaks the interface language', () => {
  it('every Chinese literal in PdfViewer is a dictionary key', () => {
    const left = chineseLiterals(viewer()).filter(
      (s) => !s.startsWith('text/') && !s.includes('{r.') && !s.includes('${')
    )
    for (const text of left) expect(keys.has(text), text).toBe(true)
  })

  it('control names, tooltips and empty states go through the translator', () => {
    const src = viewer()
    expect(src).toContain('aria-label={t(\'上一页\')}')
    expect(src).toContain('placeholder={t(\'在这篇 PDF 里查找…\')}')
    expect(src).toContain('<p>{t(\'这篇还没有本地 PDF。\')}</p>')
    expect(src).toContain('<p>{t(\'PDF 打开失败。\')}</p>')
    expect(src).toContain("title={justMade ? t('已高亮') : hint}")
    expect(src).toContain("const hint = t(readerHint(marking), { n: pageAnns.length })")
    expect(src).not.toContain('aria-label="上一页"')
  })

  it('the find count keeps the smoke run prefix in Chinese', () => {
    const zh = makeTranslator('zh')
    const line = zh('第 {at} 个匹配 · 共 {total} 个', { at: 3, total: 12 })
    expect(line).toMatch(/第\s*3\s*个匹配/)
    expect(line).toBe('第 3 个匹配 · 共 12 个')
  })

  it('mode buttons report their pressed state', () => {
    const src = viewer()
    expect(src).toContain('aria-pressed={zoomMode === \'fit-width\'}')
    expect(src).toContain('aria-pressed={marking}')
    expect(src).toContain('aria-pressed={findOpen}')
  })
})

describe('keyboard and pointer agree on what a control does', () => {
  it('the clear button names the action it actually performs', () => {
    const src = read('src/components/Toolbar.tsx')
    expect(src).toContain('const clearLabel = t(')
    expect(src).toContain('title={clearLabel}')
    expect(src).toContain('aria-label={clearLabel}')
  })

  it('column headers are focusable sort controls with an announced direction', () => {
    const src = table()
    expect(src).toContain('role="columnheader"')
    expect(src).toContain("tabIndex={c.sort ? 0 : undefined}")
    expect(src).toContain("aria-sort={c.sort && sort.key === c.sort ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}")
    expect(src).toContain('onKeyDown={(e) => {')
    expect(read('src/styles/table.css')).toContain('.col-head > div:focus-visible')
  })

  it('selection follows a re-sorted list through one id to index pass', () => {
    const src = table()
    expect(src).toContain('const indexById = useMemo(')
    expect(src).toContain('}, [selectedId, indexById, v])')
    expect(src).not.toContain('const i = docs.findIndex((d) => d.id === selectedId)')
  })

  it('settings choices announce which one is selected', () => {
    const src = settings()
    expect(src).toContain('aria-labelledby="settings-theme"')
    expect(src).toContain('aria-pressed={theme === \'dark\'}')
    expect(src).toContain('aria-pressed={language === \'en\'}')
    expect(src).toContain('aria-label={t(\'引文样式\')}')
    expect(src).toContain('aria-describedby="settings-ft-pages-note"')
    expect(src).toContain('if (applied !== ftPages) onFtPages(applied)')
  })

  it('the remaining hits in a paper are a real press', () => {
    const src = results()
    expect(src).toContain('const shownHits = openIds.has(id) ? list.length : Math.min(4, list.length)')
    expect(src).toContain('list.slice(0, shownHits)')
    expect(src).toContain('className="ft-more"')
    expect(src).toContain('aria-expanded={openIds.has(id)}')
    const css = read('src/styles/overlays.css')
    expect(css.slice(css.indexOf('.ft-more {')).slice(0, 400)).toContain('min-height: 26px')
    expect(css.slice(css.indexOf('.ft-title {')).slice(0, 320)).toContain('display: flex')
    expect(css).toContain('.ft-name {')
    expect(css.slice(css.indexOf('.ft-near {')).slice(0, 120)).toContain('flex: 0 0 auto')
  })

  it('status details are reachable and the restart press has a real target', () => {
    const src = bar()
    expect(src).toContain("tabIndex={detail ? 0 : undefined}")
    expect(src).toContain('className="sr-only"')
    expect(src).toContain('aria-describedby={syncDetail ? \'status-sync-detail\' : undefined}')
    const css = read('src/styles/statusbar.css')
    expect(css).toContain('.sr-only {')
    expect(css.slice(css.indexOf('.status-restart {')).slice(0, 150)).toContain('min-height: 26px')
  })

  it('small presses stay on one size baseline', () => {
    expect(read('src/styles/layout.css').slice(
      read('src/styles/layout.css').indexOf('.search-clear {')
    ).slice(0, 500)).toContain('min-height: 26px')
    const css = read('src/styles/tree-actions.css')
    expect(css.slice(css.indexOf('button.mini {')).slice(0, 240)).toContain('min-height: 26px')
    expect(css).not.toContain('min-width: 1.4rem')
  })

  it('the folder filter narrows saved searches too and drags do not flicker', () => {
    const src = read('src/components/FolderTree.tsx')
    expect(src).toContain('const visibleSaved = useMemo(')
    expect(src).toContain('{visibleSaved.length ? (')
    expect(src).toContain('!rows.length && !visibleSaved.length')
    expect(src).toContain('if (dragOver !== f.id) setDragOver(f.id)')
    expect(src).toContain('e.currentTarget.contains(e.relatedTarget)')
    expect(src).toContain('aria-hidden="true">🔍')
    expect(keys.has('没有匹配的文件夹或保存的搜索')).toBe(true)
  })
})

describe('main-process reads do not pay for writes', () => {
  it('a metadata lookup reads the cached snapshot instead of cloning the library', () => {
    const src = read('electron/main/ipc/docs.ts')
    expect(src).toContain('loadLibrarySnapshot()?.docs.find((d) => d.id === docId)')
    expect(src.slice(src.indexOf("ipcMain.handle('meta:lookup'")).slice(0, 500))
      .not.toContain('const lib = ensureLibrary()')
  })

  it('the reference near fallback cuts windows instead of tokenising whole bibliographies', () => {
    const src = read('electron/main/refsindex.ts')
    const block = src.slice(src.indexOf('const nearIn = (hay: string)'))
    expect(block).toContain('hay.slice(windowFrom, windowTo)')
    expect(block).toContain('at: s.at + windowFrom')
    expect(block).toContain('MAX_WINDOWS_PER_DOC')
    expect(src).not.toContain('nearSpans(wordSpans(hay), needle)')
  })

  it('the full-text entry order is cached and invalidated on a write', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('function sortedEntries(m: Meta)')
    expect(src).toContain('const sorted = sortedEntries(m)')
    expect(src).toContain('sortedCache = null')
    expect(src).toContain("sortedCache.owner === m && sortedCache.count === count")
  })
})
