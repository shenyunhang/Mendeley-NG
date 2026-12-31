/**
 * The renderer's last whole-window identity answer, the empty search box's
 * scope-aware sentence, and three small surfaces where a wait or a disabled
 * reason used to be invisible.
 *
 * No browser, no Electron. Source-string checks are the same shape as the
 * other guard suites in tests/, so a later edit cannot quietly drop a wiring
 * point while leaving the pure rule in place.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { folderAnswerChanged, folderAnswerOrCurrent, libraryAnswerChanged, libraryAnswerOrCurrent } from '../shared/libraryAnswer'
import { applyDetailsAnswer } from '../shared/detailsAnswer'
import { searchBoxTitle, searchPlaceholderKey, SEARCH_PLACEHOLDER_KEY } from '../src/lib/recentSearches'
import { MENU_DISABLED_HINT, menuDisabledHint } from '../src/lib/menuDisabledHint'
import { MENU_ACCESSIBLE_KEYS } from '../src/lib/menuNav'
import { updateActionFor } from '../src/lib/updateAction'
import { makeTranslator, translate, translatedKeys } from '../src/lib/i18n'
import type { Library } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const en = (text: string) => translate('en', text)
const keys = new Set(translatedKeys())

const doc = (id: string, starred: boolean) => ({ id, title: `Paper ${id}`, starred })
const tables = () => ({
  docs: [doc('a', true), doc('b', false)],
  folders: [{ id: 'f', name: 'Papers' }]
})
const cloneOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('a whole-library answer that says nothing new keeps its identity', () => {
  it('compares by value because IPC answers are structured clones', () => {
    const current = tables()
    expect(libraryAnswerChanged(current, cloneOf(current))).toBe(false)
    expect(libraryAnswerChanged(current, current)).toBe(false)
    expect(libraryAnswerChanged(null, cloneOf(current))).toBe(true)
    expect(libraryAnswerChanged(undefined, cloneOf(current))).toBe(true)
  })

  it('notices a field, a length, an order and a folder change', () => {
    const current = tables()
    const star = cloneOf(current)
    star.docs[0].starred = false
    expect(libraryAnswerChanged(current, star)).toBe(true)
    expect(libraryAnswerChanged(current, { docs: current.docs.slice(0, 1), folders: current.folders })).toBe(true)
    expect(libraryAnswerChanged(current, { docs: current.docs.slice().reverse(), folders: current.folders })).toBe(true)
    expect(libraryAnswerChanged(current, { docs: current.docs, folders: [] })).toBe(true)
  })

  it('treats an undefined-valued key as absent, like JSON.stringify', () => {
    const current = tables()
    const answer = cloneOf(current)
    Object.assign(answer.docs[0], { note: undefined })
    expect(libraryAnswerChanged(current, answer)).toBe(false)
  })

  it('a deep or exotic row takes the old always-changed path', () => {
    const current = tables()
    const deep = cloneOf(current)
    Object.assign(deep.docs[0], {
      authors: [{ nested: { deeper: { deepest: { yet: { more: { end: 'x' } } } } } }]
    })
    expect(libraryAnswerChanged(current, deep)).toBe(true)
  })

  it('the read-back hands back the very object already on screen', () => {
    const current = { ...cloneOf(tables()), syncedAt: '2026-12-21T00:00:00.000Z' } as Library
    const answer = { ...cloneOf(tables()), syncedAt: '2026-12-22T00:00:00.000Z' } as Library
    expect(libraryAnswerOrCurrent(current, answer)).toBe(current)
    expect(libraryAnswerOrCurrent(null, answer)).toBe(answer)
    const changed = { ...answer, docs: [doc('a', false), doc('b', false)] } as Library
    expect(libraryAnswerOrCurrent(current, changed)).toBe(changed)
  })

  it('both full-library reads go through the gate, folders keep their own answer', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain("folderAnswerOrCurrent, libraryAnswerChanged, libraryAnswerOrCurrent } from '../../../shared/libraryAnswer'")
    expect(hook).toContain('if (libraryAnswerChanged(l, { docs, folders })) {')
    expect(hook).toContain('const shown = libraryAnswerOrCurrent(current, next)')
    expect(hook).toContain('if (shown !== current) {')
    // The three-way reconcile stays in front of both gates.
    expect(hook.indexOf('reconcileSyncWrite({')).toBeLessThan(hook.indexOf('if (libraryAnswerChanged(l,'))
    expect(hook).toContain('setFolders((fs) => folderAnswerOrCurrent(fs, folders))')
    expect(hook).toContain('setFolders((fs) => folderAnswerOrCurrent(fs, shown.folders))')
    expect(hook).toContain('setFolders((fs) => folderAnswerOrCurrent(fs, result.library.folders))')
    expect(hook).toContain('return true')
  })

  it('a value-identical folder answer keeps the array React already holds', () => {
    const current = tables().folders
    const answer = cloneOf(current)
    expect(folderAnswerChanged(current, answer)).toBe(false)
    expect(folderAnswerOrCurrent(current, answer)).toBe(current)
    expect(folderAnswerOrCurrent(current, [...answer, { id: 'g', name: 'New' }]))
      .toEqual([...current, { id: 'g', name: 'New' }])
    expect(folderAnswerChanged(current, [...answer].reverse())).toBe(current.length > 1)
    const renamed = cloneOf(current)
    renamed[0].name = 'Renamed'
    expect(folderAnswerChanged(current, renamed)).toBe(true)
    expect(folderAnswerOrCurrent(current, renamed)).toBe(renamed)
  })

  it('the smoke run checks the gate with fixed rows', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("import { libraryAnswerChanged } from '../../shared/libraryAnswer'")
    expect(smoke).toContain('libraryAnswerChanged(null, cloned)')
    expect(smoke).toContain('an unchanged pull keeps its identity, and the placeholder follows the scope')
  })
})

describe('one flag echo cannot redraw the whole window', () => {
  it('applyDetailsAnswer hands the same array back for an unchanged echo', () => {
    const docs = [doc('a', true), doc('b', false)]
    expect(applyDetailsAnswer(docs, docs[0])).toBe(docs)
    const changed = applyDetailsAnswer(docs, { ...docs[0], starred: false })
    expect(changed).not.toBe(docs)
    expect(changed[0].starred).toBe(false)
    expect(changed[1]).toBe(docs[1])
  })

  it('setFlags shares the details pane merge', () => {
    const app = readAppSource(read)
    expect(app).toContain('const docs = applyDetailsAnswer(l.docs, updated)')
    expect(app).not.toContain('patchedRow(x, updated)')
    expect(read('electron/main/smoke.ts')).toContain("appSrc.includes('const docs = applyDetailsAnswer(l.docs, updated)')")
    expect(read('tests/reattach-answer-epoch-flags-and-twenty-second-coarse.test.ts'))
      .toContain('const docs = applyDetailsAnswer(l.docs, updated)')
  })
})

describe('the empty search box says what it will actually search', () => {
  it('one whole dictionary key per scope, all with a stable selector prefix', () => {
    for (const [scope, key] of Object.entries(SEARCH_PLACEHOLDER_KEY)) {
      expect(keys.has(key), scope).toBe(true)
      expect(key.startsWith('搜索'), scope).toBe(true)
      expect(en(key)).not.toBe(key)
      expect(searchPlaceholderKey('list', scope as keyof typeof SEARCH_PLACEHOLDER_KEY)).toBe(key)
    }
    expect(searchPlaceholderKey('list')).toBe(SEARCH_PLACEHOLDER_KEY.all)
  })

  it('the full-text view wins over the stored scope, as the tooltip does', () => {
    expect(searchPlaceholderKey('fulltext', 'title')).toBe(SEARCH_PLACEHOLDER_KEY.body)
    expect(searchPlaceholderKey('fulltext')).toBe(SEARCH_PLACEHOLDER_KEY.body)
    expect(searchBoxTitle(en, 'fulltext', 'title'))
      .toContain('Searches PDF bodies, not bibliography fields')
    expect(searchBoxTitle(en, 'list', 'title')).toContain('Searches only the title')
  })

  it('the toolbar uses the same rule for placeholder and title', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("import { searchBoxTitle, searchPlaceholderKey } from '../lib/recentSearches'")
    expect(toolbar).toContain('placeholder={t(searchPlaceholderKey(p.view.kind, p.scope))}')
    expect(toolbar).toContain('title={searchTitle}')
    expect(read('tsconfig.node.json')).toContain('"shared/**/*.ts"')
  })
})

describe('a reason and a wait reach the accessibility tree', () => {
  it('the row menu announces its keys and its disabled reasons', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}')
    expect(menu).toContain('aria-label={t(\'行操作菜单\')}')
    expect(menu).toContain('{it.disabled && it.title && it.title !== it.label && (')
    expect(menu).toContain('<span className="sr-only"> · {it.title}</span>')
    expect(MENU_ACCESSIBLE_KEYS).toBe('ArrowUp ArrowDown Home End Enter Escape')
    // The visible label is still what the eye can press: smoke reads it
    // without the new sr-only reason, as it already does for 更多.
    expect(read('electron/main/smoke.ts')).toContain('b.find(x=>label(x)==="在文件夹中显示")')
  })

  it('a slow clipboard channel shows and says that it is copying', () => {
    const copy = read('src/components/CopyValueButton.tsx')
    expect(copy).toContain('aria-busy={busy || undefined}')
    expect(copy).toContain('{busy && <span className="busy-dot" />}')
    expect(copy).toContain("{copied ? t('已复制') : busy ? t('正在复制…') : ''}")
    expect(keys.has('正在复制…')).toBe(true)
    expect(en('正在复制…')).toBe('Copying…')
    // The existing guard and receipt timer are untouched.
    expect(copy).toContain('if (busy) return')
    expect(copy).toContain('RECEIPT_MS')
  })

  it('the update item shares the settings wording and says why it is off', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('t(updateActionFor(p.upd).labelKey, updateActionFor(p.upd).labelVars)')
    expect(toolbar).toContain('disabled: updateActionFor(p.upd).disabled,')
    expect(toolbar).toContain("menuDisabledHint(t, 'updateBusy')")
    expect(keys.has(MENU_DISABLED_HINT.updateBusy)).toBe(true)
    expect(en(MENU_DISABLED_HINT.updateBusy)).toBe('An update is in progress. Wait for it to finish.')
    expect(menuDisabledHint(makeTranslator('zh'), 'updateBusy')).toBe(MENU_DISABLED_HINT.updateBusy)
    expect(updateActionFor({ phase: 'checking' }).labelKey).toBe('检查中…')
    expect(updateActionFor({ phase: 'downloading', percent: 37 }).labelVars).toEqual({ percent: 37 })
  })
})
