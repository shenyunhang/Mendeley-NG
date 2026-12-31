/**
 * The reader is one instance across papers, so a cloud download started under
 * one paper must not paint its answer on the next one. The continuous-scroll
 * preference is a window-wide setting, so the reader must not re-read the
 * whole config on every mount. And the same command offered from two places
 * must carry the same busy state and the same explanation.
 *
 * Pure rules are exercised directly; the wiring and the shared wording are
 * checked at source level because the DOM driving lives in the smoke run.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createDocumentScope } from '../src/lib/documentScope'
import {
  EXPORT_BUSY_TITLE,
  EXPORT_FORMAT_LABEL,
  exportFormatTitle
} from '../src/lib/exportFormatTitles'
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
const read = (p: string): string =>
  fs.readFileSync(path.join(repoRoot(), p), 'utf-8').replace(/\r\n/g, '\n')

const viewer = () => read('src/components/PdfViewer.tsx')
const app = () => readAppSource(read)
const config = () => read('src/lib/hooks/useConfig.ts')

describe('a late download answer knows which paper asked', () => {
  it('a switch invalidates the pending action, including A to B to A', () => {
    const scope = createDocumentScope('A')
    const at = scope.epoch()
    expect(scope.isCurrent('A', at)).toBe(true)
    scope.switchTo('A') // an ordinary re-render is not a switch
    expect(scope.epoch()).toBe(at)
    expect(scope.isCurrent('A', at)).toBe(true)
    scope.switchTo('B')
    expect(scope.isCurrent('A', at)).toBe(false)
    scope.switchTo('A')
    expect(scope.isCurrent('A', at)).toBe(false)
    expect(scope.isCurrent('A', scope.epoch())).toBe(true)
    expect(scope.current()).toBe('A')
  })

  it('the epoch captured before the await is the one the answer is checked with', () => {
    const scope = createDocumentScope('A')
    const at = scope.epoch()
    const writes: string[] = []
    const answer = (outcome: string) => { if (scope.isCurrent('A', at)) writes.push(outcome) }
    scope.switchTo('B')
    answer('saved to A')
    scope.switchTo('A')
    answer('saved to A again')
    expect(writes).toEqual([])
  })

  it('the reader keeps one scope, guards its answers and resets on a paper switch', () => {
    const src = viewer()
    expect(src).toContain("import { createDocumentScope } from '../lib/documentScope'")
    expect(src).toContain('const downloadScope = useRef(createDocumentScope(doc.id))')
    expect(src).toContain('downloadScope.current.switchTo(doc.id)')
    expect(src).toContain('const at = downloadScope.current.epoch()')
    expect(src).toContain('const current = () => downloadScope.current.isCurrent(id, at)')
    // one after the download answer and one in its catch, one after the
    // credential import and one in its catch
    expect((src.match(/if \(!current\(\)\) return/g) ?? []).length).toBe(4)
    expect(src).toContain('if (current()) setBusy(false)')
    expect(src).toContain('window.api.downloadPdf(id), IPC_PDF_DOWNLOAD_TIMEOUT_MS')
    expect(src).toContain('}, [doc.localPdf, doc.id, openRetry])')
    for (const clear of ['setBusy(false)', 'setDownloadNeedsToken(false)', 'setImportingToken(false)']) {
      const reset = src.slice(src.indexOf('  useEffect(() => {\n    setPage(1)'), src.indexOf('if (!doc.localPdf) return'))
      expect(reset, clear).toContain(clear)
    }
  })
})

describe('the continuous-scroll preference is read once for the window', () => {
  it('the config hook hydrates and returns the flag', () => {
    const src = config()
    expect(src).toContain('const [pdfContinuous, setPdfContinuous] = useState(false)')
    expect(src).toContain("if (typeof c.pdfContinuous === 'boolean') setPdfContinuous(c.pdfContinuous)")
    expect(src).toMatch(/pdfContinuous,\s*setPdfContinuous,/)
  })

  it('the app owns the toggle and passes the flag to the memoised reader', () => {
    const src = app()
    expect(src).toContain('const next = !pdfContinuous')
    expect(src).toContain('setPdfContinuous(next)')
    expect(src).toContain('void writeConfig({ pdfContinuous: next })')
    expect(src).toContain('}, [pdfContinuous])')
    expect(src.indexOf('const toggleContinuous = useCallback'))
      .toBeLessThan(src.indexOf('const reader = selected ? ('))
    expect(src).toContain('continuous={pdfContinuous}')
    expect(src).toContain('onToggleContinuous={toggleContinuous}')
  })

  it('the reader no longer reads config or writes it from a state updater', () => {
    const src = viewer()
    expect(src).toMatch(/  continuous,\s*onToggleContinuous,/)
    expect(src).toContain('onToggleContinuous: () => void')
    expect(src).toContain('onClick={onToggleContinuous}')
    expect(src).not.toContain('window.api.getConfig()')
    expect(src).not.toContain('writeConfig(')
    expect(src).not.toContain('setContinuous(')
  })

  it('the smoke failure count follows the named report that moved', () => {
    expect(read('electron/main/smoke.ts')).toContain('reports.length === 7')
  })

  it('the legacy index check waits for a background build instead of racing it', () => {
    const smoke = read('electron/main/smoke.ts')
    const legacy = smoke.slice(
      smoke.indexOf('// The index on disk starts out written by an older version'),
      smoke.indexOf("log(\n    'click 全文'")
    )
    expect(legacy).toContain('ftCancel()')
    expect(legacy).toContain('ftStatus([]).building')
    expect(legacy).toContain('the throwaway index is idle before the legacy check')
    expect(legacy).toContain('ftClear()')
    expect(legacy).toContain('initFullText(process.env.MENDELEY_FT_DIR || dataDir())')
    expect(legacy).toContain("JSON.stringify({ version: 1, pages: 3, entries: {} })")
    expect(legacy.indexOf('initFullText(')).toBeLessThan(legacy.indexOf('fs.writeFileSync('))
  })
})

describe('one wording for the three bibliography formats', () => {
  const zh = makeTranslator('zh')
  const en = makeTranslator('en')
  const keys = new Set(translatedKeys())

  it('every format has a label and a whole-sentence title in both languages', () => {
    expect(EXPORT_FORMAT_LABEL).toEqual({
      bib: 'BibTeX', ris: 'RIS', endnote: 'EndNote XML'
    })
    for (const format of ['bib', 'ris', 'endnote'] as const) {
      const title = exportFormatTitle(format, false, zh)
      expect(keys.has(title), title).toBe(true)
      expect(en(title)).not.toBe(title)
    }
    expect(exportFormatTitle('bib', false, en)).toBe(
      'Write the current list as a BibTeX file, readable by Zotero / JabRef / LaTeX'
    )
    expect(exportFormatTitle('endnote', false, en)).toBe(
      'Write the current list as an EndNote XML file'
    )
  })

  it('a save dialog still open says why, in the interface language', () => {
    expect(exportFormatTitle('ris', true, zh)).toBe(EXPORT_BUSY_TITLE)
    expect(exportFormatTitle('ris', true, en)).toBe(
      'The previous export is still asking where to save; choose or cancel there before exporting again.'
    )
    expect(keys.has(EXPORT_BUSY_TITLE)).toBe(true)
  })

  it('the two export cards use those titles and agree on the busy state', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    const batch = app()
    for (const format of ['bib', 'ris', 'endnote']) {
      expect(toolbar).toContain(`title: exportFormatTitle('${format}', p.exportBusy, t)`)
      expect(batch).toContain(`title: exportFormatTitle('${format}', saving, translator)`)
    }
    expect(toolbar).toContain('EXPORT_FORMAT_LABEL, exportFormatTitle')
    expect(batch).toContain('], [saving, translator])')
    expect(batch).toContain('busy={saving}')
    expect(batch).toContain("label={saving ? translator('导出中…') : translator('导出')}")
    expect((batch.match(/disabled: saving,/g) ?? []).length).toBe(3)
    expect(read('tsconfig.node.json')).toContain('"src/lib/exportFormatTitles.ts"')
  })
})

describe('the four interaction gates agree with their siblings', () => {
  it('a modal opened from a menu cannot be closed by the opening gesture', () => {
    const src = read('src/components/BatchEdit.tsx')
    expect(src).toContain("import { useVeilArm } from '../lib/hooks/useVeilArm'")
    expect(src).toContain('const canDismiss = useVeilArm()')
    expect(src).toContain('if (canDismiss() && !busyRef.current && e.target === e.currentTarget) onClose()')
  })

  it('both recovery cards clear the request they own', () => {
    const src = read('src/components/PaneBoundary.tsx')
    expect((src.match(/this\.props\.onRetry\?\.\(\)/g) ?? []).length).toBe(2)
    const fullCard = src.slice(src.indexOf('return (\n      <div className="pane-error"'))
    expect(fullCard).toContain('this.props.onRetry?.()')
  })

  it('the notes list copy shares the pane-wide clipboard gate and ceiling', () => {
    const src = read('src/components/NotesView.tsx')
    const button = src.slice(src.indexOf('title={tr(\'把当前筛选出来的标注文本复制到剪贴板\')}'), src.indexOf('{copied ?? tr(\'复制列表\')}'))
    expect(button).toContain('disabled={copying || !rows.length}')
    expect(button).toContain('aria-busy={copying}')
    expect(button).toContain('raceWithTimeout(')
    expect(button).toContain('IPC_STATUS_TIMEOUT_MS')
    expect(button).toContain('unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
  })
})
