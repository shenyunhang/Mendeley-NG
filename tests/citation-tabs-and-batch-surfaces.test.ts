import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

/**
 * A polish pass over four surfaces that share one rule: one key press closes
 * one layer, a control the pointer can reach must also answer to a button,
 * reader data is clipped with a way to read it back, and a partially applied
 * batch keeps its own retry instead of handing the reader a generic banner.
 * The UI driving lives in the smoke run; these are the source-level guards
 * around the wiring and the shared spacing tokens.
 */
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
const codeOnly = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('one Escape closes the citation card, not the reading view too', () => {
  it('both Escape branches stop the native event before the window sees it', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const stops = viewer.match(/e\.stopPropagation\(\)/g) ?? []
    expect(stops.length).toBeGreaterThanOrEqual(4)
    const citeBranches = viewer
      .split("if (e.key === 'Escape') {")
      .slice(1)
      .filter((branch) => branch.slice(0, 400).includes('closeCite()'))
    expect(citeBranches).toHaveLength(2)
    for (const branch of citeBranches) {
      expect(branch.slice(0, 400)).toContain('e.stopPropagation()')
      expect(branch.slice(0, 400)).toContain('e.preventDefault()')
    }
  })

  it('dismissing the status line with Escape also stops at that layer', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const start = viewer.indexOf('const activation = isActivationKey(e)')
    const branch = viewer.slice(start)
    expect(start).toBeGreaterThan(viewer.indexOf('if (isComposingKey(e)) return'))
    expect(branch.slice(0, 900)).toContain("e.key === 'Escape' && !e.repeat")
    expect(branch.slice(0, 900)).toContain('e.stopPropagation()')
    expect(branch.slice(0, 900)).toContain('setMsg(null)')
    // Taking the line away must hand the caret back to the pane, or the
    // paging keys stop answering after a keyboard dismissal.
    expect(branch.slice(0, 900)).toContain('document.activeElement === box')
    expect(branch.slice(0, 900)).toContain('paneRef.current?.focus()')
  })

  it('the hot-spot activation key does not fall through to the global Enter handler', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const enter = viewer.slice(viewer.indexOf('} else if (isActivationKey(e)) {'))
    expect(enter.slice(0, 260)).toContain('e.stopPropagation()')
    expect(enter.slice(0, 260)).toContain('e.preventDefault()')
    expect(read('src/lib/keyboardScope.ts')).toContain('!e.repeat')
  })
})

describe('a preview tab can be kept without a mouse', () => {
  it('the pin control is a real button shown only on preview tabs', () => {
    const app = readAppSource(read)
    expect(app).toContain('{p.preview && (')
    expect(app).toContain('className="paper-tab-pin"')
    expect(app).toContain("title={translator('固定这个标签')}")
    expect(app).toContain("aria-label={translator('固定这个标签')}")
    expect(app).toContain('onClick={() => pinOpenPaper(p.id)}')
    expect((app.match(/pinOpenPaper\(/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })

  it('the pin button carries the 26px hit target and a named focus state', () => {
    const css = codeOnly(read('src/styles/panes.css'))
    const rule = css.slice(css.indexOf('.paper-tab-pin {')).split('}')[0]!
    expect(rule).toContain('min-height: 26px')
    expect(rule).toContain('min-width: 26px')
    expect(css).toContain('.paper-tab-pin:focus-visible')
  })

  it('the shortcut and interface keys behind the new labels are translated', () => {
    const keys = new Set(translatedKeys())
    for (const key of ['固定这个标签', '批量修改失败', '已经改动的部分可以撤销。', '重试']) {
      expect(keys.has(key), key).toBe(true)
    }
    const en = makeTranslator('en')
    expect(en('固定这个标签')).toBe('Keep this tab')
    expect(en('已经改动的部分可以撤销。')).toBe('Changes already made can be undone.')
  })
})

describe('reader data cannot push the pane chrome out of the row', () => {
  it('the citation-key badge clips with a full-value title', () => {
    expect(read('src/components/ReadingPane.tsx')).toContain('className="badge" title={boundedSkipSampleName(selected.citation_key)}')
    expect(read('src/components/ReadingPane.tsx')).toContain('{clampText(selected.citation_key, 60)}')
    const css = codeOnly(read('src/styles/results.css'))
    const rule = css.slice(css.indexOf('.badge {')).split('}')[0]!
    expect(rule).toContain('max-width')
    expect(rule).toContain('text-overflow: ellipsis')
    expect(rule).toContain('white-space: nowrap')
  })

  it('the largest text in the trash panel wraps unbreakable titles', () => {
    const css = codeOnly(read('src/styles/tree-actions.css'))
    const rule = css.slice(css.indexOf('.trash-doc-title {')).split('}')[0]!
    expect(rule).toContain('overflow-wrap: anywhere')
  })

  it('the two compact empty hints share one padding', () => {
    const a = read('src/components/AddByIdView.tsx')
    const p = read('src/components/PdfViewer.tsx')
    expect(a).toContain("className=\"empty\" style={{ padding: '0.4rem 0.6rem' }}")
    expect(p).toContain("className=\"empty\" style={{ padding: '0.4rem 0.6rem' }}")
    expect(read('src/styles/results.css')).toContain('.empty:not([style])')
  })

  it('the menu note sits on the same baseline as its neighbouring items', () => {
    const css = codeOnly(read('src/styles/layout.css'))
    const note = css.slice(css.indexOf('.menu-note {')).split('}')[0]!
    const item = css.slice(css.indexOf('.menu-item {')).split('}')[0]!
    const padding = (block: string) => block.match(/padding:\s*([^;]+);/)![1]
    expect(padding(note)).toBe(padding(item))
  })
})

describe('the header and the folder choices do not recompute on every keystroke', () => {
  it('App sorts folders once per folders change', () => {
    const app = readAppSource(read)
    expect(app).toContain('const sortedFolders = useMemo(() => [...folders].sort(byName), [folders])')
    expect(app).toContain('const folderOptions = useMemo(')
    expect(app).toContain('{folderOptions}')
    expect(app).not.toContain('{[...folders].sort(byName)')
  })

  it('DetailsPanel splits owned and other folders in one memo', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const folderChoices = useMemo(')
    expect(panel).toContain('const folderChipNodes = useMemo(')
    expect(panel).toContain('folderChoices.owned.map((f) => (')
    expect(panel).toContain('const folderOptionNodes = useMemo(')
    expect(panel).toContain('folderChoices.other.map((f) => (')
    expect(panel).toContain('{folderOptionNodes}')
    expect(panel).not.toMatch(/\.sort\(byName\)\s*\.map\(/)
  })

  it('the column header chrome lives in CSS, with only three dynamic values left', () => {
    const table = read('src/components/DocTable.tsx')
    const css = codeOnly(read('src/styles/table.css'))
    expect(table).toContain('style={{ gridTemplateColumns: COLS }}')
    expect(table).toContain('<span className="col-head-label">')
    expect(table).not.toContain("padding: '6px 8px'")
    expect(table).not.toContain("fontSize: '0.8rem'")
    const cell = css.slice(css.indexOf('.col-head > div {')).split('}')[0]!
    expect(cell).toContain('font-size: var(--fs-md)')
    expect(cell).toContain('padding: 6px 8px')
    expect(css).toContain('.col-head-label {')
  })
})

describe('a partially applied batch keeps its own retry', () => {
  it('run only closes on success and names the reason on failure', () => {
    const edit = read('src/components/BatchEdit.tsx')
    const run = edit.slice(edit.indexOf('const run = async () => {')).split('  return (')[0]!
    expect(run).toContain('createActionDeadline(BATCH_APPLY_TIMEOUT_MS).race(onApply(op, val.trim()))')
    expect(run).toContain('onClose()')
    expect(run).toContain('} catch (e) {')
    expect(run).toContain("console.warn('[mendeley-ng] batch edit:'")
    expect(run).toContain("setError(friendlyError(e, t('批量修改失败'), t))")
    expect(run).toContain('} finally {')
    // The old shape closed the dialog on the way out of `finally`.
    expect(run.slice(run.indexOf('} finally {'))).not.toContain('onClose()')
  })

  it('the failure line is a live alert with an in-place retry', () => {
    const edit = read('src/components/BatchEdit.tsx')
    expect(edit).toContain('className="be-error" role="alert"')
    expect(edit).toContain("t('已经改动的部分可以撤销。')")
    expect(edit).toContain("onClick={() => void run()}")
    const css = codeOnly(read('src/styles/settings.css'))
    const rule = css.slice(css.indexOf('.be-error {')).split('}')[0]!
    expect(rule).toContain('border: 1px solid var(--err)')
    expect(rule).toContain('gap: 8px')
    expect(rule).toContain('overflow-wrap: anywhere')
  })
})
