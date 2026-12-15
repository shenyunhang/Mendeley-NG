/**
 * The full-text answer is not virtualised. These cases hold the window rule
 * that keeps a broad query from painting thousands of rows at once, and the
 * wiring that makes the "show more" press real in the panel.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  RESULT_PAGE_SIZE,
  firstPage,
  nextPage,
  remainingCount,
  shownLimit
} from '../src/lib/resultPaging'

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

describe('the result window', () => {
  it('starts on the first page and never draws more than the answer', () => {
    expect(firstPage('a')).toEqual({ key: 'a', limit: RESULT_PAGE_SIZE })
    expect(shownLimit(firstPage('a'), 'a', 3)).toBe(3)
    expect(shownLimit(firstPage('a'), 'a', 0)).toBe(0)
    expect(shownLimit(firstPage('a'), 'a', 1000)).toBe(RESULT_PAGE_SIZE)
  })

  it('resets during render when the query changes, without an effect', () => {
    const wide = { key: 'a', limit: RESULT_PAGE_SIZE * 5 }
    expect(shownLimit(wide, 'a', 1000)).toBe(RESULT_PAGE_SIZE * 5)
    expect(shownLimit(wide, 'b', 1000)).toBe(RESULT_PAGE_SIZE)
    expect(nextPage(wide, 'b', 1000)).toEqual({ key: 'b', limit: RESULT_PAGE_SIZE * 2 })
  })

  it('grows one page at a time and stops at the end', () => {
    let page = firstPage('the')
    const total = RESULT_PAGE_SIZE * 2 + 7
    const seen: number[] = [shownLimit(page, 'the', total)]
    for (let i = 0; i < 10; i++) {
      const next = nextPage(page, 'the', total)
      if (!next) break
      page = next
      seen.push(shownLimit(page, 'the', total))
    }
    expect(seen).toEqual([40, 80, 87])
    expect(nextPage(page, 'the', total)).toBeNull()
    expect(remainingCount(page, 'the', total)).toBe(0)
    expect(remainingCount(firstPage('the'), 'the', total)).toBe(47)
  })

  it('offers no press for an answer that already fits', () => {
    expect(nextPage(firstPage('x'), 'x', RESULT_PAGE_SIZE)).toBeNull()
    expect(nextPage(firstPage('x'), 'x', 0)).toBeNull()
    expect(nextPage(firstPage('x'), 'y', 1000)).toEqual({ key: 'y', limit: 80 })
  })
})

describe('the full-text panel draws only that window', () => {
  it('slices the groups and offers the next page', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('groups.slice(0, limit)')
    expect(view).toContain('nextPage(page, query, groups.length)')
    expect(view).toContain('setPage(more)')
    expect(view).toContain('labels.morePapers(remainingCount(page, query, groups.length))')
    expect(view).toContain('shownLimit(page, query, groups.length)')
  })

  it('replaced the copied inline styles with one rule', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('className="pane-head-btn"')
    expect(view).not.toContain("padding: '2px 6px'")
    expect(view).not.toContain('marginTop: 10')
    expect(read('src/styles/panes.css')).toContain('.pane-head-btn')
    expect(read('src/styles/overlays.css')).toContain('.ft-more-pager')
  })

  it('keeps the tooltip fallbacks on clipped prose', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('className="ft-snip" title={h.snippet}')
    expect(view).toContain('title={status?.current}')
    expect(view).toContain('const line = skipReasonLine(s, t)')
    expect(view).toContain('title={line}')
    expect(read('src/lib/skipNames.ts')).toContain('`${s.name} · ${t(s.why)}`')
    expect(view).toContain('title={skipTitle}')
    expect(view).toContain('skipNamesTitle(status?.skipped.map((s) => s.name) ?? [], skipTotal, t)')
  })

  it('has no developer jargon or untranslated prose left in the panel', () => {
    const view = read('src/components/FullTextView.tsx')
    for (const jargon of ['worker 线程', 'npm start', '字节锚点', '偏移量', 'pdf.js 起不来']) {
      expect(view, jargon).not.toContain(jargon)
    }
    expect(view).toContain("t('不等于')")
    // The no-hit prose names the exact knob, so the smoke run's Chinese
    // assertion still finds it and the reader does not have to hunt for it.
    expect(view).toContain('每篇索引页数')
  })
})
