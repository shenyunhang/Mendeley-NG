/**
 * The fifth polish pass: whole sentences stay dictionary keys, reader data
 * travels as placeholder values, and the keyboard can reach the same
 * controls the pointer can. These are source-level guards because the UI
 * driving lives in the smoke run; the pure translator behaviour is checked
 * in tests/i18n.test.ts.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { matchDoc } from '../src/lib/match'
import { toAnnotationsMarkdown, toNotesMarkdown } from '../src/lib/export'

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
    // Same split as the bin rows: a role="button" row made its own 设为保留
    // button presentational to a screen reader. Enter/Space and the focus
    // ring belong to the native open button now, so the old role, tabIndex
    // and onKeyDown strings are gone rather than merely renamed.
    expect(src).not.toContain('role="button"')
    expect(src).toContain('className="trash-row-open"')
    expect(src).toContain("type=\"button\"")
    expect(src).toContain("aria-current={d.id === openId ? 'true' : undefined}")
    expect(src).toContain('await onMerge(g, keeper)')
    expect(src).toContain('} finally {')
    expect(src).toContain('setBusy(null)')
    expect(read('src/styles/tree-actions.css'))
      .toContain('.dupe-group .trash-row:focus-within')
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
    // The row itself must not be an ARIA button: its children are three real
    // buttons, and children-presentational used to hide 恢复 / 彻底删除 from
    // a screen reader entirely. The open press owns focus and Enter/Space as
    // a native control instead.
    expect(src).not.toContain('role="button"')
    expect(src).not.toContain('aria-pressed={d.id === openId}')
    expect(src).toContain('className="trash-row-open"')
    expect(src).toContain("type=\"button\"")
    expect(src).toContain("aria-current={d.id === openId ? 'true' : undefined}")
    expect(src).toContain('aria-label={openHint}')
    expect(src).toContain('e.stopPropagation()')
    expect(src).toContain('aria-label={t(\'在回收站里筛选\')}')
    expect(read('src/styles/tree-actions.css')).toContain('.trash-list .trash-row:focus-within')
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
    // The copy-value row added an earlier .trash-doc-id rule for flex layout;
    // the colour still belongs to the later, original rule.
    expect(css.slice(css.lastIndexOf('.trash-doc-id {')).slice(0, 160)).toContain('color: var(--fg-dim)')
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

  it('selection follows a re-sorted list through the caller\'s id to index map', () => {
    const src = table()
    // App owns the single pass over `filtered` and hands the map down.
    expect(src).toContain('indexById: Map<string, number>')
    expect(src).not.toContain('const indexById = useMemo(')
    expect(src).toContain('}, [selectedId, indexById, v])')
    expect(src).not.toContain('const i = docs.findIndex((d) => d.id === selectedId)')
  })

  it('settings choices announce which one is selected', () => {
    const src = settings()
    expect(src).toContain('aria-labelledby="settings-theme"')
    expect(src).toContain('aria-pressed={theme === \'dark\'}')
    expect(src).toContain('aria-pressed={language === \'en\'}')
    expect(src).toContain('aria-label={t(\'引文样式\')}')
    expect(src).toContain("? 'settings-ft-pages-note settings-ft-pages-cap-hint'")
    expect(src).toContain("id=\"settings-ft-pages-cap-hint\" className=\"cap-hint\" aria-live=\"off\"")
    expect(src).toContain('if (pending.changed) onFtPages(pending.applied)')
    expect(src).toContain('role="status"')
  })

  it('the remaining hits in a paper are a real press', () => {
    const src = results()
    expect(src).toContain('shownHits={shownHitCount(openIds, id, list)}')
    expect(src).toContain('list.slice(0, shownHits)')
    expect(src).toContain('className="ft-more"')
    expect(src).toContain('aria-expanded={isOpen}')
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
    expect(src).toContain('{shownSaved.length ? (')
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
    expect(src).toContain('const doc = libraryDocById(docId)')
    expect(src).not.toContain('docs.find((d) => d.id === docId)')
    expect(src.slice(src.indexOf("ipcMain.handle('meta:lookup'")).slice(0, 500))
      .not.toContain('const lib = ensureLibrary()')
  })

  it('the reference near fallback cuts windows instead of tokenising whole bibliographies', () => {
    const src = read('electron/main/refsindex.ts')
    const rule = read('src/lib/nearWindowRules.ts')
    expect(src).toContain('const nearIn = (hay: string) => nearSpansInWindows(hay, anchors, needle)')
    expect(rule).toContain('text.slice(windowFrom, windowTo)')
    expect(rule).toContain('at: s.at + windowFrom')
    expect(rule).toContain('MAX_NEAR_WINDOWS_PER_DOC')
    expect(src).not.toContain('nearSpans(wordSpans(hay), needle)')
    expect(read('electron/main/fulltext.ts')).toContain('nearSpansInWindows(piece, anchors, needle)')
  })

  it('the full-text entry order is cached and invalidated on a write', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('function sortedEntries(m: Meta)')
    expect(src).toContain('const sorted = sortedEntries(m)')
    expect(src).toContain('sortedCache = null')
    expect(src).toContain("sortedCache.owner === m && sortedCache.count === count")
  })
})

describe('the last Chinese feedback lines go through the dictionary', () => {
  it('the export hook is handed a translator and writes whole sentences', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('t: Translator')
    expect(hook).toContain('askConfirm: (req: ConfirmRequest)')
    expect(hook).toContain("friendlyError(r.error, t('导出失败'), t)")
    expect(hook).toContain("t('已导出 {n} 条到 {path}'")
    expect(hook).toContain("t('已放到 {dir}：{bits}'")
    expect(hook).toContain("t('正在写入导出文件…'")
    // The copy counter is state now, so its sentence lives where the batch
    // bar is rendered; the hook only carries the numbers.
    expect(app()).toContain("translator('复制 PDF {done}/{total}…'")
    expect(hook).not.toContain('flashBatch(`')
    expect(hook).not.toContain('showBatch(`')
    expect(app()).toContain('t: translator')
  })

  it('export sentences and the leave question read as English', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(en('已导出 {n} 条笔记到 {path}', { n: 3, path: '/tmp/notes.md' }))
      .toBe('Exported 3 notes to /tmp/notes.md')
    expect(en('已放到 {dir}：{bits}', { dir: '/tmp', bits: '2 files' }))
      .toBe('Saved to /tmp: 2 files')
    expect(zh('已导入 {n} 条，失败 {m} 条', { n: 3, m: 1 }))
      .toBe('已导入 3 条，失败 1 条')
    expect(en('已导入 {n} 条，失败 {m} 条', { n: 3, m: 1 }))
      .toBe('Imported 3 entries, 1 failed')
    expect(en('PDF 也复制一份？')).toBe('Copy the PDFs too?')
    expect(en('只导出数据')).toBe('Export data only')
    expect(keys.has('{n} 个文件，{size}。\n\n复制的是原件，库里那些不受影响。不复制也能走：PDF 本来就在你自己选的目录里，而书目、笔记和标注是只有这里有的东西。')).toBe(true)
  })

  it('the reader header, import banner and unsaved-notes banner are keys', () => {
    const source = app()
    expect(source).toContain("translator('← 回到列表')")
    expect(source).toContain("translator('无标题')")
    expect(source).toContain('NOTES_UNSAVED')
    expect(source).toContain('notesTranslator.current(NOTES_UNSAVED')
    expect(source).not.toContain('← 回到列表</button>')
    const imp = read('src/components/ImportView.tsx')
    expect(imp).toContain("t('已导入 {n} 条，失败 {m} 条'")
    expect(imp).toContain("t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复'")
    expect(imp).not.toContain('{entries.length} 条 · 已选')
    expect(keys.has('文献 {id} 的笔记未保存。草稿仍在本窗口，可在该文献的详情中重试。')).toBe(true)
  })

  it('indexer reasons and annotation sync lines are translated', () => {
    const en = makeTranslator('en')
    expect(en('读超时')).toBe('Reading timed out')
    expect(en('没有文本层（扫描件）')).toBe('No text layer (scanned)')
    expect(en('PDF 打不开')).toBe('PDF could not be opened')
    expect(en('文件不在原处')).toBe('File is no longer there')
    expect(en('云端 {n} 条 · 新上传 {pushed} 条', { n: 4, pushed: 2 }))
      .toBe('4 in the cloud · 2 newly uploaded')
    expect(en('云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去', { n: 4, pushed: 2, failed: 3 }))
      .toBe('4 in the cloud · 2 newly uploaded · 3 could not be uploaded and will be retried')
    expect(read('src/components/FullTextView.tsx')).toContain('skipReasonLine(s, t)')
    expect(read('src/lib/skipNames.ts')).toContain('t(s.why)')
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).toContain('describeStatus?')
    expect(read('src/components/PdfViewer.tsx')).toContain('describeStatus: (key, vars) => t(key, vars)')
  })

  it('reader data never reaches the translator as a key', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('export function annotationLabel')
    expect(notes).toContain('shownAnnotationLabel(a, tr)')
    expect(notes).not.toContain('tr(label(a))')
    // A highlight that happens to say 设置 is the reader's words, not the
    // label of the settings sheet.
    expect(makeTranslator('en')('设置')).toBe('Settings')
  })
})

describe('a search result says which field matched in the interface language', () => {
  const en = makeTranslator('en')
  const zh = makeTranslator('zh')

  it('the field labels and the untitled fallback are dictionary keys', () => {
    for (const key of ['出处', '引用键', '摘要', '关键词', '标签', '笔记', '类型', '(无标题)']) {
      expect(keys.has(key), key).toBe(true)
    }
    expect(en('出处')).toBe('Source')
    expect(en('关键词')).toBe('Keywords')
    expect(en('(无标题)')).toBe('(Untitled)')
    expect(zh('出处')).toBe('出处')
  })

  it('matchDoc translates labels without changing the Chinese answer', () => {
    const doc = {
      id: 'x', title: '', source: 'nature', abstract: 'nature',
      keywords: ['nature'], tags: [], type: ''
    } as unknown as import('../shared/types').Doc
    const chinese = matchDoc(doc, 'nature')
    const english = matchDoc(doc, 'nature', undefined, undefined, en)
    expect(chinese.fields.map((f) => f.label)).toEqual(['出处', '摘要', '关键词'])
    expect(english.fields.map((f) => f.label)).toEqual(['Source', 'Abstract', 'Keywords'])
    expect(chinese.title[0]?.t).toBe('(无标题)')
    expect(english.title[0]?.t).toBe('(Untitled)')
  })

  it('the card hands its translator to the match cache and rebuilds it on a language switch', () => {
    const src = read('src/components/SearchResults.tsx')
    expect(src).toContain('matchDoc(d, q, noteMap[d.id], nearTerms?.get(d.id), t)')
    expect(src).toContain('[docs, q, noteMap, nearTerms, t]')
    expect(read('src/lib/match.ts')).toContain("add(t('出处'), d.source)")
  })

  it('the author tail is a whole dictionary sentence', () => {
    const doc = {
      id: 'x', title: 'A paper',
      authors: [
        { first_name: 'J', last_name: 'Smith' },
        { first_name: 'A', last_name: 'Jones' },
        { first_name: 'W', last_name: 'Zhang' },
        { first_name: 'L', last_name: 'Brown' }
      ]
    } as unknown as import('../shared/types').Doc
    expect(matchDoc(doc, 'zzz').authors.map((p) => p.t).join('')).toContain('等 4 人')
    expect(matchDoc(doc, 'zzz', undefined, undefined, en).authors.map((p) => p.t).join(''))
      .toContain('et al., 4 authors')
    expect(read('src/lib/match.ts')).toContain("authorPartsFor(d, needles, t)")
  })
})

describe('the reading a reader exports follows the interface language', () => {
  const en = makeTranslator('en')
  const zh = makeTranslator('zh')
  const doc = {
    id: 'x', title: 'A paper', year: 2020, source: 'Nature', doi: '10.1/x',
    authors: [{ first_name: 'J', last_name: 'Smith' }]
  } as unknown as import('../shared/types').Doc

  it('notes.md and annotations.md have translated chrome and unchanged Chinese output', () => {
    const zhNotes = toNotesMarkdown([doc], { x: '我的笔记' }, zh)
    const enNotes = toNotesMarkdown([doc], { x: '我的笔记' }, en)
    expect(zhNotes).toContain('# 笔记导出')
    expect(zhNotes).toContain('- 作者：J Smith')
    expect(enNotes).toContain('# Notes export')
    expect(enNotes).toContain('- Authors: J Smith')
    expect(enNotes).not.toContain('笔记导出')

    const ann = {
      id: 'a', docId: 'x', page: 2, type: 'note', color: '#8ed6f5',
      rects: [], created: '2026-01-01'
    } as unknown as import('../shared/types').Annotation
    const zhAnn = toAnnotationsMarkdown([doc], [ann], [doc], zh)
    const enAnn = toAnnotationsMarkdown([doc], [ann], [doc], en)
    expect(zhAnn).toContain('# 标注导出')
    expect(zhAnn).toContain('（没有记录到文字）')
    expect(enAnn).toContain('# Highlights export')
    expect(enAnn).toContain('(no text was captured)')
    expect(enAnn).toContain('· Note')
  })

  it('every export call site passes the live translator', () => {
    const src = read('src/lib/hooks/useExport.ts')
    expect(src).toContain('toNotesMarkdown(withNotes, noteMap, t)')
    expect(src).toContain('toAnnotationsMarkdown(target, picked, docs, t)')
    expect(src).toContain('toNotesMarkdown(notesOut, freshNotes, t)')
    expect(src).toContain('toAnnotationsMarkdown(target, annsOut, docs, t)')
  })
})
