/**
 * Two gaps left by the passes that gave every terminal state an exit and
 * every fault line a live region.
 *
 * - A reference miss over a finished index had only an explanation of the
 *   search range. 「继续索引」 is correctly available only while the index is
 *   still short of the library, and that is the common *steady* state after
 *   indexing finishes, so the pane's last answer was a dead end. The button
 *   now clears the word through the same × path as the main box and gives the
 *   library table back.
 * - The PDF-open failure already had a retry button, but its reason was the
 *   one fault line in the viewer that a screen reader never heard.
 *
 * The decision is a source-level guard; the dictionary and the wiring are
 * checked where they live so the next pass cannot quietly drop either.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { translatedKeys, makeTranslator } from '../src/lib/i18n'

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

describe('a reference miss over a finished index has its own exit', () => {
  it('the widen press stays while the index is short, the clear press takes the rest', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('status && status.indexed < status.total ? (')
    expect(refs).toContain("<button className=\"ft-empty-action\" onClick={onBuild}>")
    expect(refs).toContain("{t('继续索引')}")
    expect(refs).toContain('<button className="ft-empty-action" onClick={onClearSearch}>')
    expect(refs).toContain("{t('清空搜索')}")
    // The clear button is the else of the widen button, not a third branch.
    const miss = refs.slice(refs.indexOf('参考文献里没找到'), refs.indexOf('<RefsRow'))
    expect(miss).toContain(') : (')
    expect(miss.indexOf('onClick={onBuild}')).toBeLessThan(miss.indexOf('onClick={onClearSearch}'))
    expect((miss.match(/className="ft-empty-action"/g) ?? [])).toHaveLength(2)
  })

  it('the dictionary already owns the sentence in both languages', () => {
    expect(new Set(translatedKeys()).has('清空搜索')).toBe(true)
    expect(makeTranslator('zh')('清空搜索')).toBe('清空搜索')
    expect(makeTranslator('en')('清空搜索')).toBe('Clear search')
    expect(new Set(translatedKeys()).has('继续索引')).toBe(true)
  })

  it('the prop is declared, destructured and reachable from the pane', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('onClearSearch: () => void')
    expect(refs.slice(refs.indexOf('export default memo(function RefsView({'), refs.indexOf('}: Props)')))
      .toContain('onClearSearch,')
    const app = readAppSource(read)
    expect(app).toContain('onRefsClearSearch: () => void')
    expect(app).toContain('onClearSearch={panes.onRefsClearSearch}')
    const pane = app.slice(app.indexOf('        <RefsView\n'), app.indexOf('        />\n', app.indexOf('        <RefsView\n')))
    expect(pane).toContain('onClearSearch={panes.onRefsClearSearch}')
    expect(pane).not.toContain('={() =>')
    expect(pane).not.toContain('async (')
  })

  it('the delegate takes the × path and then restores the library table', () => {
    const app = readAppSource(read)
    const delegate = app.slice(app.indexOf('onRefsClearSearch: () => {'), app.indexOf('onRefsClose: () => {'))
    expect(delegate).toContain('paneLive.current.clearSearch()')
    expect(delegate).toContain("paneLive.current.onScope('all')")
    expect(delegate.indexOf('clearSearch()')).toBeLessThan(delegate.indexOf('onScope('))
    // The live object is refreshed every render; both copies must carry the
    // callback or a stale one answers a later press.
    const live = app.slice(app.indexOf('const paneLive = useRef({'), app.indexOf('const paneDelegates'))
    expect((live.match(/clearSearch/g) ?? [])).toHaveLength(2)
  })

  it('the older guard for the widen press still holds', () => {
    const guard = read('tests/bounded-local-reads-folder-counts-and-menu-language.test.ts')
    expect(guard).toContain('status && status.indexed < status.total')
    expect(guard).toContain("t('继续索引')")
  })
})

describe('a PDF that will not open announces its reason', () => {
  it('the fault line is a live region while its sentence stays intact', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const fault = viewer.slice(viewer.indexOf('  if (err) {'), viewer.indexOf('  /** One bundle per reader render'))
    expect(fault).toContain('<div className="empty" role="alert">')
    expect(fault).toContain('<p>{t(\'PDF 打开失败。\')}</p>')
    expect(fault).toContain('<p className="sub">{err}</p>')
    expect(fault).toContain("{t('重试打开')}")
    expect(fault.indexOf('role="alert"')).toBeLessThan(fault.indexOf('<p className="sub">'))
    expect(read('tests/interface-language-parity.test.ts'))
      .toContain("<p>{t(\\'PDF 打开失败。\\')}</p>")
  })

  it('the three fault lines already announced are still there', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect((viewer.match(/role="alert"/g) ?? [])).toHaveLength(4)
    expect(viewer).toContain('<span className="sr-only" role="status">{t(\'已高亮\')}</span>')
  })

  it('the handoff names both rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('参考文献搜不到时的最后一条出路')
    expect(handoff).toContain('PDF 打开失败的原因也要被播报')
  })
})
