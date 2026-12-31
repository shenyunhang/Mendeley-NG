import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { shouldCommitColumnFit } from '../src/lib/pdfFit'
import { reattachAnswerRows } from '../shared/reattachAnswerPlan'
import { MAX_PDF_LISTING_ENTRIES, MAX_REFS_CACHE_ENTRIES } from '../shared/readBudget'
import { MAX_NOTE_DOC_ID_LENGTH } from '../shared/ipcInputCaps'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const at = css.indexOf(selector)
  expect(at).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at) + 1)
}

describe('one document identity for the four reader hooks', () => {
  const viewer = () => read('src/components/PdfViewer.tsx')

  it('is built during render from the id, the retry and the path', () => {
    const src = viewer()
    expect(src).toContain('const readerIdentity = `${doc.id}:${openRetry}:${doc.localPdf ?? \'\'}`')
    expect(src.indexOf('const [openRetry, setOpenRetry]'))
      .toBeLessThan(src.indexOf('const readerIdentity'))
    expect(src.indexOf('const readerIdentity'))
      .toBeLessThan(src.indexOf('docKey: readerIdentity'))
    expect(src).toContain('sizeScope.current.switchTo(`${doc.id}:${openRetry}`)')
  })

  it('reaches all four hooks and leaves no path-only key', () => {
    const src = viewer()
    expect((src.match(/docKey: readerIdentity/g) ?? [])).toHaveLength(4)
    expect(src).not.toContain('docKey: doc.localPdf')
    for (const hook of ['useContinuousPages', 'usePdfFind', 'usePdfLinks', 'usePdfRefs']) {
      const at = src.indexOf(`${hook}({`)
      expect(at).toBeGreaterThan(-1)
      expect(src.slice(at, at + 400)).toContain('docKey: readerIdentity')
    }
  })

  it('the bitmap cache generation retires on the same three parts', () => {
    const src = viewer()
    expect(src).toContain('}, [doc.localPdf, doc.id, openRetry])')
    expect(src).toContain('prefetch.current.clear()')
    const clear = src.indexOf('// `clear()` is also the cache\'s only generation door')
    expect(clear).toBeGreaterThan(-1)
    expect(src.slice(clear, clear + 700)).toContain('prefetch.current.clear()')
    expect(src.slice(clear, clear + 700)).toContain('}, [doc.localPdf, doc.id, openRetry])')
  })

  it('the find hook still keys its epoch and reset effect off the answer', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('if (docKeySeen.current !== o.docKey) {')
    expect(hook).toContain('}, [o.docKey])')
    expect(hook).toContain('}, [hitQuery, o.docKey, closeFind])')
    expect(hook).toContain('useEffect(() => {\n    const cache = new BoundedPageTextCache<TextRun[]>(textRunChars)\n    textCache.current = cache')
    expect(hook).toContain('cache.retire()\n      textCache.current = null\n    }\n  }, [o.docKey])')
    expect(hook).toContain('if (!cache || epoch !== docEpoch.current) return')
  })
})

describe('a late failure is described in the language on screen', () => {
  it('the translator ref is installed once and refreshed every render', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('const translatorRef = useRef(t)')
    expect(src).toContain('translatorRef.current = t')
    expect(src.indexOf('const t = useI18n()')).toBeLessThan(src.indexOf('const translatorRef'))
  })

  it('both in-flight failure arms read the ref, with their guards intact', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect((src.match(/setErr\(describeActionFailure\(e, translatorRef\.current\)\)/g) ?? []))
      .toHaveLength(2)
    expect(src).not.toContain('setErr(describeActionFailure(e, t))')
    const opening = src.slice(src.indexOf('const task = pdfjs.getDocument('), src.indexOf('// Where the reader left off'))
    expect(opening).toContain('if (dead) return')
    expect(opening).toContain('setErr(describeActionFailure(e, translatorRef.current))')
    const render = src.slice(src.indexOf('const epoch = generation.current.retireEpoch()'))
    expect(render.indexOf('if (generation.current.retireEpoch() !== epoch) return'))
      .toBeLessThan(render.indexOf('setErr(describeActionFailure(e, translatorRef.current))'))
    // Neither effect may re-run just because the dictionary changed.
    expect(src).not.toContain('}, [render, t])')
  })
})

describe('the fit effect declares the page count it decides with', () => {
  it('numPages is listed after the other five inputs', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('}, [zoomMode, page, sizes, tick, continuous, numPages])')
    expect(src).toContain('shouldCommitColumnFit({')
    const effect = src.slice(src.indexOf('const fitted = continuous'), src.indexOf('}, [zoomMode, page, sizes, tick, continuous, numPages])'))
    expect(effect).toContain('numPages,')
    expect(effect).toContain('measured: measuredSizeCount(sizes)')
  })

  it('the decision really uses numPages, so a stale dependency was a real risk', () => {
    const measured = 3
    expect(shouldCommitColumnFit({ current: 2, next: 1, mode: 'fit-page', measured, numPages: 3 })).toBe(true)
    // Same measurement, longer paper: the shrinking answer must wait.
    expect(shouldCommitColumnFit({ current: 2, next: 1, mode: 'fit-page', measured, numPages: 30 })).toBe(false)
    expect(shouldCommitColumnFit({ current: 2, next: 1, mode: 'fit-page', measured, numPages: 30, forced: true })).toBe(true)
  })
})

describe('query-driven empty states do not re-announce on every key', () => {
  it('the building and miss lines are descriptive, not a second live region', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('<div className="empty" role="status" aria-live="off">{t(\'正在建立索引，稍后就能搜「{query}」…\', { query })}</div>')
    expect((refs.match(/<div className="empty" role="status" aria-live="off">/g) ?? [])).toHaveLength(2)
    const miss = refs.slice(refs.indexOf('参考文献里没找到'), refs.indexOf('<RefsRow'))
    expect(miss).toContain("<p className=\"sub\">")
    expect(miss).not.toContain('aria-live="polite"')
  })

  it('the one stage sentence and the searching line still speak', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(refs).toContain('<div className="empty" role="status">{t(\'正在查找…\')}</div>')
    expect(refs.indexOf('<span className="sr-only" role="status" aria-live="polite">'))
      .toBeLessThan(refs.indexOf('正在建立索引，稍后就能搜'))
  })

  it('the full-text pane keeps the same shape for its waiting line', () => {
    expect(read('src/components/FullTextView.tsx')).toContain('aria-live="off"')
  })
})

describe('the toolbar dropdown uses the shell disabled token', () => {
  it('disabled owns the token and danger cannot paint over it', () => {
    const css = read('src/styles/layout.css')
    expect(rule(css, '.menu-item:disabled {')).toContain('var(--fg-disabled)')
    expect(rule(css, '.menu-item:disabled {')).not.toContain('var(--fg-dim)')
    expect(css).toContain('.menu-item.danger:not(:disabled)')
    expect(css.indexOf('.menu-item:disabled {'))
      .toBeLessThan(css.indexOf('.menu-item.danger:not(:disabled) {'))
    expect(rule(css, '.menu-item.danger:not(:disabled) {')).toContain('var(--danger-fg)')
  })

  it('the row menu still declares danger before disabled', () => {
    const css = read('src/styles/settings.css')
    expect(css.indexOf('.row-menu-item.danger {'))
      .toBeLessThan(css.indexOf('.row-menu-item:disabled {'))
  })
})

describe('the local answer walks carry the same read ceiling', () => {
  it('the reattach answer stops before it can clone an unbounded table', () => {
    const changes = new Map<string, string | undefined>()
    for (let i = 0; i < MAX_PDF_LISTING_ENTRIES + 5; i++) changes.set(`id-${i}`, `p-${i}.pdf`)
    const rows = reattachAnswerRows(changes)
    expect(rows).toHaveLength(MAX_PDF_LISTING_ENTRIES)
    expect(rows[0]).toEqual({ id: 'id-0', localPdf: 'p-0.pdf' })
    expect(rows[MAX_PDF_LISTING_ENTRIES - 1]!.id).toBe(`id-${MAX_PDF_LISTING_ENTRIES - 1}`)
  })

  it('the cap does not weaken either field domain', () => {
    const changes = new Map<string, string | undefined>([
      ['__proto__', 'a.pdf'],
      ['ok', 'x'.repeat(MAX_NOTE_DOC_ID_LENGTH + 1)],
      ['good', undefined],
      ['also-good', 'b.pdf']
    ])
    expect(reattachAnswerRows(changes)).toEqual([
      { id: 'good', localPdf: undefined },
      { id: 'also-good', localPdf: 'b.pdf' }
    ])
  })

  it('one expression of the ceiling is shared by the readers', () => {
    expect(MAX_PDF_LISTING_ENTRIES).toBe(MAX_REFS_CACHE_ENTRIES)
    expect(read('shared/reattachAnswerPlan.ts')).toContain('if (rows.length >= MAX_PDF_LISTING_ENTRIES) break')
    expect(read('shared/reattachAnswerPlan.ts')).toContain("import { MAX_PDF_LISTING_ENTRIES } from './readBudget'")
  })

  it('the references stat pool counts its candidates instead of filtering all of them', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('if (docs.length >= MAX_REFS_CACHE_ENTRIES) break')
    expect(src).not.toContain('filter((d) => !!d.localPdf)')
    const at = src.indexOf('const docs: Doc[] = []')
    expect(at).toBeGreaterThan(-1)
    expect(src.slice(at, at + 420)).toContain('if (!d.localPdf) continue')
    expect(src.slice(at, at + 420)).toContain('docs.push(d)')
    expect(src.indexOf('const docs: Doc[] = []')).toBeLessThan(src.indexOf('parallelInOrder(docs, CANDIDATE_LANES'))
  })

  it('the rename plan takes the same prefix before its library-sized arrays', () => {
    const src = read('electron/main/ipc/files.ts')
    expect(src).toContain("import { MAX_PDF_LISTING_ENTRIES } from '../../../shared/readBudget'")
    expect(src).toContain('const rows = ((await loadLibrarySnapshotAsync())?.docs ?? []).slice(0, MAX_PDF_LISTING_ENTRIES)')
    expect(src.indexOf('const rows = ((await loadLibrarySnapshotAsync())'))
      .toBeLessThan(src.indexOf('const candidates = rows.filter((d) => d.localPdf)'))
    expect(src).toContain('rows = reattachAnswerRows(changes)')
  })
})
