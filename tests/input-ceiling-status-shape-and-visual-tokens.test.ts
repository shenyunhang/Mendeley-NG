/**
 * Four surfaces that used to give the reader the wrong answer.
 *
 * - A pasted paragraph in the search box went to a main-process door that
 *   refuses anything past MAX_SEARCH_QUERY and answers with an empty list,
 *   indistinguishable from "this word is not in your library". Notes and
 *   cloud fields had the same ceiling on save with no explanation.
 * - A failed page-size read in the highlight gesture threw out of an async
 *   pointer handler and skipped the cleanup after the awaits, leaving the
 *   rubber band and the captured pointer id behind.
 * - Every full-text status source handed React a fresh object and a fresh
 *   skipped array, so an idle status repainted the whole window.
 * - The sorted column label, the update card's buttons and the menu count
 *   were below the contrast / touch / clipping rules the rest of the chrome
 *   already used.
 *
 * Pure rules are checked against the old behaviour and value grids; the rest
 * are source-level guards for wiring, the dictionary, CSS, the compiler
 * whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  atInputCap,
  clipInputText,
  inputCapMessage,
  usableInputCap
} from '../src/lib/inputCeiling'
import { sameFtStatus } from '../src/lib/ftStatusShape'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { SHORTCUTS, shortcutRows } from '../src/lib/shortcutHelp'
import { MAX_CLOUD_BODY_STRING, MAX_NOTE_TEXT, MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import type { FtStatus } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** The box before the ceiling: whatever arrived went straight into state. */
const oldValue = (value: string): string => value
/** The identifier pane and setup guide already used this "at the limit" rule. */
const oldAtCap = (value: string, cap: number): boolean => value.length >= cap

function status(over: Partial<FtStatus> = {}): FtStatus {
  return {
    indexed: 12,
    total: 20,
    building: false,
    done: 12,
    pages: 3,
    bytes: 4096,
    current: 'paper.pdf',
    skipped: [{ name: 'a.pdf', why: 'no text layer' }],
    skippedTotal: 1,
    ...over
  }
}

describe('the renderer knows the ceiling the main process enforces', () => {
  it('normalises a cap the same way the IPC guards do', () => {
    expect(usableInputCap(MAX_SEARCH_QUERY)).toBe(500)
    expect(usableInputCap(MAX_NOTE_TEXT)).toBe(256 * 1024)
    expect(MAX_CLOUD_BODY_STRING).toBe(MAX_NOTE_TEXT)
    for (const bad of [0, -1, NaN, Infinity, -Infinity]) expect(usableInputCap(bad)).toBe(0)
    expect(usableInputCap(500.9)).toBe(500)
  })

  it('clips only past the cap and keeps the old value everywhere else', () => {
    for (const cap of [0, 1, 20, MAX_SEARCH_QUERY, MAX_NOTE_TEXT]) {
      for (const length of [0, 1, 19, 21, 499, 500, 501, 600]) {
        const value = 'x'.repeat(length)
        const got = clipInputText(value, cap)
        const cut = cap > 0 && length > cap
        expect(got.clipped, `${cap}/${length}`).toBe(cut)
        expect(got.text, `${cap}/${length}`).toBe(cut ? value.slice(0, cap) : oldValue(value))
        if (cap > 0) {
          expect(got.text.length, `${cap}/${length}`).toBeLessThanOrEqual(cap)
          expect(got.text.length > cap, `${cap}/${length}`).toBe(false)
        }
      }
    }
  })

  it('a broken cap or a non-string value fails open, never blanking a field', () => {
    for (const cap of [0, -5, NaN, Infinity]) {
      expect(clipInputText('a whole paragraph', cap)).toEqual({ text: 'a whole paragraph', clipped: false })
      expect(atInputCap('a whole paragraph', cap)).toBe(false)
    }
    for (const value of [null, undefined, 12, {}, true]) {
      expect(clipInputText(value, MAX_SEARCH_QUERY)).toEqual({ text: '', clipped: false })
      expect(atInputCap(value, MAX_SEARCH_QUERY)).toBe(false)
    }
  })

  it('reaching the ceiling is the same answer as the identifier paste box', () => {
    for (const cap of [1, 20, MAX_SEARCH_QUERY]) {
      for (const length of [0, 1, 19, 20, 21, 499, 500, 501]) {
        expect(atInputCap('x'.repeat(length), cap), `${cap}/${length}`)
          .toBe(cap > 0 && oldAtCap('x'.repeat(length), cap))
      }
    }
    expect(clipInputText('x'.repeat(MAX_SEARCH_QUERY + 40), MAX_SEARCH_QUERY).clipped).toBe(true)
  })

  it('the cap sentence is one whole dictionary key in both languages', () => {
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(inputCapMessage(zh, zh('搜索词'), MAX_SEARCH_QUERY))
      .toBe('搜索词最多 500 个字符，超出的部分已省略')
    expect(inputCapMessage(en, en('搜索词'), MAX_SEARCH_QUERY))
      .toBe('Search term is limited to 500 characters; the rest was left out')
    expect(inputCapMessage(en, en('这段内容'), MAX_NOTE_TEXT))
      .toContain(String(256 * 1024))
    for (const key of ['搜索词', '这段内容', '已达上限', '{what}最多 {n} 个字符，超出的部分已省略',
      '高亮保存失败', '导入 PDF 失败', '打开选中行的操作菜单']) {
      expect(new Set(translatedKeys()).has(key), key).toBe(true)
    }
  })
})

describe('one status publisher keeps identical pushes off the render path', () => {
  it('a clone with a fresh skipped array is the same window', () => {
    const a = status()
    expect(sameFtStatus(a, status())).toBe(true)
    expect(a === status()).toBe(false)
    expect(sameFtStatus(a, a)).toBe(true)
    expect(sameFtStatus(null, null)).toBe(true)
    expect(sameFtStatus(null, status())).toBe(false)
    expect(sameFtStatus(status(), undefined)).toBe(false)
  })

  it('every field the panel reads is part of the answer', () => {
    const fields: Partial<FtStatus>[] = [
      { indexed: 13 }, { total: 21 }, { building: true }, { done: 13 },
      { pages: 1 }, { bytes: 4097 }, { current: 'other.pdf' },
      { skipped: [{ name: 'b.pdf', why: 'no text layer' }] },
      { skipped: [{ name: 'a.pdf', why: 'locked' }] },
      { skipped: [] }, { skippedTotal: 2 }, { reader: 'pdf.js failed' },
      { legacy: true }, { voided: 'budget' }, { voidedPages: 3 }
    ]
    for (const [i, over] of fields.entries()) {
      expect(sameFtStatus(status(), status(over)), `field ${i}`).toBe(false)
    }
  })

  it('absent optional fields and their empty form answer the same', () => {
    const full = status({
      current: '', skipped: [], skippedTotal: 0, reader: null,
      legacy: false, voided: null, voidedPages: 0
    })
    const lean = status()
    delete lean.current
    delete lean.reader
    delete lean.legacy
    delete lean.voided
    delete lean.voidedPages
    delete lean.skippedTotal
    lean.skipped = []
    expect(sameFtStatus(full, lean)).toBe(true)
  })

  it('a non-finite count is not a real zero', () => {
    expect(sameFtStatus(status({ done: 0 }), status({ done: NaN }))).toBe(false)
    expect(sameFtStatus(status({ bytes: 0 }), status({ bytes: Infinity }))).toBe(false)
  })

  it('a build, an import push and two polls only paint what changed', () => {
    let painted = 0
    let current: FtStatus | null = null
    const publish = (s: FtStatus) => {
      if (sameFtStatus(current, s)) return
      current = s
      painted++
    }
    const idle = status({ building: false, done: 12, current: '' })
    publish(idle)                                   // startup poll
    publish(status({ building: false, done: 12, current: '' }))  // view change poll
    publish(status({ building: false, done: 12, current: '' }))  // indexAddedMany
    expect(painted).toBe(1)
    publish(status({ building: true, done: 12, current: 'a.pdf' }))
    publish(status({ building: true, done: 13, current: 'a.pdf' }))
    publish(status({ building: true, done: 13, current: 'a.pdf' }))  // repeated beat
    expect(painted).toBe(3)
    publish(status({ building: false, done: 20, current: '' }))
    expect(painted).toBe(4)
  })

  it('the hook publishes every source through the one rule', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook).toContain("import { sameFtStatus } from '../ftStatusShape'")
    expect(hook).toContain('const publishFtStat = useCallback((s: FtStatus) => {')
    expect(hook).toContain('if (sameFtStatus(ftStatRef.current, s)) return')
    expect(hook).toContain('setFtStat: publishFtStat,')
    expect(hook.match(/publishFtStat\(s\)/g) ?? []).toHaveLength(4)
    expect(hook).not.toContain('      setFtStat(s)')
    expect(hook).toContain('commandEpoch.current.observe()')
    expect(read('src/lib/ftStatusShape.ts')).toContain('export function sameFtStatus')
    expect(read('tsconfig.node.json')).toContain('"src/lib/ftStatusShape.ts"')
  })
})

describe('a failed gesture says so and still releases the pointer', () => {
  it('the commit section is inside a guarded cleanup', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(viewer.indexOf('const onUp = async'), viewer.indexOf('const onCancel ='))
    expect(block).toContain('try {')
    expect(block).toContain('} catch (e) {')
    expect(block).toContain('} finally {')
    expect(block.indexOf('try {')).toBeLessThan(block.indexOf('commitHighlight('))
    expect(block.indexOf('} finally {')).toBeGreaterThan(block.indexOf('commitHighlight('))
    expect(block.slice(block.indexOf('} finally {'))).toContain('setDrag(null)')
    expect(block.slice(block.indexOf('} catch (e) {'))).toContain("friendlyError(e, t('高亮保存失败'), t)")
    expect(block.slice(block.indexOf('} catch (e) {'))).toContain('failureDetail(e)')
    expect(viewer).toContain('onPointerUp={onPageUp}')
  })

  it('the import pool tail has a classified failure line too', () => {
    const app = read('src/lib/hooks/useLibraryImport.ts')
    const block = app.slice(app.indexOf('const importPdfFiles = async'), app.indexOf('const onDrop = async'))
    expect(block.slice(block.lastIndexOf('} catch (e) {'))).toContain('导入 PDF 失败')
    expect(block.slice(block.lastIndexOf('} catch (e) {'))).toContain('failureDetail(e)')
    expect(block).toContain('} finally {')
  })
})

describe('the four input boxes share the ceiling and its visible sentence', () => {
  it('the search box caps, clips and announces', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'")
    expect(toolbar).toContain("from '../lib/inputCeiling'")
    expect(toolbar).toContain('maxLength={MAX_SEARCH_QUERY}')
    expect(toolbar).toContain('clipInputText(e.target.value, MAX_SEARCH_QUERY).text')
    expect(toolbar).toContain('const atCap = atInputCap(searching, MAX_SEARCH_QUERY)')
    expect(toolbar).toContain("aria-describedby={atCap ? 'search-cap-hint' : undefined}")
    expect(toolbar).toContain('className="cap-hint search-cap-hint"')
    expect(toolbar).toContain('title={capMessage}')
    expect(toolbar).toContain('<span className="sr-only">{capMessage}</span>')
    expect(toolbar).toContain('title={searchTitle}')
  })

  it('the two details fields and the batch value do the same', () => {
    const details = read('src/components/DetailsPanel.tsx')
    expect(details.match(/maxLength=\{MAX_NOTE_TEXT\}/g) ?? []).toHaveLength(2)
    expect(details.match(/clipInputText\(e\.target\.value, MAX_NOTE_TEXT\)\.text/g) ?? []).toHaveLength(2)
    // Two fields each ask atInputCap twice: once for the visible hint and
    // once for aria-describedby, so focus returning to the input is told why.
    // The expanded field list adds one aria-describedby check and one
    // whole-list hint check; it shares the same ceiling under a different
    // constant so the two MAX_NOTE_TEXT counts above stay at two.
    expect(details.match(/atInputCap\(/g) ?? []).toHaveLength(6)
    expect(details).toContain('id="abstract-cap-hint" className="cap-hint" aria-live="off"')
    expect(details).toContain('id="notes-cap-hint" className="cap-hint" aria-live="off"')
    expect(details).toContain('id="all-fields-cap-hint" className="cap-hint" aria-live="off"')
    const batch = read('src/components/BatchEdit.tsx')
    expect(batch).toContain('maxLength={MAX_CLOUD_BODY_STRING}')
    expect(batch).toContain('clipInputText(e.target.value, MAX_CLOUD_BODY_STRING).text')
    expect(batch).toContain('const atCap = atInputCap(val, MAX_CLOUD_BODY_STRING)')
    expect(batch).toContain('className="cap-hint be-cap-hint" aria-live="off"')
    expect(read('tsconfig.node.json')).toContain('"src/lib/inputCeiling.ts"')
  })

  it('the hint stays inside the scrolling toolbar row and inside the dialog', () => {
    const css = read('src/styles/layout.css')
    // .toolbar has overflow-x: auto, so an absolutely positioned card below
    // the row would be clipped by the same scroll container.
    expect(css.slice(0, css.indexOf('.toolbar > *'))).toContain('overflow-x: auto;')
    const chip = css.slice(css.indexOf('.search-cap-hint {')).split('}')[0]
    // The chip yields to the input instead of pinning the row: a fixed-width
    // sibling crushed the search box at the 1000px window floor.
    expect(chip).toContain('flex: 0 1 auto;')
    expect(chip).toContain('min-width: 0;')
    expect(chip).toContain('text-overflow: ellipsis;')
    expect(chip).toContain('white-space: nowrap;')
    expect(chip).toContain('margin-right: 26px;')
    expect(chip).not.toContain('position: absolute;')
    expect(css.slice(css.indexOf('.menu-note {')).split('}')[0]).toContain('text-overflow: ellipsis;')
    expect(read('src/styles/settings.css')).toContain('.be-cap-hint {')
  })
})

describe('contrast, touch and discoverability use the shared answers', () => {
  it('the sorted column label uses the text token, the underline keeps the ring token', () => {
    const table = read('src/components/DocTable.tsx')
    const css = read('src/styles/table.css')
    expect(table).toContain("color: sort.key === c.sort ? 'var(--accent-text)' : 'var(--fg-dim)'")
    // The underline belongs to a class now: an inline boxShadow overrode
    // the shared :focus-visible ring on every sortable header.
    expect(table).toContain("' col-sorted'")
    expect(table).not.toContain('boxShadow: sort.key')
    expect(css).toContain('inset 0 -2px 0 var(--accent)')
    expect(css).toContain('.col-head > div.col-sorted[tabindex]:focus-visible')
  })

  it('the eighth coarse pass raises the update card buttons alone', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = block.slice(block.indexOf('/* Eighth pass'))
    expect(added).toContain('.update-prompt-acts button {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('min-width: 44px;')
    expect(added.indexOf('.update-prompt-acts button {')).toBeLessThan(added.indexOf('}'))
    expect(block.slice(0, block.indexOf('/* Eighth pass'))).toContain('.col-head > div {')
  })

  it('the shortcut sheet names the row menu and the batch bar names its copy key', () => {
    const column = SHORTCUTS.map(([key]) => key)
    expect(column).toContain('Shift + F10 / Menu')
    expect(shortcutRows(makeTranslator('en')).find(([key]) => key === 'Shift + F10 / Menu')?.[1])
      .toBe('Open the actions menu for the selected row')
    expect(shortcutRows(makeTranslator('en')).at(-1)).toEqual(['Double-click a paper', 'Open the reading view'])
    expect(readAppSource(read)).toContain("title={translator('把选中条目的格式化引文复制到剪贴板  (Ctrl+Shift+C)')}")
    expect(read('src/components/LibraryList.tsx')).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}')
    expect(read('src/lib/hooks/usePdfFind.ts')).toBeTruthy()
  })

  it('the real-window smoke drives the capped paste', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('"z".repeat(520)')
    expect(smoke).toContain('atCap.cap === 500 && atCap.len === 500')
    expect(smoke).toContain("atCap.described === 'search-cap-hint'")
    expect(smoke).toContain('clearing the capped word retires the hint and the table')
  })

  it('the handoff records all four threads', () => {
    const handoff = read('HANDOFF.md')
    for (const text of ['src/lib/inputCeiling.ts', 'src/lib/ftStatusShape.ts',
      '划选高亮失败不再留下橡皮筋', '全文状态只有一个发布口', '第八批 coarse 触控与列头对比度']) {
      expect(handoff).toContain(text)
    }
  })
})
