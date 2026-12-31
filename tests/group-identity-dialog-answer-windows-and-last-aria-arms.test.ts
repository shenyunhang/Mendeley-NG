/**
 * A sixty-seventh pass: group identity, the OS save-dialog answer, the last
 * aria-busy arm, focus handoff outside the drawn window, tooltip windows and
 * bounded menu titles. Pure rules and source guards: no browser, no Electron
 * window, no real library file, no real network.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CLOUD_INPUT_REFUSED,
  isWithinLength,
  MAX_DIALOG_TEXT,
  MAX_EXPORT_PATH_LENGTH
} from '../shared/ipcInputCaps'
import { boundedSkipSampleName, MAX_SKIP_SAMPLE_ROWS, shownSkipCount } from '../shared/skipSample'
import type { SavedSearch } from '../shared/types'
import { describeActionFailure, friendlyError } from '../src/lib/actionFailure'
import { makeTranslator } from '../src/lib/i18n'
import { formatFileNames, IMPORT_NAMES_SHOWN } from '../src/lib/importPdfBatch'
import { shouldHandoffFocus } from '../src/lib/focusTrap'
import { skipNamesTitle, skipReasonLine } from '../src/lib/skipNames'
import { savedSearchTip, savedSearchTips } from '../src/lib/savedSearchTip'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const notes = () => read('src/components/NotesView.tsx')
const byId = () => read('src/components/AddByIdView.tsx')
const tree = () => read('src/components/FolderTree.tsx')
const fullText = () => read('src/components/FullTextView.tsx')
const app = () => readAppSource(read)
const system = () => read('electron/main/ipc/system.ts')

const saved = (id: string, name = id): SavedSearch =>
  ({ id, name, query: `q-${id}`, filters: [], starred: false } as unknown as SavedSearch)

describe('a notes group owns the identity it was grouped by', () => {
  it('the window carries the grouping key out of the Map', () => {
    const src = notes()
    expect(src).toContain('.map(([id, g]) => ({ id, ...g }))')
    expect(src).toContain('.sort((a, b) => b.rows.length - a.rows.length)')
    expect(src).toContain('const key = r.doc?.id ?? r.a.docId')
  })

  it('the render key, the fold id and the React key are one value', () => {
    const src = notes()
    expect(src).toContain('const groupId = g.id')
    expect(src).toContain('key={groupId} className="notes-group"')
    expect(src).toContain('if (ids.has(groupId)) ids.delete(groupId)')
    expect(src).toContain('const open = rowIds.has(groupId)')
  })

  it('no positional id can drift with the length sort', () => {
    const src = notes()
    expect(src).not.toContain('missing-${i}')
    expect(src.indexOf('.map(([id, g]) => ({ id, ...g }))'))
      .toBeLessThan(src.indexOf('const groupId = g.id'))
    expect(src).toContain('groups.slice(0, limit)')
  })
})

describe('the OS save answer reads the same path domain as the pickers', () => {
  it('the chosen path is bounded before the write', () => {
    const handler = system().slice(system().lastIndexOf("'dialog:saveText',"))
    expect(handler).toContain('if (!isWithinLength(r.filePath, MAX_EXPORT_PATH_LENGTH)) return { error: CLOUD_INPUT_REFUSED }')
    expect(handler.indexOf('if (!isWithinLength(r.filePath, MAX_EXPORT_PATH_LENGTH))'))
      .toBeLessThan(handler.indexOf('await fsp.writeFile(r.filePath'))
    expect(handler.indexOf('await fsp.writeFile(r.filePath'))
      .toBeLessThan(handler.indexOf('const exportDirFromDialog = path.dirname(r.filePath)'))
  })

  it('the bounded window still sees the remembered-directory gate', () => {
    const handler = system().slice(system().lastIndexOf("'dialog:saveText',"))
    expect(handler.slice(0, 3600)).toContain('const exportDirFromDialog = path.dirname(r.filePath)')
    expect(handler.slice(0, 3600)).toContain('if (isWithinLength(exportDirFromDialog, MAX_EXPORT_PATH_LENGTH)) {')
  })

  it('a legal answer stays inside the domain', () => {
    expect(isWithinLength('C:/p/export.bib', MAX_EXPORT_PATH_LENGTH)).toBe(true)
    expect(isWithinLength('x'.repeat(MAX_EXPORT_PATH_LENGTH + 1), MAX_EXPORT_PATH_LENGTH)).toBe(false)
  })

  it('the refusal stays readable, in both languages', () => {
    expect(describeActionFailure(CLOUD_INPUT_REFUSED)).toBe('操作没能完成，请稍后重试。')
    const zh = friendlyError(CLOUD_INPUT_REFUSED, '导出失败', makeTranslator('zh'))
    const en = friendlyError(CLOUD_INPUT_REFUSED, 'Export failed', makeTranslator('en'))
    expect(zh).not.toContain('cloud input')
    expect(en).not.toContain('cloud input')
    expect(en).toContain('Export failed')
  })
})

describe('the last disabled button announces its own busy state', () => {
  it('the retry button reads the retry index, not the pane-wide flag', () => {
    const src = byId()
    expect(src).toContain('aria-busy={retrying === qi || undefined}')
    expect(src.indexOf('aria-busy={retrying === qi || undefined}'))
      .toBeGreaterThan(src.indexOf('disabled={busy || retrying !== null}'))
    expect(src.indexOf('aria-busy={retrying === qi || undefined}'))
      .toBeLessThan(src.indexOf('onClick={() => void retryOne(qi)}'))
  })

  it('the two pane-wide busy arms keep their old count', () => {
    expect((byId().match(/aria-busy=\{busy \|\| undefined\}/g) ?? [])).toHaveLength(2)
  })
})

describe('the F2 handoff cannot lose focus outside the window', () => {
  it('the tree is a programmatic tab stop and owns a ref', () => {
    const src = tree()
    expect(src).toContain('const treeRef = useRef<HTMLDivElement>(null)')
    expect(src.indexOf('ref={treeRef}')).toBeLessThan(src.indexOf('role="tree"'))
    expect(src.slice(src.indexOf('ref={treeRef}'), src.indexOf('role="tree"'))).toContain('tabIndex={-1}')
  })

  it('a missing row falls back to the tree itself', () => {
    const src = tree()
    const effect = src.slice(src.indexOf('const id = renameReturnId.current'), src.indexOf('}, [editing])'))
    expect(effect).toContain("'.folder-row[data-folder-id]'")
    expect(effect).toContain('handed = true')
    expect(effect).toContain('if (!handed) treeRef.current?.focus()')
    expect(effect.indexOf('if (!handed) treeRef.current?.focus()'))
      .toBeGreaterThan(effect.indexOf('row.focus()'))
  })

  it('the shared rule still refuses to steal focus from another control', () => {
    expect(shouldHandoffFocus(null)).toBe(true)
    expect(shouldHandoffFocus({ tagName: 'BODY' })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: false })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: true, tagName: 'BUTTON' })).toBe(false)
  })
})

describe('the tooltip table covers only the drawn saved searches', () => {
  it('the window has a stable identity and feeds the memo', () => {
    const src = tree()
    expect(src).toContain('const shownSaved = useMemo(() => visibleSaved.slice(0, savedLimit), [visibleSaved, savedLimit])')
    expect(src).toContain('savedSearchTips(shownSaved, t), [shownSaved, t]')
    expect(src).toContain('title={savedTips.get(s.id) ?? \'\'}')
    expect(src.indexOf('const shownSaved =')).toBeLessThan(src.indexOf('const savedTips ='))
  })

  it('the pure table has one row per drawn saved search', () => {
    const rows = Array.from({ length: 12 }, (_, i) => saved(`s${i}`, `name-${i}`))
    const t = makeTranslator('en')
    const table = savedSearchTips(rows.slice(0, 4), t)
    expect([...table.keys()]).toEqual(['s0', 's1', 's2', 's3'])
    expect(table.get('s1')).toBe(savedSearchTip(rows[1]!, t))
    expect(table.get('s9')).toBeUndefined()
  })
})

describe('menu titles are a bounded sample, the clipboard is not', () => {
  const joinLine = "localPdfs.join('" + '\\n' + "')"

  it('both title arms read the shared diagnostic formatter', () => {
    const src = app()
    expect(src).toContain('formatFileNames(dois.map((x) => x.id))')
    expect(src).toContain("title: localPdfs.length ? formatFileNames(localPdfs) : translator('这些没有本地 PDF')")
    expect(src).not.toContain('title: localPdfs.length ? ' + joinLine)
  })

  it('the copied payload keeps every path, one line each', () => {
    expect(app()).toContain('() => window.api.copyText(' + joinLine + ')')
    expect(app()).toContain("dois.map((x) => x.id).join('" + '\\n' + "')")
  })

  it('a whole-library selection cannot make a runaway title', () => {
    const paths = Array.from({ length: 4000 }, (_, i) => `C:/p/${i}.pdf`)
    const title = formatFileNames(paths)
    expect(title).toContain(`… +${paths.length - IMPORT_NAMES_SHOWN}`)
    expect(title.length).toBeLessThan(IMPORT_NAMES_SHOWN * MAX_DIALOG_TEXT + 40)
    expect(title.startsWith('C:/p/0.pdf')).toBe(true)
  })

  it('one long path is capped without hiding the count', () => {
    const long = 'C:/' + 'x'.repeat(MAX_DIALOG_TEXT * 3)
    expect(formatFileNames([long]).length).toBeLessThanOrEqual(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(long)).toHaveLength(MAX_DIALOG_TEXT)
    expect(formatFileNames([long, 'C:/short.pdf'])).toContain('C:/short.pdf')
  })
})

describe('the skip chips and their count share one window', () => {
  it('one constant drives the slice, the gate and the remaining count', () => {
    const src = fullText()
    expect(src).toContain('const SKIP_CHIPS_SHOWN = 6')
    expect(src).toContain('status.skipped.slice(0, SKIP_CHIPS_SHOWN)')
    expect(src).toContain('skipTotal > SKIP_CHIPS_SHOWN')
    expect(src).toContain('{ n: skipTotal - SKIP_CHIPS_SHOWN }')
    expect(src).toContain('skipNamesTitle(status?.skipped.map((s) => s.name)')
  })

  it('duplicate basenames no longer share a key', () => {
    const src = fullText()
    expect(src).toContain('key={`${i}-${s.name}`}')
    expect(src).not.toContain('key={s.name}')
    expect(src).toContain('const line = skipReasonLine(s, t)')
  })

  it('an honest total and a bounded sample still read correctly', () => {
    const names = Array.from({ length: MAX_SKIP_SAMPLE_ROWS }, () => 'same.pdf')
    const t = makeTranslator('en')
    expect(shownSkipCount(5000, names.length)).toBe(5000)
    expect(shownSkipCount(undefined, names.length)).toBe(names.length)
    expect(skipNamesTitle(names, 5000, t)).toContain('4970')
    expect(skipReasonLine({ name: 'same.pdf', why: 'no text layer' }, t))
      .toBe('same.pdf · no text layer')
  })
})
