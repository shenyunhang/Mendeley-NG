/**
 * This round's surfaces: clipped head labels, two result panes that share one
 * grouping rule, the bounded batch pools' one clamp, and the last 26px touch
 * targets that grew to 44px on coarse pointers.
 *
 * The pure rules are checked against the exact expressions they replaced, so
 * a "refactor" that quietly changes a visible badge, a page count or a worker
 * count fails here rather than in a smoke run hours later. The rest are
 * source-level wiring guards for the CSS/ARIA/i18n half of the same change.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { clampTail, clampText, CLAMP_ELLIPSIS } from '../src/lib/textClamp'
import { groupHitsByDocId } from '../src/lib/hitGroups'
import { pageNumbers } from '../src/lib/pageNumbers'
import { workerCount } from '../src/lib/workerCount'
import { skipNamesTitle } from '../src/lib/skipNames'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc, FtHit, RefHit } from '../shared/types'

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
const codeOnly = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '')

const doc = (id: string, title: string): Doc => ({ id, title } as Doc)
const ftHit = (docId: string, page: number): FtHit => ({ docId, page } as FtHit)
const refHit = (docId: string, page: number): RefHit => ({ docId, page } as RefHit)

describe('clipped labels say that they are clipped', () => {
  it('agrees with the old bare slice while nothing is removed', () => {
    for (const text of ['', 'a', 'Attention Is All You Need', 'x'.repeat(60), '中文标题'.repeat(10)]) {
      expect(clampText(text, 60)).toBe(text.slice(0, 60))
      expect(clampTail(text, 42))
        .toBe(text.length <= 42 ? text : CLAMP_ELLIPSIS + text.slice(-42))
    }
  })

  it('adds exactly one ellipsis when the head is cut', () => {
    const text = 'A'.repeat(59) + 'B' + 'CDE'
    expect(clampText(text, 60)).toBe('A'.repeat(59) + 'B' + CLAMP_ELLIPSIS)
    expect(clampText(text, 60)).not.toContain('C')
    expect(clampText(text, 600)).toBe(text)
    expect(clampText(text, 60).length).toBe(61)
  })

  it('keeps the end of a path and marks the missing beginning', () => {
    const p = 'C:/Users/reader/OneDrive/文献库/PDF/2026 跨模态目标检测论文集'
    expect(clampTail(p, 42)).toBe(CLAMP_ELLIPSIS + p.slice(-42))
    expect(clampTail(p, 42)).toContain('论文集')
    expect(clampTail(p, 42).slice(1)).toBe(p.slice(-42))
    expect(clampTail('short', 42)).toBe('short')
  })

  it('handles zero, negative, fractional and non-finite bounds', () => {
    expect(clampText('abc', 0)).toBe(CLAMP_ELLIPSIS)
    expect(clampTail('abc', 0)).toBe(CLAMP_ELLIPSIS)
    expect(clampText('', 0)).toBe('')
    expect(clampTail('', 0)).toBe('')
    expect(clampText('abcdef', -3)).toBe('abcdef'.slice(0, 0) + CLAMP_ELLIPSIS)
    expect(clampText('abcdef', 2.8)).toBe('ab' + CLAMP_ELLIPSIS)
    expect(clampTail('abcdef', 2.8)).toBe(CLAMP_ELLIPSIS + 'ef')
    expect(clampText('abcdef', NaN)).toBe(CLAMP_ELLIPSIS)
    expect(clampTail('abcdef', Infinity)).toBe('abcdef')
  })

  it('the five call sites use the shared rule and the folder prefix is a key', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { clampTail } from '../lib/textClamp'")
    expect(app).toContain("import { clampText } from '../lib/textClamp'")
    expect(app).toContain("clampText(selected.title ?? translator('无标题'), 60)")
    expect(app).toContain('clampText(selected.citation_key, 60)')
    expect(app).toContain("clampText(docsById.get(menu.docId)?.title ?? '', 40)")
    expect(app).toContain("translator('PDF：{dir}', { dir: clampTail(pdfDir, 42) })")
    expect(app).toContain('clampText(mark.text ?? \'\', 60)')
    expect(app).not.toContain("'PDF: ' + pdfDir.slice(-42)")
    expect(makeTranslator('en')('PDF：{dir}', { dir: '…folder' })).toBe('PDF: …folder')
    expect(makeTranslator('zh')('PDF：{dir}', { dir: '…目录' })).toBe('PDF：…目录')
    expect(new Set(translatedKeys()).has('PDF：{dir}')).toBe(true)
  })
})

describe('one grouping rule answers both result panes', () => {
  /** The old FullTextView memo, kept here only as a value oracle. */
  const oldFullTextGroups = (hits: FtHit[], docById: Map<string, Doc>) => {
    const m = new Map<string, FtHit[]>()
    for (const h of hits) {
      const list = m.get(h.docId)
      if (list) list.push(h)
      else m.set(h.docId, [h])
    }
    return [...m.entries()].map(([id, hs]) => ({ id, hs, d: docById.get(id) }))
  }
  /** The old RefsView memo. */
  const oldRefsGroups = (hits: RefHit[], docById: Map<string, Doc>) => {
    const m = new Map<string, RefHit[]>()
    for (const h of hits) {
      const list = m.get(h.docId)
      if (list) list.push(h)
      else m.set(h.docId, [h])
    }
    return [...m.entries()].map(([id, hs]) => ({ id, hs, d: docById.get(id) }))
  }

  it('matches both old loops on interleaved hits and a missing paper', () => {
    const index = new Map<string, Doc>([['a', doc('a', 'Alpha')], ['b', doc('b', 'Beta')]])
    const ft = [ftHit('b', 3), ftHit('gone', 1), ftHit('a', 2), ftHit('b', 1), ftHit('b', 9)]
    const refs = [refHit('a', 1), refHit('gone', 4), refHit('b', 2), refHit('a', 7)]
    expect(groupHitsByDocId(ft, index)).toEqual(oldFullTextGroups(ft, index))
    expect(groupHitsByDocId(refs, index)).toEqual(oldRefsGroups(refs, index))
    const groups = groupHitsByDocId(ft, index)
    expect(groups.map((g) => g.id)).toEqual(['b', 'gone', 'a'])
    expect(groups[1]!.d).toBeUndefined()
    expect(groups[0]!.hs.map((h) => h.page)).toEqual([3, 1, 9])
  })

  it('answers an empty hit list with an empty catalogue', () => {
    expect(groupHitsByDocId([], new Map())).toEqual([])
  })

  it('the shared rule does not mutate the input array', () => {
    const hits = [refHit('a', 1), refHit('b', 2)]
    groupHitsByDocId(hits, new Map())
    expect(hits.map((h) => h.docId)).toEqual(['a', 'b'])
  })

  it('both panes hand their shared index to it and keep their own sort', () => {
    const full = read('src/components/FullTextView.tsx')
    const refs = read('src/components/RefsView.tsx')
    expect(full).toContain('groupHitsByDocId(hits, docById)')
    expect(refs).toContain('groupHitsByDocId(hits, docById)')
    expect(full).toContain('compareDocs(a.d, b.d, sort.key, sort.dir)')
    expect(refs).toContain('TITLE_ORDER.compare(a.d?.title ?? a.id, b.d?.title ?? b.id)')
    expect(codeOnly(full)).not.toContain('new Map<string, FtHit[]>()')
    expect(codeOnly(refs)).not.toContain('new Map<string, RefHit[]>()')
  })
})

describe('the continuous column and the two pools keep their numbers', () => {
  it('pageNumbers is the Array.from rule it replaced', () => {
    for (const n of [0, 1, 2, 8, 17, 250, 1000]) {
      expect(pageNumbers(n)).toEqual(Array.from({ length: n }, (_, i) => i + 1))
    }
    expect(pageNumbers(-4)).toEqual([])
    expect(pageNumbers(NaN)).toEqual([])
    expect(pageNumbers(Infinity)).toEqual([])
    expect(pageNumbers(3.7)).toEqual([1, 2, 3])
  })

  it('workerCount is the exact old clamp, including bad concurrency', () => {
    const old = (length: number, concurrency: number) =>
      Math.max(1, Math.min(length, Math.floor(concurrency) || 1))
    for (const length of [1, 2, 3, 8, 64]) {
      for (const c of [-5, -1, 0, 0.4, 1, 2.9, 3, 17, NaN, Infinity]) {
        expect(workerCount(length, c), `${length}/${c}`).toBe(old(length, c))
      }
    }
    expect(workerCount(0, 4)).toBe(1)
    expect(workerCount(Number.NaN, 3)).toBe(1)
  })

  it('the two pools call the shared clamp instead of copying it', () => {
    for (const p of ['src/lib/parallelInOrder.ts', 'src/lib/stoppableBatch.ts']) {
      const src = read(p)
      expect(src, p).toContain("import { workerCount } from './workerCount'")
      expect(src, p).toContain('workerCount(items.length, concurrency)')
      expect(src, p).not.toContain('Math.floor(concurrency) || 1')
    }
  })

  it('the viewer memoises the wrapper numbers on the page count alone', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { pageNumbers } from '../lib/pageNumbers'")
    expect(viewer).toContain('useMemo(() => pageNumbers(numPages), [numPages])')
    expect(viewer).toContain('{contPageNumbers.map((n) => {')
    expect(viewer).toContain('className={marking ? \'pg-wrap marking\' : \'pg-wrap\'}')
    expect(viewer).toContain('data-page={n}')
  })

  it('every new pure rule is in the node typecheck whitelist', () => {
    const tsconfig = read('tsconfig.node.json')
    for (const p of ['textClamp', 'hitGroups', 'pageNumbers', 'workerCount', 'skipNames']) {
      expect(tsconfig).toContain(`"src/lib/${p}.ts"`)
    }
  })
})

describe('the index-skip tooltip is bounded, honest and memoised', () => {
  const t = makeTranslator('en')
  const zh = makeTranslator('zh')

  it('lists the sample and says how many papers it left out', () => {
    expect(skipNamesTitle(['a.pdf', 'b.pdf'], 2, t)).toBe('a.pdf、b.pdf')
    expect(skipNamesTitle(['a.pdf', 'b.pdf'], 9, t)).toBe('a.pdf、b.pdf · and 7 more papers')
    expect(skipNamesTitle(['a.pdf'], 9, zh)).toBe('a.pdf · 等 8 篇')
    expect(skipNamesTitle([], 0, t)).toBe('')
  })

  it('does not claim a hidden count for a bad total', () => {
    expect(skipNamesTitle(['a.pdf'], Number.NaN, t)).toBe('a.pdf')
    expect(skipNamesTitle(['a.pdf'], 0, t)).toBe('a.pdf')
    expect(skipNamesTitle(['a.pdf'], 1.7, t)).toBe('a.pdf')
  })

  it('is computed from the sample, the real total and the language', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain("import { skipNamesTitle, skipReasonLine } from '../lib/skipNames'")
    expect(view).toContain('skipNamesTitle(status?.skipped.map((s) => s.name) ?? [], skipTotal, t)')
    expect(view).toContain('[status?.skipped, skipTotal, t]')
    expect(view).toContain('title={skipTitle}')
    expect(view).not.toContain("title={status.skipped.map((s) => s.name).join('、')}")
    expect(new Set(translatedKeys()).has('等 {n} 篇')).toBe(true)
  })
})

describe('coarse pointers and the accessibility tree reach the same actions', () => {
  it('the four remaining 26px controls are in the 44px rule', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    for (const selector of ['.sort-pick', 'button.star', '.notes-act', '.status-restart']) {
      expect(block).toContain(selector)
    }
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('min-width: 44px')
    for (const [p, selector] of [
      ['src/styles/overlays.css', '.sort-pick'],
      ['src/styles/overlays.css', 'button.star'],
      ['src/styles/overlays.css', '.notes-act'],
      ['src/styles/statusbar.css', '.status-restart']
    ] as const) {
      expect(codeOnly(read(p))).toContain(selector)
    }
  })

  it('the native disclosures get the shared focus ring and a press answer', () => {
    expect(codeOnly(read('src/styles/base.css'))).toContain('summary:focus-visible')
    expect(read('src/styles/first-run.css')).toContain('.setup-tech summary:active')
    expect(read('src/components/SetupGuide.tsx')).toContain('<summary>')
    expect(read('src/components/DetailsPanel.tsx')).not.toContain('<details')
  })

  it('the three buttons that hold a door announce that they are busy', () => {
    expect(read('src/components/DetailsPanel.tsx')).toContain('aria-busy={saving || undefined}')
    expect(read('src/components/DetailsPanel.tsx')).toContain('aria-busy={looking || undefined}')
    expect(read('src/components/DupesView.tsx')).toContain('aria-busy={busy === g.key || undefined}')
  })
})
