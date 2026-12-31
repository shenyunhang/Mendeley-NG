/**
 * A focus indicator that is actually visible, a status mark that is actually
 * distinguishable, and the last unbounded write doors.
 *
 * The ordering changes in this round are answer-preserving: `byName` and the
 * annotation export's tie-break must equal the old `localeCompare` rules for
 * every pair they are given. The caps are checked at their exact boundary.
 * Everything else is a source guard because the DOM is driven by the smoke
 * run, while the contrast numbers are computed here from the real tokens.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  EXPORT_TEXT_TOO_LARGE,
  isAnnotationTableAllowed,
  isExportTextTooLargeError,
  isNoteInputAllowed,
  MAX_ANNOTATION_ROWS,
  MAX_EXPORT_TEXT,
  MAX_NOTE_DOC_ID_LENGTH,
  MAX_NOTE_TEXT
} from '../shared/ipcInputCaps'
import { byName } from '../src/lib/tree'
import { toAnnotationsMarkdown } from '../src/lib/export'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Annotation, Doc, Folder } from '../shared/types'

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

const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('the last two whole-table write doors have a bound', () => {
  it('the annotation table refuses at exactly one row past the cap', () => {
    expect(MAX_ANNOTATION_ROWS).toBeGreaterThanOrEqual(5000)
    expect(isAnnotationTableAllowed([])).toBe(true)
    expect(isAnnotationTableAllowed(new Array(MAX_ANNOTATION_ROWS).fill({}))).toBe(true)
    expect(isAnnotationTableAllowed(new Array(MAX_ANNOTATION_ROWS + 1).fill({}))).toBe(false)
    expect(isAnnotationTableAllowed(null)).toBe(false)
    expect(isAnnotationTableAllowed('rows')).toBe(false)
    expect(isAnnotationTableAllowed([{}, {}, {}], 3)).toBe(true)
    expect(isAnnotationTableAllowed([{}, {}, {}, {}], 3)).toBe(false)
    // A nonsense cap falls back to the named default rather than to zero.
    expect(isAnnotationTableAllowed([{}], Number.NaN)).toBe(true)
    expect(isAnnotationTableAllowed([{}], Infinity)).toBe(true)
    expect(isAnnotationTableAllowed([{}], 0)).toBe(true)
  })

  it('one note is bounded by its text and its document id', () => {
    expect(isNoteInputAllowed('doc-1', '')).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT))).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT + 1))).toBe(false)
    expect(isNoteInputAllowed('x'.repeat(MAX_NOTE_DOC_ID_LENGTH + 1), 'ok')).toBe(false)
    expect(isNoteInputAllowed(undefined, 'ok')).toBe(false)
    expect(isNoteInputAllowed('doc-1', undefined)).toBe(false)
    expect(isNoteInputAllowed('doc-1', 'abcd', 4)).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'abcde', 4)).toBe(false)
  })

  it('the save-dialog verdict is recognised through every IPC wrapping', () => {
    expect(isExportTextTooLargeError(EXPORT_TEXT_TOO_LARGE)).toBe(true)
    expect(isExportTextTooLargeError(`Error invoking remote method: ${EXPORT_TEXT_TOO_LARGE}`)).toBe(true)
    expect(isExportTextTooLargeError(new Error(EXPORT_TEXT_TOO_LARGE))).toBe(true)
    expect(isExportTextTooLargeError({ error: EXPORT_TEXT_TOO_LARGE })).toBe(true)
    expect(isExportTextTooLargeError('ENOENT: no such file or directory')).toBe(false)
    expect(isExportTextTooLargeError(null)).toBe(false)
    // The verdict stays out of the reader's line; only the sentence is shown.
    expect(keys.has('导出内容太大，请缩小导出范围后重试。')).toBe(true)
    expect(en('导出内容太大，请缩小导出范围后重试。')).toContain('smaller selection')
  })

  it('the guard sits before the dialog and the export hook translates it', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('if (!isWithinLength(text, MAX_EXPORT_TEXT)) return { error: EXPORT_TEXT_TOO_LARGE }')
    expect(system.indexOf('if (!isWithinLength(text, MAX_EXPORT_TEXT))'))
      .toBeLessThan(system.indexOf('await dialog.showSaveDialog', system.indexOf("'dialog:saveText'")))
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('function saveTextFailure(error: string, t: Translator): string')
    expect(hook).toContain('isExportTextTooLargeError(error)')
    expect(hook).toContain("? t('导出内容太大，请缩小导出范围后重试。')")
    expect((hook.match(/setErr\(saveTextFailure\(r\.error, t\)\)/g) ?? []).length).toBe(3)
  })

  it('the local mark and note channels use the pure rules', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('if (!isAnnotationTableAllowed(list))')
    expect(marks).toContain('if (!isNoteInputAllowed(docId, text))')
    expect(marks.indexOf('if (!isAnnotationTableAllowed(list))'))
      .toBeLessThan(marks.indexOf('await saveAnnotationsAsync(list)'))
    expect(marks.indexOf('if (!isNoteInputAllowed(docId, text))'))
      .toBeLessThan(marks.indexOf('await setNoteAsync(docId, text)'))
  })

  it('an identifier lookup stops an oversized string before two cloud URLs', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('if (!isWithinLength(value, MAX_SEARCH_QUERY)) return []')
    expect(docs.indexOf('if (!isWithinLength(value, MAX_SEARCH_QUERY))'))
      .toBeLessThan(docs.indexOf('return resolveFlights.answer(key, () => resolveIdentifier(value, bearer))'))
    expect(MAX_EXPORT_TEXT).toBeGreaterThan(1024 * 1024)
  })
})

describe('the two ordering rules keep their old answers', () => {
  const names = [
    '第 10 章', '第 2 章', 'alpha', 'Alpha', 'ALPHA', 'beta', 'B 2', 'B 10',
    '2024', '2024a', '会议', '会议记录', '', 'Zürich', 'Zurich'
  ]

  it('byName equals localeCompare pair by pair and as a sorted sequence', () => {
    const folders: Folder[] = names.map((name, i) => ({ id: `f${i}`, name, parent_id: null }))
    const old = (a: Folder, b: Folder) =>
      a.name.localeCompare(b.name, 'zh', { numeric: true, sensitivity: 'base' })
    for (const a of folders) {
      for (const b of folders) {
        expect(Math.sign(byName(a, b))).toBe(Math.sign(old(a, b)))
      }
    }
    expect([...folders].sort(byName).map((f) => f.id))
      .toEqual([...folders].sort(old).map((f) => f.id))
    const source = read('src/lib/tree.ts')
    expect(source).toContain("const NAME_ORDER = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' })")
    expect(source).toContain('NAME_ORDER.compare(a.name, b.name)')
    expect(source).not.toContain('a.name.localeCompare')
  })

  it('the annotation export tie-break equals the old ISO string collation', () => {
    const doc: Doc = { id: 'd', title: 'A paper' }
    const created = [
      '2024-01-02T10:00:00.000Z', '2023-12-31T09:00:00.000Z', '',
      '2024-01-02T09:00:00.000Z', '2025-06-01T00:00:00.000Z'
    ]
    const anns: Annotation[] = created.map((c, i) => ({
      id: `a${i}`, docId: 'd', page: 7, type: 'highlight', color: '#ffd54f',
      rects: [], text: `mark-${i}`, created: c,
      pos: [{ page: 7, x: 0, y: 500, w: 10, h: 10 }]
    }))
    const oldOrder = [...anns].sort((x, y) => {
      const yx = x.pos?.[0]?.y ?? 0
      const yy = y.pos?.[0]?.y ?? 0
      return String(x.created ?? '').localeCompare(String(y.created ?? '')) || yy - yx
    })
    const out = toAnnotationsMarkdown([doc], anns, [doc])
    // The footer lines also start with '> '; only the quoted words name
    // which annotation came next.
    const printed = out.split('\n').filter((l) => /^> mark-\d+$/.test(l)).map((l) => l.slice(2))
    expect(printed).toEqual(oldOrder.map((a) => a.text))
    const source = read('src/lib/export.ts')
    expect(source).toContain('return cx < cy ? -1 : cx > cy ? 1 : 0')
    expect(source).not.toContain("String(x.created ?? '').localeCompare")
  })
})

describe('focus, status marks and selection survive both themes', () => {
  const luminance = (hex: string): number => {
    const h = hex.replace('#', '')
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    const [r, g, b] = rgb.map((v) =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    )
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi! + 0.05) / (lo! + 0.05)
  }
  const token = (css: string, name: string): string => {
    const m = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
    if (!m) throw new Error('missing ' + name)
    return m[1]!
  }
  /** CSS opacity composites the mark over its row surface before contrast. */
  const blend = (fg: string, bg: string, alpha: number): string => {
    const ch = (s: string, i: number) => parseInt(s.replace('#', '').slice(i, i + 2), 16)
    return '#' + [0, 2, 4].map((i) =>
      Math.round(alpha * ch(fg, i) + (1 - alpha) * ch(bg, i)).toString(16).padStart(2, '0')
    ).join('')
  }
  const themes = () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    return [css.slice(0, split), css.slice(split)]
  }

  it('the third PDF status dot clears 3:1 on every row surface', () => {
    for (const theme of themes()) {
      const dot = token(theme, 'star-off')
      for (const surface of ['surface', 'surface-2', 'panel']) {
        const bg = token(theme, surface)
        expect(ratio(dot, bg)).toBeGreaterThanOrEqual(3)
        // The old 0.45 --muted dot really did fail that floor.
        expect(ratio(blend(token(theme, 'muted'), bg, 0.45), bg)).toBeLessThan(3)
      }
    }
    const table = read('src/styles/table.css')
    const block = table.slice(table.indexOf('.pdf-dot.no-pdf'), table.indexOf('/* The header', table.indexOf('.pdf-dot.no-pdf')))
    expect(block).toContain('background: var(--star-off)')
    expect(block).toContain('opacity: 1')
    expect(block).not.toContain('var(--muted)')
  })

  it('the three outranking focus rules use the solid ring', () => {
    const first = read('src/styles/first-run.css')
    const title = read('src/styles/titlebar.css')
    for (const [css, marker] of [
      [first, '.setup button.copyable:focus-visible'],
      [first, '.setup-id:focus'],
      [title, 'html.custom-title-bar .window-button:focus-visible']
    ] as [string, string][]) {
      // The setup sheet has an earlier `.setup-id:focus` that only changes
      // the border and inherits the global ring; the later one is the
      // outranking box-shadow rule this round corrected.
      const from = css.lastIndexOf(marker)
      const block = css.slice(from, css.indexOf('}', from) + 1)
      expect(block).toContain('var(--focus-ring)')
      expect(block).not.toContain('var(--accent-ring)')
    }
  })

  it('the import preview names a duplicate without dimming the row', () => {
    const view = read('src/components/ImportView.tsx')
    // The row now has its own memo boundary: the parent answers `duplicate`
    // as a boolean and the row builds the same class name from it.
    expect(view).toContain("className={'trash-row' + (duplicate ? ' dup-row' : '')}")
    expect(view).toContain('duplicate={skip.has(i)}')
    expect(view).not.toContain('opacity: 0.45')
    const css = read('src/styles/tree-actions.css')
    const block = css.slice(css.indexOf('.trash-row.dup-row'), css.indexOf('}', css.indexOf('.trash-row.dup-row')) + 1)
    expect(block).toContain('inset 3px 0 0 var(--accent)')
    expect(block).not.toContain('opacity')
  })

  it('forced colours keep a visible selected state and three PDF dot shapes', () => {
    const css = read('src/styles/base.css')
    const block = css.slice(css.indexOf('@media (forced-colors: active)'))
    expect(block).toContain('.res-row.sel,')
    expect(block).toContain('.trash-row.dup-row,')
    expect(block).toContain('outline: 1px solid Highlight')
    expect(block).toContain('.pdf-dot.cloud { background: Canvas; border-color: CanvasText; opacity: 1; }')
    expect(block).toContain('.pdf-dot.no-pdf { background: GrayText; }')
  })

  it('the English settings sheet widens the label column instead of wrapping it', () => {
    const css = read('src/styles/settings.css')
    expect(css).toContain('--set-key-width: 92px;')
    expect(css).toContain("html[lang='en'] .settings {")
    expect(css).toContain('--set-key-width: 136px;')
    expect(css).toContain('overflow-wrap: anywhere;')
  })
})

describe('focus goes back where the shortcut list promises', () => {
  it('picking a menu item returns focus to its opener', () => {
    const menu = read('src/components/MenuButton.tsx')
    const onClick = menu.slice(menu.indexOf('onClick={() => {', menu.indexOf('role="menuitem"')))
    expect(onClick.slice(0, 800)).toContain('close()')
    expect(onClick.slice(0, 800)).toContain('it.run?.()')
    expect(onClick.indexOf('close()')).toBeLessThan(onClick.indexOf('it.run?.()'))
  })

  it('closing the find bar returns focus to the pane that owns paging keys', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('findInput.current === document.activeElement')
    expect(hook).toContain('if (returning) paneRef.current?.focus()')
    expect(hook.indexOf('if (returning) paneRef.current?.focus()'))
      .toBeGreaterThan(hook.indexOf('setFindOpen(false)'))
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('onClick={() => { closeFind(); paneRef.current?.focus() }}')
  })

  it('selection is a nameable state and a stood-down layer stops claiming a role', () => {
    expect(read('src/components/SearchResults.tsx'))
      .toContain('aria-selected={selected || picked}')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('role={marking ? undefined : \'button\'}')
    expect(viewer).toContain('aria-hidden={marking || undefined}')
  })

  it('Ctrl+F answers Caps Lock in the library as it does in the reader', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    const at = app.indexOf("(e.key === 'f' || e.key === 'F')")
    expect(at).toBeGreaterThan(-1)
    expect(app.slice(at, at + 700)).toContain('modalOwnsKeys(document)')
    expect(app.slice(at, at + 700)).toContain('searchRef.current?.focus()')
  })
})

describe('waits that own a busy flag have a ceiling', () => {
  it('the three local reads on the export path use the neutral timeout line', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect((hook.match(/unresponsiveIpcError\(IPC_STATUS_TIMEOUT_MS\)/g) ?? []).length).toBe(4)
    expect(hook).toContain('window.api.pdfPlan(withPdf), IPC_STATUS_TIMEOUT_MS')
    expect(hook).toContain('window.api.loadAnnotations(), IPC_STATUS_TIMEOUT_MS')
    expect(hook).toContain('window.api.loadNotes(), IPC_STATUS_TIMEOUT_MS')
  })

  it('trashing from the details panel cannot answer nothing forever', () => {
    const app = read('src/lib/hooks/useDocumentActions.ts')
    expect(app).toContain('window.api.trashDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(app.indexOf('window.api.trashDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS'))
      .toBeLessThan(app.indexOf('setSelId(null)', app.indexOf('const detailsTrash')))
  })

  it('a late start-up pull does not publish into an unmounted hook', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('const startupAlive = useRef(true)')
    expect(hook).toContain('startupAlive.current = true')
    expect(hook).toContain('startupAlive.current = false')
    expect(hook).toContain('if (!startupAlive.current) return')
    // StrictMode's second setup has to raise the gate again, before the
    // cleanup that lowers it and before the pull reads it.
    expect(hook.indexOf('startupAlive.current = true'))
      .toBeLessThan(hook.indexOf('startupAlive.current = false'))
    const gate = hook.indexOf('if (!startupAlive.current) return')
    expect(gate)
      .toBeLessThan(hook.indexOf('applyPull(r, started, startedFolders)', gate))
  })
})
