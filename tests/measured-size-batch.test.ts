import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  SIZE_MEASURE_ATTEMPTS,
  measuredSizeBatch
} from '../src/lib/measuredSizeBatch'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const height = (h: number): { w: number; h: number } => ({ w: 595, h })

describe('a measurement batch retries the pages that did not answer', () => {
  it('keeps one answer per page in the order asked on a clean round', async () => {
    const measure = vi.fn(async (n: number) => height(800 + n))
    const got = await measuredSizeBatch([3, 1, 2], measure)
    expect(got).toEqual([
      [3, height(803)],
      [1, height(801)],
      [2, height(802)]
    ])
    expect(measure).toHaveBeenCalledTimes(3)
  })

  it('asks a null answer again without re-reading the pages that landed', async () => {
    let page2 = 0
    const measure = vi.fn(async (n: number) => {
      if (n === 2 && page2++ === 0) return null
      return height(800)
    })
    const got = await measuredSizeBatch([1, 2, 3], measure)
    expect(got).toEqual([
      [1, height(800)],
      [2, height(800)],
      [3, height(800)]
    ])
    expect(measure).toHaveBeenCalledTimes(4)
    expect(measure.mock.calls.map((c) => c[0])).toEqual([1, 2, 3, 2])
  })

  it('swallows a rejection the same way as a null answer', async () => {
    let page1 = 0
    const got = await measuredSizeBatch([1], async () => {
      if (page1++ === 0) throw new Error('document destroyed')
      return height(792)
    })
    expect(got).toEqual([[1, height(792)]])
  })

  it('stops at the attempt ceiling and says which pages are still missing', async () => {
    const measure = vi.fn(async () => null)
    const got = await measuredSizeBatch([1, 2], measure, () => true, 3)
    expect(got).toEqual([
      [1, null],
      [2, null]
    ])
    expect(measure).toHaveBeenCalledTimes(6)
  })

  it('asks no further rounds when the document has already been left', async () => {
    let current = true
    const measure = vi.fn(async () => {
      current = false
      return null
    })
    const got = await measuredSizeBatch([1, 2], measure, () => current, 5)
    expect(got).toEqual([
      [1, null],
      [2, null]
    ])
    expect(measure).toHaveBeenCalledTimes(2)
  })

  it('never starts a round on a stale epoch and treats a bad ceiling as one', async () => {
    const measure = vi.fn(async () => height(792))
    expect(await measuredSizeBatch([1], measure, () => false)).toEqual([[1, null]])
    expect(measure).toHaveBeenCalledTimes(0)
    expect(await measuredSizeBatch([1], measure, () => true, Number.NaN)).toEqual([
      [1, height(792)]
    ])
    expect(SIZE_MEASURE_ATTEMPTS).toBe(2)
  })
})

describe('the reader uses the rule instead of claiming failed pages forever', () => {
  it('one size writer, one epoch read and one claim release', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { measuredSizeBatch } from '../lib/measuredSizeBatch'")
    expect(viewer).toContain('const got = await measuredSizeBatch(missing, measurePage, current)')
    expect(viewer).toContain('if (s === null) measuredRef.current.delete(n)')
    expect(viewer).toContain("mergeMeasuredSizes(prev, got, sizeScope.current.epoch() === at)")
    expect((viewer.match(/const at = sizeScope\.current\.epoch\(\)/g) ?? []).length).toBe(2)
    expect((viewer.match(/mergeMeasuredSizes\(/g) ?? []).length).toBe(2)
  })

  it('the column asks the holes again once their sizes commit', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain("pageGroupBatches,")
    expect(hook).toContain('if (!sizes[n]) missing.push(n)')
    expect(hook).toContain('pageGroupBatches(missing, SIZE_MEASURE_BATCH)')
    expect(hook).toContain("'[mendeley-ng] continuous size holes:'")
    expect(hook).toContain('}, [pdf, continuous, numPages, sizes, o.sizeOfBatch])')
  })

  it('the handoff names the hole that froze the column', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('尺寸测量的空洞')
    expect(handoff).toContain('measuredSizeBatch')
    expect(handoff).toContain('补洞')
  })
})
