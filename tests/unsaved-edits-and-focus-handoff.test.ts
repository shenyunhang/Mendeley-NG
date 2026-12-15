/**
 * The thirty-sixth pass: two drafts that vanished when their box unmounted,
 * a keyboard reader who lost their place when a floating layer closed, and
 * one clipped title that never drew an ellipsis.
 *
 * The DOM is driven by the smoke run, so the wiring is checked as source
 * guards; the rules themselves are pure functions exercised here directly.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { pendingBudgetChange, commitPageBudget } from '../src/lib/pageBudgetCommit'
import { noteForSelection, pendingNoteFlush } from '../src/lib/annotationNote'
import { menuCloseReturnsFocus } from '../src/lib/menuNav'
import { shouldHandoffFocus } from '../src/lib/focusTrap'
import { makeTranslator } from '../src/lib/i18n'
import { DEFAULT_FT_PAGES, FULL_TEXT_ALL_PAGES } from '../shared/types'
import { FULL_TEXT_MAX_PAGES } from '../shared/fullTextPages'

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

describe('the page budget says when a change is still pending', () => {
  it('agrees with the commit rule on the applied number', () => {
    for (const raw of ['全部', 'all', '3', '999', '-4', 'abc', '  7  ']) {
      const c = commitPageBudget(raw, '全部')
      const p = pendingBudgetChange(raw, c.applied, '全部')
      expect(p.applied).toBe(c.applied)
      expect(p.shown).toBe(c.shown)
      expect(p.changed).toBe(false)
    }
  })

  it('only a different applied number is a change worth rebuilding for', () => {
    expect(pendingBudgetChange('5', 3, '全部')).toMatchObject({ applied: 5, changed: true })
    expect(pendingBudgetChange('999', 5, '全部')).toMatchObject({
      applied: FULL_TEXT_MAX_PAGES,
      changed: true
    })
    expect(pendingBudgetChange('abc', 5, '全部')).toMatchObject({
      applied: DEFAULT_FT_PAGES,
      changed: true
    })
    expect(pendingBudgetChange('全部', 5, '全部')).toMatchObject({
      applied: FULL_TEXT_ALL_PAGES,
      changed: true
    })
    expect(pendingBudgetChange('  5  ', 5, '全部').changed).toBe(false)
  })

  it('reads the label in the interface language', () => {
    const en = makeTranslator('en')
    expect(pendingBudgetChange('全部', 5, en('全部')).shown).toBe('All pages')
    expect(pendingBudgetChange('all pages', 5, en('全部')).shown).toBe('All pages')
  })
})

describe('a note typed but never blurred still belongs to its highlight', () => {
  it('does nothing when the draft was already committed or never changed', () => {
    expect(pendingNoteFlush({ id: 'a', text: 'typed' }, { id: 'a', note: 'saved' }, false)).toBeNull()
    expect(pendingNoteFlush(null, { id: 'a', note: 'saved' }, true)).toBeNull()
    expect(pendingNoteFlush({ id: 'a', text: 'saved' }, { id: 'a', note: 'saved' }, true)).toBeNull()
    expect(pendingNoteFlush({ id: 'a', text: '' }, { id: 'a' }, true)).toBeNull()
  })

  it('hands the text back with the id it was typed against', () => {
    expect(pendingNoteFlush({ id: 'a', text: 'typed' }, { id: 'a', note: 'saved' }, true))
      .toEqual({ id: 'a', text: 'typed' })
  })

  it('still flushes when the selection has already moved on or gone away', () => {
    for (const selection of [null, { id: 'b', note: 'other' }]) {
      expect(pendingNoteFlush({ id: 'a', text: 'typed' }, selection, true))
        .toEqual({ id: 'a', text: 'typed' })
    }
  })

  it('the shown text still follows the selection while a draft is pending', () => {
    const draft = { id: 'a', text: 'typed' }
    expect(noteForSelection({ id: 'a', note: 'saved' }, draft)).toBe('typed')
    expect(noteForSelection({ id: 'b', note: 'other' }, draft)).toBe('other')
  })
})

describe('a floating layer hands focus back when it takes the focus with it', () => {
  it('only a press on another control keeps the focus it chose', () => {
    expect(menuCloseReturnsFocus('outside')).toBe(false)
    for (const reason of ['escape', 'choice', 'tab', 'scroll', 'resize'] as const) {
      expect(menuCloseReturnsFocus(reason)).toBe(true)
    }
  })

  it('hands off only when the active element is gone or is the body', () => {
    expect(shouldHandoffFocus(null)).toBe(true)
    expect(shouldHandoffFocus(undefined)).toBe(true)
    expect(shouldHandoffFocus({ tagName: 'BODY', isConnected: true })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: false, tagName: 'BUTTON' })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: true, tagName: 'BUTTON' })).toBe(false)
    expect(shouldHandoffFocus({ isConnected: true, tagName: 'INPUT' })).toBe(false)
  })
})

describe('the close paths actually use those rules', () => {
  it('the settings sheet commits on every close and says when a change is pending', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('pendingBudgetChange(pages, ftPages')
    expect(settings).toContain('if (pending.changed) onFtPages(pending.applied)')
    expect(settings).toContain('dirtyRef.current = true')
    expect(settings).toContain('if (!dirtyRef.current) return')
    expect(settings).toContain('e.stopPropagation()')
    expect(settings).toContain("if (e.key === 'Escape' && dirtyRef.current)")
    expect(settings).toContain('useEffect(() => () => {')
    expect(settings).toContain('const close = () => {')
    expect(settings).toContain('onClick={close}')
    expect(settings).toContain('onClick={() => { commit(); onNameTemplate() }}')
    expect(settings).toContain('onClick={() => { commit(); onFullResync() }}')
    expect(settings).toContain('className="set-pending" role="status"')
    expect(settings).toContain("t('改动还没生效，按 Enter 或点别处应用')")
    expect(read('src/styles/settings.css')).toContain('.set-pending {')
    expect(makeTranslator('en')('改动还没生效，按 Enter 或点别处应用')).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('the note box flushes on selection change and on exit', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('pendingNoteFlush(')
    expect(viewer).toContain('flushNoteRef.current()')
    expect(viewer).toContain('useEffect(() => () => flushNoteRef.current(), [sel])')
    expect(viewer).toContain('noteDirty.current = true')
    expect(viewer).toContain('onBlur={commitNote}')
    expect(viewer).toContain('saveNoteRef.current = saveNote')
  })

  it('the three cards are named non-modal dialogs that take and return focus', () => {
    const hook = read('src/lib/hooks/usePopoverFocus.ts')
    expect(hook).toContain('box.focus()')
    expect(hook).toContain('shouldHandoffFocus(active)')
    expect(hook).toContain('anchor.current?.focus()')
    expect(read('src/lib/focusTrap.ts')).toContain('export function shouldHandoffFocus(')
    const labels: Record<string, string> = {
      'FilterMenu.tsx': '筛选',
      'SortMenu.tsx': '排序',
      'ColumnPicker.tsx': '列'
    }
    for (const [file, label] of Object.entries(labels)) {
      const src = read('src/components/' + file)
      expect(src).toContain('usePopoverFocus(anchor, card)')
      expect(src).toContain('role="dialog"')
      expect(src).toContain('aria-label={labels.title}')
      expect(read('src/lib/pickerLabels.ts')).toContain(`title: t('${label}')`)
      expect(src).toContain('tabIndex={-1}')
      expect(src).not.toContain('aria-modal')
      expect(src).toContain('onKeyDown={onCardKey}')
    }
    const css = read('src/styles/overlays.css')
    expect(css).toContain('.col-picker:focus-visible {')
  })

  it('every row-menu close names its reason, and only one keeps the outside focus', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('menuCloseReturnsFocus(reason)')
    expect(menu).toContain("close('outside')")
    expect(menu).toContain("close('escape')")
    expect(menu).toContain("close('scroll')")
    expect(menu).toContain("close('resize')")
    expect(menu).toContain("close('tab')")
    expect(menu).toContain("close('choice')")
    expect(menu).toContain('opener.current?.focus()')
  })
})

describe('a restore does not enumerate the PDF folder it cannot use', () => {
  it('the short circuit keeps the queued write as the only writer', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('const existing = libraryDocById(id)')
    expect(docs).toContain('const needsMatch = !restored.localPdf && !existing?.localPdf')
    // The listing now starts before the cloud restore and is held as a
    // value, so the short circuit is a `null` held answer rather than a
    // later `await readPdfNames(...)`; the queued write still sees `[]`
    // when the row already names a PDF or the cloud answer has one.
    expect(docs).toContain('pdfDir && !existing?.localPdf')
    expect(docs).toContain('settledWork(readPdfNames(pdfDir))')
    expect(docs).toContain('takeSettled(await namesReady)')
    expect(docs).toContain('await queueLibraryWrite((lib) => {')
  })
})

describe('a clipped group title keeps its ellipsis and its count badge', () => {
  it('the title is a shrinkable element, not an anonymous flex item', () => {
    expect(read('src/components/NotesView.tsx')).toContain('className="notes-title"')
    const css = read('src/styles/overlays.css')
    expect(css).toContain('.notes-doc .notes-title {')
    expect(css.slice(css.indexOf('.notes-doc .notes-title {'), css.indexOf('.notes-count {')))
      .toContain('min-width: 0')
    expect(css).toContain('text-overflow: ellipsis')
  })
})
