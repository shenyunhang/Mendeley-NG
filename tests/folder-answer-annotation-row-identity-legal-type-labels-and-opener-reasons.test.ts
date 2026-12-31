/**
 * The value-identical answers that were still rebuilding whole window state,
 * the legal document types that were printed as internal identifiers, and the
 * disabled toolbar openers that had no reason a reader could hear.
 *
 * No browser, no Electron. Pure rules are exercised with fixed rows; wiring,
 * dictionary keys, the whitelist, the handoff conventions and the smoke
 * judgement are checked as source strings in the same shape as the other
 * guard suites in tests/.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { folderAnswerChanged, folderAnswerOrCurrent } from '../shared/libraryAnswer'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import {
  annotationRowsOrCurrent,
  scopedAnnotationRowsOrCurrent
} from '../src/lib/annotationRowsAnswer'
import { createNotesPaneSnapshot, notesPaneAnswer } from '../src/lib/notesPaneAnswer'
import { docTypeLabel, EXTRA_TYPE_LABELS, UNKNOWN_TYPE_LABEL } from '../src/lib/extraTypeLabels'
import { candidateTypeLabel } from '../src/lib/candidateLabels'
import { DOC_TYPES, DOC_TYPE_LABELS } from '../src/lib/doctypes'
import { MENU_DISABLED_HINT, menuDisabledHint, menuItemTitle } from '../src/lib/menuDisabledHint'
import { MENU_ACCESSIBLE_KEYS } from '../src/lib/menuNav'
import { makeTranslator, translate, translatedKeys } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const en = (text: string) => translate('en', text)
const zh = makeTranslator('zh')
const enT = makeTranslator('en')
const keys = new Set(translatedKeys())
const cloneOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const folder = (id: string, name: string) => ({ id, name })
const mark = (id: string, docId = 'paper') => ({ id, docId, rects: [{ x: 1 }] })

describe('the last two renderer tables ask the value question', () => {
  it('a cloned folder answer keeps the array React is holding', () => {
    const current = [folder('f', 'Papers'), folder('g', 'Reading')]
    const answer = cloneOf(current)
    expect(folderAnswerChanged(current, answer)).toBe(false)
    expect(folderAnswerOrCurrent(current, answer)).toBe(current)
    expect(answer).not.toBe(current)
    expect(folderAnswerChanged(current, [...answer].reverse())).toBe(true)
    expect(folderAnswerChanged(current, answer.slice(0, 1))).toBe(true)
    const renamed = cloneOf(current)
    renamed[1].name = 'Renamed'
    expect(folderAnswerChanged(current, renamed)).toBe(true)
    expect(folderAnswerOrCurrent(current, renamed)).toBe(renamed)
  })

  it('the folder gate uses the same bounded per-row rule as the library gate', () => {
    const current = [folder('f', 'Papers')]
    const deep = [{ ...current[0], nested: { a: { b: { c: 1 } } } }]
    expect(folderAnswerChanged(current, deep)).toBe(true)
    expect(folderAnswerOrCurrent(current, deep)).toBe(deep)
    expect(annotationTableChanged(current, cloneOf(current))).toBe(false)
  })

  it('all three full-library reads take the updater form of the folder gate', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('folderAnswerOrCurrent, libraryAnswerChanged, libraryAnswerOrCurrent')
    expect((hook.match(/setFolders\(\(fs\) => folderAnswerOrCurrent\(fs, /g) ?? [])).toHaveLength(3)
    expect(hook).not.toContain('setFolders(folders)')
    expect(hook).not.toContain('setFolders(shown.folders)')
    // The three-way reconcile and the lib gate stay in front of the new gate.
    expect(hook.indexOf('reconcileSyncWrite({')).toBeLessThan(hook.indexOf('if (libraryAnswerChanged(l,'))
    expect(hook).toContain('if (libraryAnswerChanged(l, { docs, folders })) {')
  })

  it('a cloned annotation table keeps its identity in both renderer shapes', () => {
    const current = [mark('a'), mark('b')]
    const answer = cloneOf(current)
    expect(annotationRowsOrCurrent(current, answer)).toBe(current)
    expect(annotationRowsOrCurrent(current, [...answer, mark('c')])).toHaveLength(3)
    const moved = cloneOf(current)
    moved[0].rects[0].x = 2
    expect(annotationRowsOrCurrent(current, moved)).toBe(moved)
    expect(annotationRowsOrCurrent(current, [...answer].reverse())).not.toBe(current)
    // The scoped answer is the reader's one-paper-at-a-time shape.
    const scoped = { docId: 'paper', value: current }
    expect(scopedAnnotationRowsOrCurrent(scoped, { docId: 'paper', value: answer })).toBe(scoped)
    expect(scopedAnnotationRowsOrCurrent(null, { docId: 'paper', value: answer }).docId).toBe('paper')
    const other = { docId: 'other', value: answer }
    expect(scopedAnnotationRowsOrCurrent(scoped, other)).toBe(other)
    expect(scopedAnnotationRowsOrCurrent(scoped, { docId: 'paper', value: moved }).value).toBe(moved)
    expect(annotationTableChanged(current, answer)).toBe(false)
  })

  it('the notes pane snapshot publishes the same identity for the same answer', () => {
    const snap = createNotesPaneSnapshot<string>([])
    const first = ['a']
    expect(snap.publish(first)).toBe(first)
    const same = ['a']
    expect(snap.publish(same)).toBe(first)
    expect(snap.read()).toBe(first)
    const second = ['a', 'b']
    expect(snap.publish(second)).toBe(second)
    expect(snap.read()).toBe(second)
    // The epoch rule itself is untouched.
    expect(notesPaneAnswer(false, ['late'], second)).toEqual({ rows: second, maySetAnns: false })
    const src = read('src/lib/notesPaneAnswer.ts')
    expect(src).toContain("import { annotationRowsOrCurrent } from './annotationRowsAnswer'")
    expect(src).toContain('publish: (next) => { rows = annotationRowsOrCurrent(rows, next); return rows }')
    const app = readAppSource(read)
    expect(app).toContain('if (pane.maySetAnns) setAnns(annsLive.current.publish(pane.rows))')
    expect((app.match(/annsLive\.current\.publish\(/g) ?? [])).toHaveLength(4)
  })

  it('all three reader answers go through the scoped identity gate', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain("import { scopedAnnotationRowsOrCurrent } from '../annotationRowsAnswer'")
    expect(hook).toContain('setAnnotationsAnswer((prev) => scopedAnnotationRowsOrCurrent(prev, state))')
    expect((hook.match(/setAnnotationsAnswer\(\(prev\) => scopedAnnotationRowsOrCurrent\(prev, \{ docId, value: answer\.rows \}\)\)/g) ?? [])).toHaveLength(2)
    expect(hook).not.toContain('setAnnotationsAnswer({ docId, value: answer.rows })')
    // The epoch and alive guards in front of those writes stay put.
    expect(hook).toContain('if (alive.current && docIdRef.current === docId) {')
  })
})

describe('a legal document type gets a plain label in both languages', () => {
  it('names the four accepted types the dropdown cannot set', () => {
    expect(Object.keys(EXTRA_TYPE_LABELS).sort()).toEqual(['bill', 'case', 'hearing', 'statute'])
    expect(docTypeLabel('statute', zh)).toBe('法规')
    expect(docTypeLabel('case', zh)).toBe('判例')
    expect(docTypeLabel('bill', zh)).toBe('法案')
    expect(docTypeLabel('hearing', zh)).toBe('听证记录')
    expect(docTypeLabel('statute', enT)).toBe('Statute')
    expect(docTypeLabel('case', enT)).toBe('Court case')
    expect(docTypeLabel('bill', enT)).toBe('Bill')
    expect(docTypeLabel('hearing', enT)).toBe('Hearing')
  })

  it('an unknown future type is a plain name, not an internal identifier', () => {
    expect(UNKNOWN_TYPE_LABEL).toBe('其他类型')
    expect(docTypeLabel('a-brand-new-type', zh)).toBe('其他类型')
    expect(docTypeLabel('a-brand-new-type', enT)).toBe('Other type')
    expect(docTypeLabel(null, zh)).toBe('')
    expect(docTypeLabel(undefined, enT)).toBe('')
    // The old model printed the value verbatim; keep that contrast explicit.
    expect(DOC_TYPE_LABELS['a-brand-new-type'] ?? 'a-brand-new-type').toBe('a-brand-new-type')
    expect(candidateTypeLabel('statute', enT)).toBe('Statute')
    expect(candidateTypeLabel('generic', zh)).toBe('其他')
  })

  it('every type label is a dictionary key and the editing dropdown is unchanged', () => {
    for (const label of [...Object.values(DOC_TYPE_LABELS), ...Object.values(EXTRA_TYPE_LABELS), UNKNOWN_TYPE_LABEL]) {
      expect(keys.has(label), label).toBe(true)
      expect(en(label), label).not.toBe(label)
    }
    expect(DOC_TYPES).toHaveLength(13)
    expect(Object.keys(DOC_TYPE_LABELS).sort()).toEqual([...DOC_TYPES].sort())
  })

  it('the candidate label delegates to the one rule for all three views', () => {
    const labels = read('src/lib/candidateLabels.ts')
    expect(labels).toContain("import { docTypeLabel } from './extraTypeLabels'")
    expect(labels).toContain('return docTypeLabel(type, t)')
    expect(labels).not.toContain('DOC_TYPE_LABELS[type] ?? type')
    expect(read('src/components/TrashedDocPanel.tsx')).toContain('candidateTypeLabel(doc.type, t)')
    expect(read('src/components/ImportView.tsx')).toContain('candidateTypeLabel(e.type, t)')
    expect(read('src/components/AddByIdView.tsx')).toContain('candidateTypeLabel(c.patch.type, t)')
  })
})

describe('a disabled opener says why and names the keys it answers', () => {
  it('the two new reasons are whole dictionary keys with English answers', () => {
    for (const why of ['noDocsToExport', 'noSelectionToCopy'] as const) {
      const sentence = MENU_DISABLED_HINT[why]
      expect(keys.has(sentence), why).toBe(true)
      expect(menuDisabledHint(zh, why)).toBe(sentence)
      expect(en(sentence)).not.toBe(sentence)
    }
    expect(en(MENU_DISABLED_HINT.noDocsToExport)).toBe('There are no papers yet. Import or sync before exporting.')
    expect(menuItemTitle('does X', MENU_DISABLED_HINT.noDocsToExport, false)).toBe('does X')
    expect(menuItemTitle('does X', MENU_DISABLED_HINT.noDocsToExport, true)).toBe(MENU_DISABLED_HINT.noDocsToExport)
  })

  it('the opener swaps its title and puts the reason in the accessible name', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('disabledHint?: string')
    expect(menu).toContain('title={menuItemTitle(title, disabledHint, !!disabled)}')
    expect(menu).toContain('aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}')
    expect(menu).toContain('{disabled && disabledHint && disabledHint !== label && (')
    expect(menu).toContain('<span className="sr-only"> · {disabledHint}</span>')
    // The popup keeps its own key declaration and its own item reasons.
    expect((menu.match(/aria-keyshortcuts=\{MENU_ACCESSIBLE_KEYS\}/g) ?? [])).toHaveLength(2)
    expect(menu).toContain('title={menuItemTitle(it.title, it.disabledHint, !!it.disabled)}')
    expect(MENU_ACCESSIBLE_KEYS).toBe('ArrowUp ArrowDown Home End Enter Escape')
  })

  it('the toolbar wires both reasons without changing the visible labels', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("disabledHint={!p.docs.length ? menuDisabledHint(t, 'noDocsToExport') : undefined}")
    expect(toolbar).toContain("disabled={!p.docs.length}")
    expect(toolbar).toContain("? menuDisabledHint(t, 'noSelectionToCopy')")
    expect(toolbar).toContain('<span className="sr-only"> · {menuDisabledHint(t, \'noSelectionToCopy\')}</span>')
    expect(toolbar).not.toContain("aria-describedby={!p.target.length ? 'cite-disabled-hint' : undefined}")
    expect(toolbar).toContain("{t('复制引文')}")
    expect(toolbar).toContain("label={p.exportBusy ? t('导出中…') : t('导出')}")
  })
})

describe('the new rules are whitelisted, documented and checked on a real run', () => {
  it('the two pure modules are in the node type-check whitelist', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/annotationRowsAnswer.ts"')
    expect(config).toContain('"src/lib/extraTypeLabels.ts"')
    expect(config).toContain('"shared/**/*.ts"')
  })

  it('the handoff records the four conventions', () => {
    const handoff = read('HANDOFF.md').slice(-64000)
    expect(handoff).toContain('文件夹列表自己的答案也认「没变」')
    expect(handoff).toContain('标注表答复的渲染层身份门')
    expect(handoff).toContain('法律文献类型不再上屏内部标识符')
    expect(handoff).toContain('禁用的菜单 opener 也说原因')
  })

  it('the smoke run checks the gates and the labels with fixed rows', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("import { annotationRowsOrCurrent, scopedAnnotationRowsOrCurrent } from '../../src/lib/annotationRowsAnswer'")
    expect(smoke).toContain("import { docTypeLabel } from '../../src/lib/extraTypeLabels'")
    expect(smoke).toContain('unchanged annotation and folder answers keep their identity, and a legal type gets a plain name')
    expect(smoke).toContain("docTypeLabel('a-brand-new-type', t) === 'Other type'")
  })
})
