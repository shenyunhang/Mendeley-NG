/**
 * The five surfaces this pass closed.
 *
 * - Values the reader could see but not take: source addresses, BibTeX keys,
 *   the reader's only title, identifiers in the bin, and settings values.
 *   They now share one bounded copy button with a real success receipt.
 * - The tab bar appended forever while config validation refused arrays over
 *   `MAX_OPEN_PAPERS` as one bad key, so the 51st tab erased the whole bar on
 *   restart. Both the drawn list and the written ids now use the same cap.
 * - The PDF find text cache was a bare Map of every page in the book. A
 *   two-budget LRU keeps the recent window without changing any answer.
 * - The whole-window reading toggle stated its mode by colour alone.
 * - The identifier batch's clipped progress line had no way to read the
 *   sentence its ellipsis had cut.
 *
 * The caps and the copy rules are pure; the rest are source-level guards for
 * wiring, the dictionary, the stylesheets and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BoundedPageTextCache,
  FIND_TEXT_CACHE_CHARS,
  FIND_TEXT_CACHE_PAGES,
  textRunChars
} from '../src/lib/pageTextCache'
import {
  openPaperConfigFor,
  paperEntry,
  restoreOpenPapers,
  upsertPaper,
  type OpenPaper
} from '../src/lib/openPapers'
import { MAX_OPEN_PAPERS } from '../shared/pathPolicy'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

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

const doc = (id: string): Doc => ({ id } as Doc)
const tab = (id: string, preview = false): OpenPaper =>
  paperEntry(doc(id), null, preview)

const runs = (...words: string[]) => words.map((str) => ({ str }))
const cache = (maxPages = 3, maxChars = 20) =>
  new BoundedPageTextCache<{ str: string }[]>(textRunChars, maxPages, maxChars)

describe('BoundedPageTextCache: two budgets on one ordered pass', () => {
  it('names both budgets and keeps them well below the corpus size', () => {
    expect(FIND_TEXT_CACHE_PAGES).toBe(64)
    expect(FIND_TEXT_CACHE_CHARS).toBe(2_000_000)
    expect(FIND_TEXT_CACHE_CHARS).toBeLessThan(381_855_168)
    expect(textRunChars(runs('abc', 'de', ''))).toBe(5)
  })

  it('returns the same answer object and refreshes recency on a hit', () => {
    const c = cache()
    const first = runs('a')
    c.set(1, first)
    c.set(2, runs('b'))
    expect(c.get(1)).toBe(first)
    c.set(3, runs('c'))
    expect(c.get(3)).toBeDefined()
    expect(c.size).toBe(3)
    // page 1 was touched last, so the next insert evicts page 2
    c.set(4, runs('d'))
    expect(c.get(1)).toBe(first)
    expect(c.get(2)).toBeUndefined()
    expect(c.size).toBe(3)
  })

  it('evicts oldest pages until the character budget is met too', () => {
    const c = cache(8, 6)
    c.set(1, runs('abcd'))
    c.set(2, runs('efgh'))
    expect(c.charCount).toBe(4)
    expect(c.get(1)).toBeUndefined()
    expect(c.get(2)).toBeDefined()
    c.set(3, runs('ijkl'))
    // page 2 was just touched, but it is also the oldest one left, so the
    // budget still evicts it rather than letting two 4-char pages coexist.
    expect(c.charCount).toBe(4)
    expect(c.size).toBe(1)
    expect(c.get(3)).toEqual(runs('ijkl'))
    expect(c.get(2)).toBeUndefined()
  })

  it('one page larger than the whole budget is re-read, not cached alone', () => {
    const c = cache(8, 6)
    c.set(1, runs('abcd'))
    c.set(2, runs('abcdefghij'))
    expect(c.size).toBe(1)
    expect(c.charCount).toBe(4)
    expect(c.get(1)).toBeDefined()
    expect(c.get(2)).toBeUndefined()
  })

  it('replacing a page does not double its cost, and clear releases both', () => {
    const c = cache(8, 20)
    c.set(1, runs('abcd'))
    c.set(1, runs('xy'))
    expect(c.size).toBe(1)
    expect(c.charCount).toBe(2)
    c.clear()
    expect(c.size).toBe(0)
    expect(c.charCount).toBe(0)
    expect(c.get(1)).toBeUndefined()
  })

  it('is a PageTextStore, so a plain Map still satisfies a page reader', () => {
    const plain = new Map<number, { str: string }[]>()
    plain.set(7, runs('seven'))
    expect(plain.get(7)).toEqual(runs('seven'))
    const c = cache()
    c.set(7, runs('seven'))
    expect(c.get(7)).toEqual(runs('seven'))
  })
})

describe('MAX_OPEN_PAPERS is the cap of the drawn and the written bar', () => {
  it('is one exported number shared by config validation and the renderer', () => {
    expect(MAX_OPEN_PAPERS).toBe(50)
    expect(read('shared/types.ts')).toContain('export const MAX_OPEN_PAPERS = 50')
    expect(read('shared/pathPolicy.ts')).toContain('export { MAX_OPEN_PAPERS }')
    expect(read('shared/pathPolicy.ts')).toContain('v.length <= MAX_OPEN_PAPERS &&')
  })

  it('upsertPaper keeps the most recent cap-sized suffix, in open order', () => {
    let list: OpenPaper[] = []
    for (let i = 0; i < MAX_OPEN_PAPERS + 4; i++) list = upsertPaper(list, tab(`p${i}`))
    expect(list).toHaveLength(MAX_OPEN_PAPERS)
    expect(list[0]!.id).toBe('p4')
    expect(list[MAX_OPEN_PAPERS - 1]!.id).toBe(`p${MAX_OPEN_PAPERS + 3}`)
  })

  it('opening an existing tab refreshes it without moving or dropping a tab', () => {
    let list: OpenPaper[] = []
    for (let i = 0; i < MAX_OPEN_PAPERS; i++) list = upsertPaper(list, tab(`p${i}`))
    const next = upsertPaper(list, paperEntry(doc('p0'), 9, false))
    expect(next).toHaveLength(MAX_OPEN_PAPERS)
    expect(next[0]!.page).toBe(9)
    expect(next.map((p) => p.id)[1]).toBe('p1')
  })

  it('a preview still replaces the preview in place at the cap', () => {
    let list: OpenPaper[] = []
    for (let i = 0; i < MAX_OPEN_PAPERS - 1; i++) list = upsertPaper(list, tab(`p${i}`))
    list = upsertPaper(list, tab('preview', true))
    expect(list).toHaveLength(MAX_OPEN_PAPERS)
    const next = upsertPaper(list, tab('another', true))
    expect(next).toHaveLength(MAX_OPEN_PAPERS)
    expect(next.some((p) => p.id === 'preview')).toBe(false)
    expect(next.some((p) => p.id === 'another')).toBe(true)
  })

  it('config writes only the same suffix and only names an id it wrote', () => {
    const list = Array.from({ length: MAX_OPEN_PAPERS + 3 }, (_, i) => tab(`p${i}`))
    expect(openPaperConfigFor(list, 'p0')).toEqual({
      openPaperIds: list.slice(3).map((p) => p.id),
      activePaperId: ''
    })
    expect(openPaperConfigFor(list, 'p52').activePaperId).toBe('p52')
    expect(openPaperConfigFor([tab('a'), tab('b')], 'b')).toEqual({
      openPaperIds: ['a', 'b'], activePaperId: 'b'
    })
  })

  it('restore takes the first cap-sized prefix from an oversized id list', () => {
    const library = Array.from({ length: MAX_OPEN_PAPERS + 2 }, (_, i) => doc(`p${i}`))
    const ids = library.map((d) => d.id)
    expect(restoreOpenPapers(ids, null, library).list).toHaveLength(MAX_OPEN_PAPERS)
    expect(read('src/lib/openPapers.ts')).toContain('ids.slice(0, MAX_OPEN_PAPERS)')
  })
})

describe('one bounded copy button for every clipped value', () => {
  it('uses the shared ceiling, a receipt, and cleans up its timer', () => {
    const src = read('src/components/CopyValueButton.tsx')
    expect(src).toContain('runBoundAcknowledgedAction(')
    expect(src).toContain('() => window.api.copyText(value)')
    expect(src).toContain('className="mini-btn copy-value"')
    expect(src).toContain('role="status"')
    expect(src).toContain('alive.current = true')
    expect(src).toContain('clearTimeout(receipt.current)')
    expect(src).toContain("copied ? t('已复制') : t(label)")
  })

  it('the five panes hand it whole values, not clipped text', () => {
    const sites: [string, string[]][] = [
      ['src/components/DetailsPanel.tsx', ['value={link.url}', 'className="source-link-row"']],
      ['src/components/ReadingPane.tsx', ['value={selected.citation_key}']],
      ['src/App.tsx', ['value={selected.title}']],
      ['src/components/TrashedDocPanel.tsx', [
        'value={doi}', 'value={arxiv}', 'value={doc.localPdf}', 'value={doc.id}'
      ]],
      ['src/components/Settings.tsx', [
        'value={pdfDir}', 'value={nameTemplate || DEFAULT_PDF_TEMPLATE}', 'value={version}'
      ]]
    ]
    for (const [file, needles] of sites) {
      const src = read(file)
      expect(src, file).toContain('CopyValueButton')
      expect(src, file).toContain('onErr=')
      for (const needle of needles) expect(src, file + ': ' + needle).toContain(needle)
    }
    const app = readAppSource(read)
    expect(app).toContain('onErr={setErr}')
    expect(read('src/components/Settings.tsx')).toContain('onErr: (message: string) => void')
  })

  it('the dictionary names every new label and failure in English', () => {
    const en = makeTranslator('en')
    const keys = new Set(translatedKeys())
    for (const key of [
      '复制来源链接', '把这个来源链接的完整地址复制到剪贴板',
      '复制引用键', '把引用键复制到剪贴板',
      '复制 arXiv 编号', '把这个 arXiv 编号复制到剪贴板',
      '复制 PDF 目录', '把当前 PDF 目录的完整路径复制到剪贴板',
      '复制命名模板', '把当前命名模板复制到剪贴板',
      '复制版本号', '把版本号复制到剪贴板', '复制失败', '已复制', '复制'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key), key).not.toBe(key)
    }
    expect(en('复制引用键')).toBe('Copy the citation key')
    expect(en('复制版本号')).toBe('Copy the version number')
  })

  it('the stylesheets keep the value column honest and the touch area shared', () => {
    expect(read('src/styles/base.css')).toContain('button.copy-value {')
    expect(read('src/styles/details.css')).toContain('.source-link-row {')
    expect(read('src/styles/details.css')).toContain('.source-link-row .copy-value {')
    expect(read('src/styles/tree-actions.css')).toContain('.trash-doc-value,')
    const coarse = read('src/styles/first-run.css').slice(
      read('src/styles/first-run.css').indexOf('@media (pointer: coarse)'),
      read('src/styles/first-run.css').indexOf('@media (max-width: 620px)')
    )
    expect(coarse).toContain('button.mini-btn,')
    expect(coarse).toContain('min-height: 44px;')
  })
})

describe('the find cache and the tab cap are wired at their real callers', () => {
  it('findInPage takes the store interface and the hook builds the bounded one', () => {
    expect(read('src/lib/pdffind.ts')).toContain('cache: PageTextStore<TextRun[]>')
    expect(read('src/lib/pdffind.ts')).toContain("import type { PageTextStore } from './pageTextCache'")
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('new BoundedPageTextCache<TextRun[]>(textRunChars)')
    expect(hook).toContain('textCache.current = cache')
    expect(hook).toContain('cache.retire()')
    expect(read('src/lib/pageTextCache.ts')).toMatch(/this\.retired = true\s+this\.clear\(\)/)
    expect(hook).toContain('const cache = textCache.current')
    expect(hook).toContain('(n) => findInPage(pdf, cache, n, needle)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/pageTextCache.ts"')
  })

  it('the tab cap reaches upsert, restore and config in one module', () => {
    const src = read('src/lib/openPapers.ts')
    expect(src).toContain("import { MAX_OPEN_PAPERS } from '../../shared/types'")
    expect(src).not.toContain('../../shared/pathPolicy')
    expect(src).toContain('list.slice(list.length - MAX_OPEN_PAPERS)')
    expect(src).toContain('list.slice(-MAX_OPEN_PAPERS).map((p) => p.id)')
    expect(src).toContain('openPaperIds.includes(activeId)')
  })
})

describe('states are stated, not inferred from colour or an ellipsis', () => {
  it('the reading toggle names its pressed state without changing its geometry', () => {
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain("className={'reading-button' + (p.view.kind === 'reader' ? ' primary' : '')}")
    expect(bar).toContain("aria-pressed={p.view.kind === 'reader'}")
    expect(bar).toContain("{t('阅读')}")
  })

  it('the identifier progress line keeps the whole sentence in its title', () => {
    const src = read('src/components/AddByIdView.tsx')
    const line = "title={t('{done} / {total}', { done: progress.done, total: progress.total })}"
    expect(src).toContain(line)
    expect(src).toContain('className="pane-head-stat"')
    expect(src).toContain('role="status"')
  })

  it('the handoff names the new rules and updates the memory budget table', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('看得见却拿不到的值统一走一枚有界复制按钮')
    expect(handoff).toContain('标签栏与配置校验收在同一道具名上限下')
    expect(handoff).toContain('PDF 查找的文本缓存有两道具名预算')
    expect(handoff).toContain('阅读模式的状态不靠颜色说')
    expect(handoff).toContain('64 页 / 200 万字符 LRU')
    expect(handoff).toContain('已落地：`pageTextCache.ts`')
  })
})
