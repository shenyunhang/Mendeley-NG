/**
 * A thirty-third pass: the main-process indexers already refused a pdf.js
 * `getTextContent()` answer above MAX_PDF_TEXT_RUNS before their synchronous
 * join loops, but the renderer's own consumers of the very same pdf.js answer
 * only had clocks and lanes. A dense or damaged text layer could therefore
 * build one DOM span per run (and measure all of them), one { run, at } object
 * per character for the find haystack, or one per character for the citation
 * markers, with no scale gate at all. The outline tree and the page's link
 * annotations were the two other unbounded pdf.js answers: one was spread
 * into an argument list through recursion, the other queued one worker round
 * trip per annotation inside a single page-read ceiling.
 *
 * Pure rules, bounded-answer behaviour and source-string wiring guards.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MAX_OUTLINE_DEPTH,
  MAX_OUTLINE_ROWS,
  flattenOutline,
  type OutlineNode
} from '../src/lib/pdfgeom'
import { LINK_DEST_LANES, MAX_LINK_ANNOTATIONS } from '../src/lib/linkDestLanes'
import { PAGE_WALK_LANES } from '../src/lib/pageWalk'
import { FIND_TEXT_CACHE_CHARS, textRunChars } from '../src/lib/pageTextCache'
import { MAX_PDF_TEXT_RUNS, pdfTextRunsAllowed } from '../shared/readBudget'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const node = (title: string, items: OutlineNode[] = []): OutlineNode =>
  ({ title, items, bold: false, italic: false, color: undefined, dest: null, url: null }) as unknown as OutlineNode

/** The window from `from` up to (but not including) `to`. */
const between = (src: string, from: string, to: string): string => {
  const at = src.indexOf(from)
  if (at < 0) return ''
  const end = src.indexOf(to, at + from.length)
  return end < 0 ? src.slice(at) : src.slice(at, end)
}

describe('the same run ceiling reaches the renderer', () => {
  it('is the single shared rule the two indexers already use', () => {
    expect(MAX_PDF_TEXT_RUNS).toBe(100_000)
    expect(pdfTextRunsAllowed(MAX_PDF_TEXT_RUNS)).toBe(true)
    for (const bad of [undefined, NaN, -1, 1.5, MAX_PDF_TEXT_RUNS + 1, '12']) {
      expect(pdfTextRunsAllowed(bad), String(bad)).toBe(false)
    }
  })

  it('the text layer refuses an over-ceiling answer before creating spans', () => {
    const text = read('src/lib/pdftext.ts')
    const gate = 'if (!pdfTextRunsAllowed(tc.items?.length)) return'
    expect(text).toContain(gate)
    expect(text).toContain("import { pdfTextRunsAllowed } from '../../shared/readBudget'")
    expect(text.indexOf(gate)).toBeLessThan(text.indexOf('const spans: HTMLElement[] = []'))
    expect(text.indexOf('const tc = await boundedPdfPageRead(() => pg.getTextContent())'))
      .toBeLessThan(text.indexOf(gate))
  })

  it('the reference list walk refuses before its per-character line map', () => {
    const refs = read('src/lib/pdfrefs.ts')
    const walk = between(refs, 'const tc = await pg.getTextContent()', 'return linesOf(items)')
    expect(walk).toContain('if (!pdfTextRunsAllowed(tc.items?.length)) return []')
    expect(walk).toContain('if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []')
    expect(walk).toContain('const items = pageText(tc.items as unknown[])')
    expect(walk.indexOf('pdfTextRunsAllowed')).toBeLessThan(walk.indexOf('const items ='))
    expect(walk.indexOf('const items =')).toBeLessThan(walk.indexOf('textRunChars(items)'))
  })

  it('the citation markers refuse before their per-character line map', () => {
    const refs = read('src/lib/pdfrefs.ts')
    const marks = between(refs, 'async function readMarksOnPage', 'for (const line of linesOf(items))')
    expect(marks).toContain('if (!pdfTextRunsAllowed(tc.items?.length)) return []')
    expect(marks).toContain('if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []')
    expect(marks.indexOf('textRunChars(items)')).toBeLessThan(marks.indexOf('const out: CiteMark[]'))
  })

  it('the find haystack refuses both on a fresh read and on a cached page', () => {
    const find = read('src/lib/pdffind.ts')
    const body = between(find, 'export async function findInPage', 'const out: FindHit[] = []')
    expect(body).toContain('if (!pdfTextRunsAllowed(tc.items?.length)) return []')
    expect(body).toContain('if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []')
    expect(body.indexOf('if (!pdfTextRunsAllowed')).toBeLessThan(body.indexOf('items = pageText('))
    expect(body.indexOf('if (textRunChars(items)')).toBeLessThan(body.indexOf('pageFindText(items)'))
    expect(find).toContain("import type { PageTextStore } from './pageTextCache'")
  })

  it('the identifier scan refuses a dense text layer but keeps a normal page', () => {
    const meta = read('src/lib/pdfMetaIds.ts')
    expect(meta).toContain('pdfTextRunsAllowed(c.items?.length) ? pdfTextLine(c.items) : ')
    expect(meta.indexOf('pdfTextRunsAllowed(c.items?.length)'))
      .toBeLessThan(meta.indexOf('pdfTextLine(c.items)'))
    expect(meta).toContain("import { pdfTextRunsAllowed } from '../../shared/readBudget'")
  })

  it('the character budget is the same one the find cache refuses to keep', () => {
    expect(FIND_TEXT_CACHE_CHARS).toBe(2_000_000)
    expect(textRunChars([{ str: 'abc' }, { str: 'de' }])).toBe(5)
    for (const src of ['src/lib/pdffind.ts', 'src/lib/pdfrefs.ts']) {
      expect(read(src)).toContain("import { FIND_TEXT_CACHE_CHARS, textRunChars } from './pageTextCache'")
    }
  })
})

describe('the outline tree is bounded without recursion', () => {
  it('keeps the depth-first order and the recorded depth', () => {
    const rows = flattenOutline([
      node('A', [node('A1'), node('A2', [node('A2a')])]),
      node('B')
    ])
    expect(rows.map((r) => (r.node as unknown as { title: string }).title))
      .toEqual(['A', 'A1', 'A2', 'A2a', 'B'])
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 1, 2, 0])
  })

  it('stops at the row ceiling on a wide tree', () => {
    const wide = Array.from({ length: MAX_OUTLINE_ROWS + 50 }, (_, i) => node(`n${i}`))
    expect(flattenOutline(wide)).toHaveLength(MAX_OUTLINE_ROWS)
  })

  it('stops at the depth ceiling on a deep tree without overflowing the stack', () => {
    let chain = node('leaf')
    for (let i = 0; i < 60; i++) chain = node(`d${i}`, [chain])
    const rows = flattenOutline([chain])
    expect(Math.max(...rows.map((r) => r.depth))).toBe(MAX_OUTLINE_DEPTH)
    expect(rows).toHaveLength(MAX_OUTLINE_DEPTH + 1)
  })

  it('clamps junk depths and tolerates a missing item list', () => {
    expect(flattenOutline([])).toEqual([])
    expect(flattenOutline([node('X')])).toHaveLength(1)
    expect(flattenOutline([node('X', [node('Y')])], NaN).map((r) => r.depth)).toEqual([0, 1])
    expect(flattenOutline([node('X', [node('Y')])], -3).map((r) => r.depth)).toEqual([0, 1])
    expect(flattenOutline([node('X', [node('Y')])], MAX_OUTLINE_DEPTH + 8).map((r) => r.depth))
      .toEqual([MAX_OUTLINE_DEPTH])
  })

  it('uses a frame stack instead of recursing or spreading a subtree', () => {
    const src = read('src/lib/pdfgeom.ts')
    expect(MAX_OUTLINE_ROWS).toBe(4000)
    expect(MAX_OUTLINE_DEPTH).toBe(16)
    expect(src).toContain('const stack: { items: OutlineNode[]; at: number; depth: number }[] = [')
    expect(src).not.toContain('out.push(...flattenOutline(')
    expect(between(src, 'export function flattenOutline', '/** Room for the scroll container'))
      .toContain('if (frame.depth < MAX_OUTLINE_DEPTH')
  })
})

describe('one page of link annotations has a total-work ceiling', () => {
  it('shares the lane count but adds a separate annotation cap', () => {
    expect(LINK_DEST_LANES).toBe(PAGE_WALK_LANES)
    expect(MAX_LINK_ANNOTATIONS).toBe(1024)
    expect(read('src/lib/linkDestLanes.ts')).toContain('export const MAX_LINK_ANNOTATIONS = 1024')
  })

  it('refuses a non-array answer and stops the loop at the cap', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('if (!Array.isArray(raw)) return []')
    expect(links).toContain('if (seenLinks >= MAX_LINK_ANNOTATIONS) break')
    expect(links).toContain('seenLinks++')
    expect(links.indexOf('if (seenLinks >= MAX_LINK_ANNOTATIONS) break'))
      .toBeLessThan(links.indexOf('const box = linkBox(a.rect, s)'))
  })

  it('keeps the ordered slots and the bounded destination pool', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('parallelInOrder(dests, LINK_DEST_LANES,')
    expect(links).toContain('for (const pair of foldLinkPages(boxes, pages))')
    expect(links).toContain('boundedPdfPageRead(() => readLinksOf(pdf, n))')
    expect(links.indexOf('slots.push(pending.length)'))
      .toBeGreaterThan(links.indexOf('if (seenLinks >= MAX_LINK_ANNOTATIONS) break'))
  })
})
