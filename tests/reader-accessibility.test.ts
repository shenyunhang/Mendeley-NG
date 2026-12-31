/**
 * The fourteenth polish pass: interface words inside table cells, the last
 * pointer-only controls, live status regions, and two paths that could fail
 * without saying so. These are source guards because the DOM they describe
 * is driven by the smoke run; the pure rules involved are tested elsewhere.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('the last interface words in the table are translated', () => {
  it('column text takes a translator and the table passes its own', () => {
    expect(read('src/lib/columns.ts')).toContain(
      'text: (d: Doc, t: Translator, citationCounts?: ReadonlyMap<string, number>) => string'
    )
    expect(read('src/lib/columns.ts')).toContain("d.file_attached ? t('云端有 PDF，本地还没有') : t('无 PDF')")
    expect(read('src/lib/columns.ts')).toContain("t('{name} 等', { name: firstAuthor(d) })")
    expect(read('src/components/DocTable.tsx')).toContain('const text = c.text(d, t, citationCounts)')
    expect(read('src/components/DocTable.tsx')).not.toMatch(/c\.text\(d\)/)
  })

  it('every new key has an English answer with no Chinese left', () => {
    for (const key of [
      '云端有 PDF，本地还没有', '无 PDF', '{name} 等',
      '文件夹「{name}」', '「{query}」', '复制 Redirect URL',
      '引文 [{nums}]', '引文预览', '文件夹栏宽度', '阅读栏宽度',
      '把高亮改成 {color}', '这些组都被标为「不是重复」了。',
      '看看被放下的 {n} 组', '保存高亮失败'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toBe(key)
      expect(en(key)).not.toMatch(/[\u4e00-\u9fff]/)
    }
    expect(en('{name} 等', { name: 'Smith' })).toBe('Smith et al.')
    expect(en('文件夹「{name}」', { name: 'Survey' })).toBe('Folder "Survey"')
  })

  it('empty-state chips and saved-view tooltips are whole phrases or labels', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    // The chips describe the deferred list: the box may be one keystroke
    // ahead, so the quoted word and the folder name come from the same render
    // that produced the rows on screen.
    expect(app).toContain("translator('文件夹「{name}」', { name: emptyFolderName })")
    expect(app).toContain("translator('「{query}」', { query: deferredQuery.trim() })")
    expect(read('src/components/ColumnPicker.tsx')).toContain('savedViewTitles(views, t)')
    expect(read('src/lib/columnPickerFacts.ts'))
      .toContain('columnFallbackName(COL_BY_KEY.get(key as ColKey)?.label, t)')
  })
})

describe('controls that used to need a pointer', () => {
  it('the Redirect URL is a real button with the CSS to match', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toMatch(/<button\s+type="button"\s+className="copyable"/)
    expect(guide).toContain("aria-label={t('复制 Redirect URL')}")
    expect(guide.match(/<code[^>]*copyable/g) ?? []).toHaveLength(0)
    const css = read('src/styles/first-run.css')
    expect(css).toContain('.setup button.copyable {')
    expect(css).toContain('.setup button.copyable:focus-visible {')
  })

  it('citation markers answer focus and keys, and the card keeps focus', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('tabIndex={marking ? -1 : 0}')
    expect(viewer).toContain("aria-label={t('引文 [{nums}]'")
    expect(viewer).toContain('onFocus={(e) => showCite(m, e.currentTarget)}')
    expect(viewer).toContain('onBlur={dropCite}')
    expect(viewer).toContain('aria-label={t(\'引文预览\')}')
    expect(viewer.match(/onFocus=\{keepCite\}/g)).toHaveLength(1)
    expect(viewer).toContain("if (e.key === 'Escape') {")
    expect(viewer).toContain('closeCite()')
    expect(viewer).toContain('e.stopPropagation()')
  })

  it('the splitter announces the width the arrow keys change', () => {
    const splitter = read('src/components/Splitter.tsx')
    for (const needle of ['aria-valuenow={value}', 'aria-valuemin={min}',
      'aria-valuemax={max}', 'aria-label={ariaLabel ??']) {
      expect(splitter).toContain(needle)
    }
    const app = readAppSource(read)
    // A narrow window clamps the visible widths; the slider has to announce
    // the width that is actually on screen, not the remembered wide-window
    // number, or arrow keys would change a value nobody can see.
    expect(app).toContain('value={effective.leftW} min={LEFT_MIN} max={LEFT_MAX}')
    expect(app).toContain('value={effective.rightPct} min={RIGHT_MIN} max={RIGHT_MAX}')
  })

  it('glyph buttons name themselves and the two pane tabs say which is on', () => {
    const app = readAppSource(read)
    expect(app).toContain('aria-label={translator(\'关掉这条提示\')}')
    expect(app).toContain('aria-label={translator(\'关闭这篇文献\')}')
    expect(app).toContain('aria-pressed={rightTab === \'details\'}')
    expect(app).toContain('aria-pressed={rightTab === \'pdf\'}')
  })
})

describe('results and failures are announced', () => {
  it('status regions cover the reader, the details pane and the index progress', () => {
    expect(read('src/components/DetailsPanel.tsx')).toContain('role="status"')
    // The build bar itself is no longer a live region: its counted line and
    // 停止 button changed on every push. One stable sr-only stage sentence
    // announces the build instead.
    expect(read('src/components/RefsView.tsx'))
      .toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(read('src/components/RefsView.tsx')).toContain('<div className="batch-bar" aria-live="off">')
    expect(read('src/components/PdfViewer.tsx')).toContain('<span className="find-count" aria-live="off" title={findCountLine}>')
    expect(read('src/components/AppHeader.tsx')).toContain('<div className="pdf-msg" role="status" title={importMsg}>')
    expect(read('src/styles/first-run.css')).toContain('.pdf-msg[tabindex]:focus-visible')
  })

  it('swatches describe the colour and say which is selected', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("aria-label={t('把高亮改成 {color}', { color: c })}")
    expect(viewer).toContain('aria-pressed={selected.color === c}')
  })

  it('an all-dismissed duplicate list explains where the groups went', () => {
    const dupes = read('src/components/DupesView.tsx')
    expect(dupes).toContain('!listedGroups.length')
    expect(dupes).toContain("t('这些组都被标为「不是重复」了。')")
    expect(dupes).toContain("t('看看被放下的 {n} 组', { n: put.length })")
  })

  it('links have pointer and keyboard feedback, and the notes bar wraps', () => {
    expect(read('src/styles/details.css')).toContain('.source-link:focus-visible {')
    expect(read('src/styles/details.css')).toContain('.source-link:hover {')
    const overlays = read('src/styles/overlays.css')
    expect(overlays.slice(overlays.indexOf('.notes-bar {'), overlays.indexOf('.notes-only {')))
      .toContain('flex-wrap: wrap')
    expect(overlays).toContain('flex: 1 1 140px')
  })
})

describe('the write queue and start-up cannot fail silently', () => {
  it('the annotation queue has a terminal catch that reports the failure', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('writeQueue.current.then(run, run).catch(')
    expect(hook).toContain("o.describeFailure(e, '保存高亮失败')")
    expect(hook).toContain("console.warn('[mendeley-ng] saveAnnotations:'")
    expect(hook).toContain('return false')
    expect(hook).toContain('const run = enqueueWrite(')
    expect(hook).toContain('const saved = await deadline.race(run)')
    expect(hook).toContain('if (!saved) {')
  })

  it('a start-up rejection is logged before the process exits', () => {
    expect(read('electron/main/index.ts')).toContain("console.error('[mendeley-ng] start-up failed:'")
    expect(read('electron/main/index.ts')).toContain('app.exit(1)')
  })

  it('the reader gets a deferred search word and a Set for changed ids', () => {
    const app = readAppSource(read)
    expect(app).toContain('const deferredHitQuery = useDeferredValue(')
    expect(app).toContain('hitQuery={deferredHitQuery}')
    expect(app).toContain('const changedIdsSet = new Set(changedIds)')
    expect(app).toContain('changedIdsSet.has(d.id)')
  })
})
