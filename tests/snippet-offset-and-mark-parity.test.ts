/**
 * The word that found a snippet has to be the word that gets marked.
 *
 * Two result panes share their CSS on purpose, but one of them never marked an
 * exact hit and the other guessed its position with `indexOf`. The index now
 * carries the offset through whitespace folding; these checks pin the fold,
 * the fallback for older cached hits, and the wiring that keeps both panes on
 * the same rule.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { snippetAround, snippetAroundWithOffset } from '../shared/indexedFileRules'
import { hitSnippetParts, markSnippet } from '../src/lib/snippetMarks'
import { markAllTerms, partsToPlainText, type Part } from '../src/lib/match'

function rootUp(): string {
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
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

/** The implementation both indexes used before the offset was carried. */
function oldSnippetAround(text: string, at: number, len: number, before: number, after: number): string {
  const from = Math.max(0, at - before)
  const to = Math.min(text.length, at + len + after)
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return (from > 0 ? '…' : '') + body + (to < text.length ? '…' : '')
}

const corpus = [
  'Deep Learning',
  '  Deep   Learning\tfor vision  ',
  'Deep Learning is used in Deep Learning papers about Deep Learning',
  'a  b\tc',
  'İstanbul Qwen-CUA: A Framework',
  '作者 张三, 李四; 深度学习 2024 深度学习',
  'x'.repeat(300) + 'needle' + 'y'.repeat(300)
]

describe('snippetAroundWithOffset keeps the old string and adds a usable position', () => {
  it('is text-for-text identical to the old fold over every cut', () => {
    for (const text of corpus) {
      for (const [before, after] of [[0, 0], [60, 140], [80, 80], [12, 9]]) {
        for (let at = 0; at < text.length; at++) {
          const len = Math.min(6, text.length - at) || 1
          expect(snippetAround(text, at, len, before, after), `${text.slice(0, 12)}/${at}`)
            .toBe(oldSnippetAround(text, at, len, before, after))
          expect(snippetAroundWithOffset(text, at, len, before, after).text, `${text.slice(0, 12)}/${at}`)
            .toBe(oldSnippetAround(text, at, len, before, after))
        }
      }
    }
  })

  it('points at the matched word in folded coordinates, ellipses included', () => {
    const text = '  first   Deep Learning  and more Deep Learning here  '
    const needle = 'Deep Learning'
    const at = text.indexOf(needle, 20)
    const cut = snippetAroundWithOffset(text, at, needle.length, 3, 12)
    expect(cut.text.slice(cut.offset, cut.offset + cut.length)).toBe(needle)
    expect(cut.text.startsWith('…')).toBe(true)
    expect(cut.offset).toBeGreaterThan(0)
  })

  it('still finds a match that was folded from several whitespace characters', () => {
    const text = 'aaa  Deep\t\nLearning  bbb'
    const needle = 'Deep\t\nLearning'
    const at = text.indexOf(needle)
    const cut = snippetAroundWithOffset(text, at, needle.length, 5, 5)
    expect(cut.text.slice(cut.offset, cut.offset + cut.length)).toBe('Deep Learning')
  })

  it('says -1 when the match itself was folded away', () => {
    const cut = snippetAroundWithOffset('abc', 0, 0, 2, 2)
    expect(cut.offset).toBe(-1)
    expect(cut.length).toBe(0)
    expect(cut.text).toBe(oldSnippetAround('abc', 0, 0, 2, 2))
  })
})

describe('the renderer marks the word the index found, not the first lookalike', () => {
  it('the old guess marks the wrong occurrence when context repeats the term', () => {
    const text = 'Deep Learning is used in Deep Learning papers'
    const needle = 'Deep Learning'
    const at = text.indexOf(needle, 10)
    const cut = snippetAroundWithOffset(text, at, needle.length, 80, 80)
    const oldIndex = cut.text.toLowerCase().indexOf(needle.toLowerCase())
    expect(oldIndex).toBe(0)
    expect(cut.offset).toBe(at)

    const pieces = markSnippet(cut.text, needle, cut.offset, cut.length)
    expect(pieces.filter((p) => p.hit).map((p) => p.t)).toEqual([needle])
    // Only the position inside the pieces says which occurrence was marked:
    // `indexOf` on the whole string would answer the first one again.
    let cursor = 0
    let markAt = -1
    for (const p of pieces) {
      if (p.hit) markAt = cursor
      cursor += p.t.length
    }
    expect(markAt).toBe(cut.offset)
    expect(partsToPlainText(pieces)).toBe(cut.text)
  })

  it('four windows of one bibliography stay four distinguishable marks', () => {
    const text = 'doi: alpha in alpha, then alpha and alpha'
    const positions: number[] = []
    for (let from = 0; ; ) {
      const at = text.indexOf('alpha', from)
      if (at < 0) break
      positions.push(at)
      from = at + 1
    }
    const offsets = positions.map((at) =>
      snippetAroundWithOffset(text, at, 5, 80, 80).offset
    )
    expect(offsets).toHaveLength(4)
    expect(new Set(offsets).size).toBe(4)
  })

  it('falls back to the old guess for a hit cached before offsets existed', () => {
    const text = 'the Qwen-CUA framework'
    expect(markSnippet(text, '  qwen-cua  ')).toEqual(markSnippet(text, 'qwen-cua', undefined, undefined))
    expect(markSnippet(text, '  qwen-cua  ').find((p) => p.hit)?.t).toBe('Qwen-CUA')
    expect(markSnippet('no match here', 'qwen')).toEqual([{ t: 'no match here', hit: false }])
  })

  it('ignores an out-of-range offset instead of dropping text', () => {
    const text = 'short'
    expect(partsToPlainText(markSnippet(text, 'short', 99, 3))).toBe(text)
    expect(partsToPlainText(markSnippet(text, 'short', 1, 0))).toBe(text)
    expect(partsToPlainText(markSnippet(text, 'short', 1, 3))).toBe(text)
    expect(markSnippet(text, 'short', 1, 3).find((p) => p.hit)?.t).toBe('hor')
  })

  it('a near hit still marks the words that really occur', () => {
    const text = 'Qwen-CUA: A Framework'
    expect(hitSnippetParts(text, 'qwen cua', true, ['qwen', 'cua']))
      .toEqual(markAllTerms(text, ['qwen', 'cua']))
    expect(hitSnippetParts(text, 'qwen cua', true, ['qwen', 'cua']).filter((p: Part) => p.hit))
      .toHaveLength(2)
  })

  it('exact and near answers share the same piece shape', () => {
    const exact = hitSnippetParts('Deep Learning', 'deep learning')
    expect(exact.every((p) => typeof p.t === 'string' && typeof p.hit === 'boolean')).toBe(true)
    expect(partsToPlainText(exact)).toBe('Deep Learning')
  })
})

describe('both panes and both indexes use the same answer', () => {
  it('the two panes render the shared snippet component', () => {
    for (const p of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(p)
      expect(src).toContain("import HitSnippet from './HitSnippet'")
      expect(src).toContain('<HitSnippet')
      expect(src).toContain('matchOffset={h.matchOffset}')
      expect(src).toContain('matchLength={h.matchLength}')
      expect(src).not.toContain('<Marked ')
      expect(src).not.toContain('<Snippet ')
    }
  })

  it('both indexes build a hit through the offset-carrying rule', () => {
    for (const p of ['electron/main/fulltext.ts', 'electron/main/refsindex.ts']) {
      const src = read(p)
      expect(src).toContain('snippetAroundWithOffset(')
      expect(src).toContain('matchOffset: cut.offset')
      expect(src).toContain('matchLength: cut.length')
      expect(src).toContain('cut.offset >= 0')
    }
    expect(read('src/components/HitSnippet.tsx')).toContain('hitSnippetParts(')
    expect(read('shared/types.ts')).toContain('interface FtHit extends HitMark')
    expect(read('shared/types.ts')).toContain('interface RefHit extends HitMark')
    expect(read('tsconfig.node.json')).toContain('"src/lib/snippetMarks.ts"')
  })
})
