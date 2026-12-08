import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { pageTextFromRuns } from '../src/lib/pdfTextRuns'

const runs = (...parts: (string | undefined)[]) => parts.map((str) => ({ str }))

describe('joining pdf.js text runs', () => {
  it('joins a word broken across two lines', () => {
    expect(pageTextFromRuns(runs('genera-', 'tive', 'models'))).toBe('generative models ')
  })

  it('keeps the hyphen of a real compound and of a capitalised continuation', () => {
    expect(pageTextFromRuns(runs('state-of-the-art', 'Smith-', 'Jones'))).toBe(
      'state-of-the-art Smith- Jones '
    )
  })

  it('skips empty runs without dropping the following word', () => {
    expect(pageTextFromRuns(runs('', undefined, 'first', '', 'second'))).toBe('first second ')
  })

  it('is pure, so pages can be asked for in parallel and joined later', () => {
    const first = runs('a-', 'b')
    const second = runs('c')
    const snapshot = JSON.stringify({ first, second })
    const one = pageTextFromRuns(first) + pageTextFromRuns(second)
    const two = pageTextFromRuns(second) + pageTextFromRuns(first)
    expect(JSON.stringify({ first, second })).toBe(snapshot)
    expect(one).toBe('ab c ')
    expect(two).toBe('c ab ')
  })
})

describe('the indexer asks for pages through a bounded ordered pool', () => {
  it('uses pageTextFromRuns and parallelInOrder instead of one serial loop', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'electron/main/fulltext.ts'),
      'utf8'
    )
    expect(src).toContain('const EXTRACT_PAGE_LANES = 4')
    expect(src).toContain('parallelInOrder(')
    expect(src).toContain('pageTextFromRuns(tc.items')
    expect(src).toContain('for (const page of pages)')
    expect(src).toContain('bounds.push(out.length)')
    expect(src).not.toContain('const p = await d.getPage(i)')
  })
})
