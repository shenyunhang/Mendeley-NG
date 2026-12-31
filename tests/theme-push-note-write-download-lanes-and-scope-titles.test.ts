/**
 * A quiet set of answers that do not need a window to be checked: an OS
 * appearance push that cannot throw out of the main process, a note draft
 * that does not cross IPC when nothing changed, one ceiling where two
 * download callers meet, and the last tooltips that described a different
 * screen than the one they were on.
 *
 * No browser, no Electron. Source-string checks are the same shape as the
 * other guard suites in tests/, so a later edit cannot quietly drop a wiring
 * point while leaving the pure rule in place.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { noteSaveIsNoChange } from '../src/lib/noteSaveDecision'
import { createDownloadLimiter } from '../shared/downloadLanes'
import { FAILURE, failureCounts, ignoreFailure, resetFailureCounts } from '../shared/failures'
import { safeSend } from '../shared/safeSend'
import { searchBoxTitle, searchFieldTitle } from '../src/lib/recentSearches'
import { ROW_MENU_DISABLED_HINT, rowMenuDisabledHint, rowMenuDisabledWhy } from '../src/lib/rowMenuHints'
import { MENU_ACCESSIBLE_KEYS, menuKeyAction } from '../src/lib/menuNav'
import { SHORTCUT_ACCESSIBLE_KEYS, SHORTCUTS, shortcutRows } from '../src/lib/shortcutHelp'
import { citeStyleHint, DEFAULT_CITE_STYLE, isCiteStyle } from '../src/lib/cite'
import { makeTranslator, translate, translatedKeys } from '../src/lib/i18n'
import { DOWNLOAD_LANES } from '../src/lib/budgets'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const zh = (text: string) => translate('zh', text)
const en = (text: string) => translate('en', text)
const keys = new Set(translatedKeys())

describe('an appearance push is a notification, not an answer', () => {
  it('safeSend keeps a destroyed webContents out of the main process', () => {
    let seen: unknown = null
    expect(safeSend(() => { throw new Error('Object has been destroyed') }, (e) => { seen = e })).toBeUndefined()
    expect(String(seen)).toContain('Object has been destroyed')
    let calls = 0
    safeSend(() => { calls += 1 })
    expect(calls).toBe(1)
  })

  it('the app-level theme events go through the same door', () => {
    const main = read('electron/main/desktopIpc.ts')
    expect(main).toContain("import { safeSend } from '../../shared/safeSend'")
    expect(main).toContain("safeSend(() => getWin()?.webContents.send('theme:system', s))")
    expect(main).toContain("nativeTheme.on('updated', pushSystemAppearance)")
    expect(main).toContain("app.on('browser-window-focus', pushSystemAppearance)")
    // The de-dup answer and the palette write are unchanged.
    expect(main).toContain('setSystemAppearance(s.dark)')
    expect(main).toContain('lastAppearance = s')
  })
})

describe('a no-change note draft does not cross IPC', () => {
  it('answers only the ordinary equal-text case', () => {
    expect(noteSaveIsNoChange('a note', 'a note', false)).toBe(true)
    expect(noteSaveIsNoChange('  a note  ', 'a note', false)).toBe(true)
    expect(noteSaveIsNoChange('', '', false)).toBe(true)
    expect(noteSaveIsNoChange('a note', 'another note', false)).toBe(false)
    expect(noteSaveIsNoChange('', 'new note', false)).toBe(false)
    // A draft whose last write failed keeps its retry.
    expect(noteSaveIsNoChange('a note', 'a note', true)).toBe(false)
  })

  it('the save method clears the draft and reports success without a write', () => {
    const notes = read('src/lib/documentNotes.ts')
    expect(notes).toContain("import { noteSaveIsNoChange } from './noteSaveDecision'")
    expect(notes).toContain('noteSaveIsNoChange(this.saved[id] ?? \'\', text, draft.failed === true)')
    expect(notes).toContain('this.onSaveResult(id, true)')
    const check = notes.indexOf('noteSaveIsNoChange(this.saved')
    expect(check).toBeGreaterThan(0)
    expect(notes.indexOf('draft.pending = true')).toBeGreaterThan(check)
    expect(notes.indexOf('this.api.setNote(id, text)')).toBeGreaterThan(check)
  })

  it('a lost write has a named door instead of an empty catch', () => {
    expect(FAILURE.noteSaveFailed).toBe('a local note save did not land')
    expect(/error/i.test(FAILURE.noteSaveFailed)).toBe(false)
    resetFailureCounts()
    ignoreFailure(FAILURE.noteSaveFailed, new Error('lost channel'))
    expect(failureCounts()[FAILURE.noteSaveFailed]?.ignored).toBe(1)
    expect(failureCounts()[FAILURE.noteSaveFailed]?.reported).toBe(0)
    const notes = read('src/lib/documentNotes.ts')
    expect(notes).toContain('catch (e) {')
    expect(notes).toContain('ignoreFailure(FAILURE.noteSaveFailed, e)')
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('reasons.length === 25')
    expect(smoke).toContain('ignores.length === 27 && reports.length === 7')
    expect(smoke).toContain("'noteSaveFailed'")
    expect(smoke).toContain("'src/lib/documentNotes.ts'")
  })
})

describe('the two download callers share one ceiling', () => {
  it('never runs more than the lane count at once, in arrival order', async () => {
    const limiter = createDownloadLimiter<string>(2)
    let running = 0
    let peak = 0
    const order: string[] = []
    const gates: (() => void)[] = []
    const work = (name: string) => limiter.run(() => new Promise<string>((resolve) => {
      running += 1
      peak = Math.max(peak, running)
      gates.push(() => { running -= 1; order.push(name); resolve(name) })
    }))
    const all = ['a', 'b', 'c', 'd', 'e'].map(work)
    expect(limiter.active()).toBe(2)
    expect(limiter.queued()).toBe(3)
    // Only two gates exist; each press releases one and starts the next.
    for (let i = 0; i < 5; i += 1) {
      while (gates.length === 0) await new Promise((r) => setTimeout(r, 0))
      gates.shift()!()
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(await Promise.all(all)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(order).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(peak).toBeLessThanOrEqual(2)
    expect(limiter.active()).toBe(0)
    expect(limiter.queued()).toBe(0)
  })

  it('a rejected run still hands its slot to the next waiter', async () => {
    const limiter = createDownloadLimiter<number>(1)
    const first = limiter.run(() => Promise.reject(new Error('channel lost')))
    const second = limiter.run(() => Promise.resolve(7))
    await expect(first).rejects.toThrow('channel lost')
    await expect(second).resolves.toBe(7)
    expect(limiter.active()).toBe(0)
    const third = limiter.run(() => { throw new Error('sync throw') })
    await expect(third).rejects.toThrow('sync throw')
    expect(limiter.active()).toBe(0)
    await expect(limiter.run(() => Promise.resolve(9))).resolves.toBe(9)
  })

  it('a bad lane count falls back to one lane', () => {
    expect(createDownloadLimiter(Number.NaN).active()).toBe(0)
    expect(createDownloadLimiter(0).active()).toBe(0)
  })

  it('the ipc handler routes through the limiter and still deduplicates by id', () => {
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain("import { createDownloadLimiter } from '../../../shared/downloadLanes'")
    expect(files).toContain("import { DOWNLOAD_LANES } from '../../../src/lib/budgets'")
    expect(files).toContain('createDownloadLimiter<PdfDownloadResult>(DOWNLOAD_LANES)')
    expect(files).toContain('downloadLimiter.run(() => runPdfDownload(docId))')
    expect(files).toContain('const downloadsInFlight = new Map<string, Promise<PdfDownloadResult>>()')
    expect(files).toContain('if (existing) return existing')
    expect(DOWNLOAD_LANES).toBe(3)
  })
})

describe('the search tooltip describes the scope actually in use', () => {
  it('the no-argument answer is the original two-key sentence', () => {
    for (const t of [zh, en]) {
      expect(searchBoxTitle(t)).toBe(
        t('标题、作者、期刊、引用键、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记') +
        ' · ' + t('聚焦后按 ↓ 选最近用过的搜索词')
      )
    }
    expect(searchBoxTitle(en)).toContain('recent')
  })

  it('each scope and the full-text view answer with their own sentence', () => {
    expect(searchFieldTitle(zh, 'title')).toBe('只搜标题')
    expect(searchFieldTitle(en, 'title')).toBe('Searches only the title')
    expect(searchFieldTitle(zh, 'abstract')).toBe('只搜摘要')
    expect(searchFieldTitle(zh, 'body')).toBe('搜的是 PDF 正文，不查书目字段')
    expect(searchFieldTitle(en, 'body')).toBe('Searches PDF bodies, not bibliography fields')
    expect(searchFieldTitle(zh, 'references')).toBe('搜的是参考文献条目，不查书目字段')
    expect(searchBoxTitle(zh, 'library', undefined)).toContain('引用键')
    // The 全文 button changes the view without changing the selector.
    expect(searchBoxTitle(zh, 'fulltext', 'all')).toContain('搜的是 PDF 正文，不查书目字段')
    expect(searchBoxTitle(zh, 'fulltext', 'title')).toContain('搜的是 PDF 正文，不查书目字段')
    expect(searchBoxTitle(en, 'fulltext', 'all')).toContain('recent')
    expect(searchBoxTitle(en, 'fulltext', 'all')).toContain('PDF bodies')
  })

  it('every sentence is a dictionary key and the toolbar follows both decisions', () => {
    for (const key of [
      '只搜标题', '只搜摘要', '搜的是 PDF 正文，不查书目字段',
      '搜的是参考文献条目，不查书目字段'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toBe(key)
    }
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('searchBoxTitle(t, p.view.kind, p.scope)')
    expect(toolbar).toContain('[t, p.view.kind, p.scope]')
    expect(toolbar).toContain('title={searchTitle}')
  })
})

describe('a disabled menu entry says why it is off', () => {
  it('splits a missing value from a selection that is too wide', () => {
    expect(rowMenuDisabledWhy('doi', false, 0, false)).toBe('noDoi')
    expect(rowMenuDisabledWhy('doi', true, 0, false)).toBe('noDoiMany')
    expect(rowMenuDisabledWhy('pdf', false, 0, true)).toBe('noPdf')
    expect(rowMenuDisabledWhy('pdf', true, 0, true)).toBe('selectOne')
    expect(rowMenuDisabledWhy('doi', true, 3, false)).toBe('selectOne')
    expect(rowMenuDisabledWhy('pdf', false, 1, true)).toBe('selectOne')
  })

  it('the singular sentences are the ones the menu already used', () => {
    expect(rowMenuDisabledHint(zh, 'doi', false, 0, false)).toBe('这篇没有 DOI')
    expect(rowMenuDisabledHint(zh, 'pdf', false, 0, true)).toBe('这篇没有本地 PDF')
    expect(rowMenuDisabledHint(en, 'doi', false, 0, false)).toBe('This paper has no DOI')
    expect(rowMenuDisabledHint(en, 'pdf', false, 0, true)).toBe('This paper has no local PDF')
    // The old bug: three papers, three DOIs, and a tooltip claiming none.
    expect(rowMenuDisabledHint(zh, 'doi', true, 3, false)).toBe('一次只处理一篇，先只选一条')
    expect(rowMenuDisabledHint(en, 'pdf', true, 3, true)).toBe('One paper at a time; select just one row first')
    expect(rowMenuDisabledHint(zh, 'doi', true, 0, false)).toBe('这些都没有 DOI')
    expect(rowMenuDisabledHint(en, 'doi', true, 0, false)).toBe('None of these has a DOI')
  })

  it('every hint is a translated dictionary key', () => {
    for (const key of Object.values(ROW_MENU_DISABLED_HINT)) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toBe(key)
    }
  })

  it('all four disabled titles use the shared rule', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { rowMenuDisabledHint } from '../rowMenuHints'")
    expect(app.match(/rowMenuDisabledHint\(translator, 'doi'/g)).toHaveLength(2)
    expect(app.match(/rowMenuDisabledHint\(translator, 'pdf'/g)).toHaveLength(2)
    expect(app).toContain('localPdf ?? rowMenuDisabledHint(translator, \'pdf\', many, localPdfs.length, true)')
    // The batch copy entry keeps its own plural sentence.
    expect(app).toContain("translator('这些没有本地 PDF')")
  })
})

describe('Esc and the floating cards announce the keys they own', () => {
  it('the three filter inputs carry the machine-readable key and a human hint', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.paneFilter).toBe('Escape')
    for (const file of ['FolderTree', 'NotesView', 'TrashView']) {
      const src = read(`src/components/${file}.tsx`)
      expect(src).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.paneFilter}')
      expect(src).toContain('按 Esc 清空筛选')
      expect(src).toContain('shouldClearPaneFilter(e)')
    }
    expect(keys.has('按 Esc 清空筛选')).toBe(true)
    expect(en('按 Esc 清空筛选')).toBe('Press Esc to clear this filter')
  })

  it('the shortcut sheet no longer says the opposite of the filter boxes', () => {
    const labels = SHORTCUTS.map(([, label]) => label)
    expect(labels).toContain('关闭当前面板或回到列表；在筛选框或搜索框内清空输入')
    expect(keys.has('关闭当前面板或回到列表；在筛选框或搜索框内清空输入')).toBe(true)
    expect(shortcutRows(makeTranslator('en')).find(([k]) => k === 'Esc')?.[1])
      .toBe('Close the top panel or return to the list; in a filter or search box, clear it first')
    expect(shortcutRows(makeTranslator('en')).at(-1)).toEqual(['Double-click a paper', 'Open the reading view'])
  })

  it('the three cards and the menu announce their key handling', () => {
    for (const file of ['ColumnPicker', 'FilterMenu', 'SortMenu']) {
      expect(read(`src/components/${file}.tsx`)).toContain('aria-keyshortcuts="Escape"')
    }
    expect(MENU_ACCESSIBLE_KEYS).toBe('ArrowUp ArrowDown Home End Enter Escape')
    for (const key of ['Escape', 'Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
      expect(menuKeyAction(key)).not.toBeNull()
    }
    const button = read('src/components/MenuButton.tsx')
    expect(button).toContain('aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}')
    expect(button).toContain('onKeyDown={onMenuKey}')
  })
})

describe('two blind values now explain themselves', () => {
  it('the settings citation picker carries the same sample as the toolbar', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('citeStyleHint(t, isCiteStyle(citeStyle) ? citeStyle : DEFAULT_CITE_STYLE)')
    expect(settings).toContain('title={citeHint}')
    expect(citeStyleHint(en, isCiteStyle('numeric') ? 'numeric' : DEFAULT_CITE_STYLE)).toContain('[1]')
    expect(citeStyleHint(en, DEFAULT_CITE_STYLE)).toContain('Smith et al. (2023)')
  })

  it('the match badge says which direction the score goes', () => {
    const key = '分数越接近 1，越可能是同一篇'
    expect(keys.has(key)).toBe(true)
    expect(en(key)).toBe('Closer to 1 means a likelier match')
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("title={t('分数越接近 1，越可能是同一篇')}")
    expect(panel).toContain('candidateScoreLabel(c.score, t)')
  })

  it('the new pure modules are in the main-process typecheck list', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/noteSaveDecision.ts"')
    expect(config).toContain('"src/lib/rowMenuHints.ts"')
  })
})
