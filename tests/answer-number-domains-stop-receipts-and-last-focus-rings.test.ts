/**
 * A thirty-first pass: numbers that came back from outside the app were still
 * trusted as loop bounds, lifetimes and progress values (`expires_in`, a pdf.js
 * page's text runs, a stat double, a download percent); one read of notes.json
 * still materialised the whole object; one network answer's identifiers still
 * reached a cloud PATCH without the shared door; the paging observer filled an
 * unbounded Set before the walk's row gate. On the glass, three stop buttons
 * had no pending answer, one polite region repeated a sentence twenty times,
 * four filter boxes read an IME flag off React's synthetic event that does not
 * carry it, and four focus/press/shrink rules lost to a more specific sibling.
 *
 * Pure rules, injected page fetchers, source-string guards and WCAG arithmetic.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  MAX_LOCAL_NOTES_ROWS,
  MAX_LOCAL_READING_ROWS,
  MAX_PAGED_ROWS,
  MAX_PDF_TEXT_RUNS,
  pagedPageRowsAllowed,
  pdfTextRunsAllowed
} from '../shared/readBudget'
import { PagedCollectOverflowError } from '../shared/paged'
import { collectFileDocumentIds, type FilePageRow } from '../shared/filePages'
import { shouldClearPaneFilter, shouldClearSearchBox } from '../src/lib/paneFilterInput'
import { tokenLifetimeSeconds } from '../electron/main/mendeley'
import { PALETTE } from '../src/lib/pdfgeom'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: { getAllWindows: () => [] }
}))

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const at = css.lastIndexOf(selector)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at) + 1)
}

const mendeley = read('electron/main/mendeley.ts')
const fulltext = read('electron/main/fulltext.ts')
const refsindex = read('electron/main/refsindex.ts')
const store = read('electron/main/store.ts')
const docs = read('electron/main/ipc/docs.ts')
const system = read('electron/main/ipc/system.ts')
const updater = read('electron/main/updater.ts')
const filePages = read('shared/filePages.ts')
const paneFilter = read('src/lib/paneFilterInput.ts')
const app = readAppSource(read)
const addById = read('src/components/AddByIdView.tsx')
const importView = read('src/components/ImportView.tsx')
const pdfCss = read('src/styles/pdf.css')
const firstRunCss = read('src/styles/first-run.css')
const settingsCss = read('src/styles/settings.css')
const treeActionsCss = read('src/styles/tree-actions.css')
const baseCss = read('src/styles/base.css')

/** WCAG relative luminance, the same formula the stylesheet comments use. */
function luminance(hex: string): number {
  const parts = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = parts.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}
function contrast(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe('a token endpoint answer cannot own the refresh schedule', () => {
  it('an ordinary lifetime is left alone and a broken one falls back', () => {
    expect(tokenLifetimeSeconds(3600)).toBe(3600)
    expect(tokenLifetimeSeconds(900)).toBe(900)
    for (const junk of [Infinity, -Infinity, NaN, 0, -1, undefined, null, '3600', {}]) {
      expect(tokenLifetimeSeconds(junk), String(junk)).toBe(3600)
    }
  })

  it('a finite but impossible lifetime is clamped into one day', () => {
    expect(tokenLifetimeSeconds(1e9)).toBe(24 * 60 * 60)
    expect(tokenLifetimeSeconds(0.2)).toBe(1)
    expect(mendeley).toContain('clampToRange(n, 1, MAX_TOKEN_LIFETIME_SECONDS)')
    expect(mendeley).toContain('return Date.now() / 1000 + tokenLifetimeSeconds(tok.expires_in) - 60')
  })

  it('the constructor also refuses a non-finite expiry read from disk', () => {
    const arm = mendeley.slice(
      mendeley.indexOf('constructor(tokenPath: string, tok: Token)'),
      mendeley.indexOf('private async save()')
    )
    expect(arm).toContain('!Number.isFinite(this.tok._expires_at)')
    expect(arm).toContain('this.tok._expires_at = expiryFromNow(this.tok)')
    expect(mendeley).not.toContain('if (!this.tok._expires_at) this.tok._expires_at')
  })
})

describe('a pdf.js page answer cannot own a synchronous join loop', () => {
  it('the shared rule accepts a real page and refuses an answer-shaped one', () => {
    expect(MAX_PDF_TEXT_RUNS).toBe(100_000)
    expect(pdfTextRunsAllowed(0)).toBe(true)
    expect(pdfTextRunsAllowed(MAX_PDF_TEXT_RUNS)).toBe(true)
    for (const bad of [undefined, null, NaN, Infinity, -1, 1.5, MAX_PDF_TEXT_RUNS + 1, '12']) {
      expect(pdfTextRunsAllowed(bad), String(bad)).toBe(false)
    }
  })

  it('both indexers ask the rule before their joining loop', () => {
    const ft = fulltext.slice(fulltext.indexOf('const tc = await p.getTextContent()'))
    expect(ft.slice(0, 500)).toContain('pdfTextRunsAllowed(tc.items?.length)')
    expect(ft.indexOf('pdfTextRunsAllowed(tc.items?.length)'))
      .toBeLessThan(ft.indexOf('pageTextFromRuns(tc.items'))
    const ri = refsindex.slice(refsindex.indexOf('const tc = await p.getTextContent()'))
    expect(ri.slice(0, 650)).toContain('pdfTextRunsAllowed(tc.items?.length)')
    expect(ri.indexOf('pdfTextRunsAllowed(tc.items?.length)'))
      .toBeLessThan(ri.indexOf('linesOfPage(tc.items'))
    expect(ri.slice(0, 650)).toContain("throw new Error('文本层过大')")
  })
})

describe('the last local row table and the last answer-shaped PATCH body', () => {
  it('notes.json walks keys with a counter instead of materialising values', () => {
    const arm = store.slice(store.indexOf('function notesFromRaw('), store.indexOf('export function loadNotes()'))
    expect(arm).toContain('if (++seen > MAX_LOCAL_NOTES_ROWS)')
    expect(arm).toContain('for (const k of Object.keys(raw))')
    expect(arm).not.toContain('Object.values(raw)')
    expect(arm).not.toContain('Object.assign(Object.create(null), raw)')
    expect(MAX_LOCAL_NOTES_ROWS).toBe(MAX_LOCAL_READING_ROWS)
    expect(MAX_LOCAL_NOTES_ROWS).toBe(20_000)
  })

  it('a legal-size table with too many rows is refused, not truncated', async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-rows-'))
    vi.resetModules()
    const live = await import('../electron/main/store')
    const dir = path.join(profile.dir, 'library')
    fs.mkdirSync(dir, { recursive: true })
    const rows = Object.fromEntries(
      Array.from({ length: MAX_LOCAL_NOTES_ROWS + 1 }, (_, i) => [`k${i}`, ''])
    )
    fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify(rows), 'utf-8')
    expect(() => live.loadNotes()).toThrow('notes.json 格式不正确')
    fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({ a: '一段笔记' }), 'utf-8')
    expect(live.loadNotes()).toEqual({ a: '一段笔记' })
  })

  it('the identifiers spread from POST /documents cross the same PATCH door', () => {
    const at = docs.indexOf('assertCloudInput(isCloudPatchAllowed(patch))')
    expect(at).toBeGreaterThan(0)
    expect(docs.slice(at, at + 340)).toContain('doc = acceptCloudAnswer(await c.patchDocument(created.id, patch))')
    expect(docs.slice(at - 1100, at)).toContain('const ident: Record<string, string> =')
    expect(docs.match(/assertCloudInput\(/g) ?? []).toHaveLength(13)
  })
})

afterAll(() => {
  if (profile.dir) fs.rmSync(profile.dir, { recursive: true, force: true })
})

describe('the last two answer-shaped numbers on the progress paths', () => {
  it('export:leave refuses a stat double that would poison bytes', () => {
    const arm = system.slice(system.indexOf('let size = 0'), system.indexOf('return { size }'))
    expect(arm).toContain('const statSize = (await fsp.stat(to)).size')
    expect(arm).toContain('if (exportStatSizeAllowed(statSize)) size = statSize')
    expect(system).toContain('Number.isSafeInteger(size) && size >= 0')
  })

  it('the first download-progress beat of a cycle cannot carry NaN', () => {
    const arm = updater.slice(updater.indexOf("autoUpdater.on('download-progress'"), updater.indexOf("autoUpdater.on('update-downloaded'"))
    expect(arm).toContain('clampToRange(Math.round(p.percent), 0, 100)')
    expect(arm).toContain('Number.isFinite(p.percent)')
    expect(arm).not.toContain('percent: Math.round(p.percent)')
    expect(read('src/lib/updateStatePush.ts')).toContain('if (previous === null) return true')
  })
})

describe('the paging observer is inside the walk budget too', () => {
  it('the shared page gate rejects before the unbounded Set is filled', () => {
    expect(MAX_PAGED_ROWS).toBe(50_000)
    expect(pagedPageRowsAllowed(65, 2)).toBe(false)
    expect(pagedPageRowsAllowed(64, 2)).toBe(true)
    const arm = filePages.slice(filePages.indexOf('const observe:'), filePages.indexOf('await collectPaged'))
    // /files now observes validated rows inside the shared walk, not raw fetches.
    const walk = read('shared/paged.ts')
    const guard = walk.indexOf('if (!pagedPageRowsAllowed(rows.length, limit))')
    const observe = walk.indexOf('observePage?.(rows)')
    expect(guard).toBeGreaterThan(-1)
    expect(observe).toBeGreaterThan(guard)
    expect(walk.slice(guard, observe)).toContain("throw new PagedCollectOverflowError('page', rows.length)")
    expect(filePages).toContain('collectPaged<FilePageRow>(fetchPage, limit, maxPages, undefined, options, observe)')
    expect(arm).toContain('if (ids.size >= MAX_PAGED_ROWS)')
    expect(arm.indexOf('ids.size >= MAX_PAGED_ROWS')).toBeLessThan(arm.indexOf('ids.add(row.document_id)'))
  })

  it('an oversized page is a named overflow, not a half-filled Set', async () => {
    const rows: FilePageRow[] = Array.from({ length: 65 }, (_, i) => ({ id: `f${i}`, document_id: `d${i}` }))
    await expect(collectFileDocumentIds(async () => rows, 2)).rejects.toMatchObject({
      name: 'PagedCollectOverflowError', scope: 'page', rows: 65
    })
  })

  it('a normal page keeps the old answer exactly', async () => {
    const ids = await collectFileDocumentIds(async () => [
      { id: 'f1', document_id: 'd1' },
      { id: 'f2', document_id: 'd1' }
    ], 2)
    expect(ids).toEqual(new Set(['d1']))
  })
})

describe('a CJK composition owns Escape in the four filter boxes', () => {
  it('React puts the composition flags on nativeEvent, not on the synthetic event', () => {
    expect(paneFilter).toContain('nativeEvent?: { isComposing?: boolean; keyCode?: number }')
    expect(paneFilter).toContain('!e.metaKey && !e.shiftKey && !isComposingKey(e)')
    expect(shouldClearPaneFilter({ key: 'Escape' })).toBe(true)
    expect(shouldClearPaneFilter({ key: 'Escape', isComposing: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', nativeEvent: { isComposing: true } })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', nativeEvent: { keyCode: 229 } })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', keyCode: 229 })).toBe(false)
    expect(shouldClearSearchBox({ key: 'Escape', nativeEvent: { isComposing: true } }, true)).toBe(false)
  })

  it('the four callers still pass the synthetic event through unchanged', () => {
    for (const file of [
      'src/components/FolderTree.tsx', 'src/components/NotesView.tsx',
      'src/components/TrashView.tsx', 'src/components/Toolbar.tsx'
    ]) {
      const src = read(file)
      expect(src, file).toMatch(/shouldClear(PaneFilter|SearchBox)\(e/)
    }
  })
})

describe('the last three stop buttons answer a press in the same frame', () => {
  it('the download bar owns a pending flag for both of its stop routes', () => {
    const bar = app.slice(app.indexOf('{dlRun && ('), app.indexOf('{renameRun && ('))
    expect(bar).toContain('disabled={dlStopping}')
    expect(bar).toContain('aria-busy={dlStopping || undefined}')
    expect(bar).toContain('setDlStopping(true)')
    expect(bar).toContain("translator(dlStopping ? '正在停止…' : '停止并去设置')")
    expect(bar).toContain("translator(dlStopping ? '正在停止…' : '停止')")
    expect(app).toContain('setDlStopping(false)')
  })

  it('the identifier pane retires its pending flag with the progress bar', () => {
    expect(addById).toContain('const [stopping, setStopping] = useState(false)')
    expect(addById).toContain('if (next === null && aliveRef.current) setStopping(false)')
    expect(addById).toContain('aria-busy={stopping || undefined}')
    expect(addById).toContain("t(stopping ? '正在停止…' : '停止')")
  })

  it('Ctrl/⌘+Enter does not send a half-composed identifier to the catalogue', () => {
    const at = addById.indexOf('if (!(e.ctrlKey || e.metaKey) || e.key !==')
    expect(at).toBeGreaterThan(0)
    const arm = addById.slice(at, at + 750)
    expect(arm).toContain('if (isComposingKey(e)) return')
    expect(addById.indexOf('if (isComposingKey(e)) return'))
      .toBeLessThan(addById.indexOf('void resolve()', at))
    expect(addById).toContain("import { isComposingKey } from '../lib/compositionKey'")
  })

  it('the import pane retires its pending flag and speaks one stable stage', () => {
    expect(importView).toContain('const [stopping, setStopping] = useState(false)')
    expect(importView).toContain('if (aliveRef.current) setStopping(false)')
    expect(importView).toContain('aria-busy={stopping || undefined}')
    expect(importView).toContain("t(stopping ? '正在停止…' : '停止')")
    const start = importView.indexOf('<span className="sr-only" role="status" aria-live="polite">')
    expect(start).toBeGreaterThan(0)
    const spoken = importView.slice(start, importView.indexOf('</span>', start))
    expect(spoken).toContain("t('导入中…')")
    expect(spoken).not.toContain('progress')
    expect(read('src/lib/i18n.ts')).toContain("'导入中…':")
  })
})

describe('the last focus rings, press receipts and shrink rule', () => {
  it('base.css still clears outlines at (0,4,0), so the restatements are (0,5,0)', () => {
    expect(baseCss).toContain('[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {')
    const ann = rule(pdfCss, '.ann-hit[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {')
    expect(ann).toContain('outline: 2px solid var(--paper-ring)')
    expect(ann).toContain('outline-offset: 1px')
    const cite = rule(firstRunCss, '.cite-hot[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {')
    expect(cite).toContain('outline: 2px solid var(--paper-ring)')
  })

  it('the swatch press ring clears 3:1 on all five palette chips', () => {
    const press = rule(firstRunCss, '.swatch:active:not(:disabled) {')
    expect(press).toContain('inset 0 0 0 2px var(--mark-fg)')
    // The dark and light themes answer --mark-fg with #0b2233 / #0d2a40.
    const inks = ['#0b2233', '#0d2a40']
    const dim = (hex: string): string => '#' + [1, 3, 5]
      .map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.85).toString(16).padStart(2, '0'))
      .join('')
    for (const chip of PALETTE) {
      for (const ink of inks) {
        expect(contrast(ink, chip), `${ink} on ${chip}`).toBeGreaterThan(3)
        // brightness(0.85) applies to the chip on the pressed frame.
        expect(contrast(ink, dim(chip)), `${ink} on pressed ${chip}`).toBeGreaterThan(3)
      }
      expect(contrast('#9cb1c6', chip), chip).toBeLessThan(3)
      expect(contrast('#586c83', chip), chip).toBeLessThan(4)
    }
  })

  it('a destructive right-click item has a press value different from hover', () => {
    const hover = rule(settingsCss, '.row-menu-item.danger:hover:not(:disabled) {')
    expect(hover).toContain('var(--danger-bg)')
    const active = settingsCss.slice(settingsCss.lastIndexOf('.row-menu-item.danger:active:not(:disabled) {'))
    expect(active.slice(0, 200)).toContain('background: var(--btn-active)')
    expect(settingsCss.lastIndexOf('.row-menu-item.danger:active:not(:disabled) {'))
      .toBeGreaterThan(settingsCss.indexOf('.row-menu-item.danger:hover:not(:disabled) {'))
  })

  it('the duplicate group meta line can shrink again in the narrow middle pane', () => {
    const last = treeActionsCss.slice(treeActionsCss.lastIndexOf('.dupe-group .trash-row .trash-row-open .n {'))
    expect(last.slice(0, 120)).toContain('flex: 0 1 auto')
    expect(treeActionsCss).toContain('.trash-list .trash-row .n')
  })
})
