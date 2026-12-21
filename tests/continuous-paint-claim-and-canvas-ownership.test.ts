import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  claimPaintPage,
  releaseClaimedRenderTask,
  releasePaintPage,
  type PaintClaim
} from '../src/lib/continuousPaintClaim'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

describe('one paint owns one page of the continuous column', () => {
  it('takes the page before the first await and refuses a second claim', () => {
    const busy = new Map<number, PaintClaim>()
    const first = claimPaintPage(busy, 4)
    expect(first).not.toBeNull()
    expect(busy.get(4)).toBe(first)
    // repaintVisible has four callers in one commit; only one may reach render
    expect(claimPaintPage(busy, 4)).toBeNull()
    const other = claimPaintPage(busy, 5)
    expect(other).not.toBeNull()
    expect(other).not.toBe(first)
  })

  it('a late answer cannot free the claim of the paint that followed it', () => {
    const busy = new Map<number, PaintClaim>()
    const first = claimPaintPage(busy, 4)!
    // forgetPaints(): cancel, clear the maps, invalidate the generation
    busy.clear()
    const second = claimPaintPage(busy, 4)!
    expect(releasePaintPage(busy, 4, first)).toBe(false)
    expect(busy.get(4)).toBe(second)
    expect(releasePaintPage(busy, 4, second)).toBe(true)
    expect(busy.has(4)).toBe(false)
    // a page that was never claimed is left alone too
    const stray: PaintClaim = {}
    expect(releasePaintPage(busy, 7, stray)).toBe(false)
  })

  it('a finished render only forgets the task that is still recorded', () => {
    const pending = new Map<number, { promise: Promise<void> }>()
    const first = { promise: Promise.resolve() }
    const second = { promise: Promise.resolve() }
    pending.set(4, second)
    expect(releaseClaimedRenderTask(pending, 4, first)).toBe(false)
    expect(pending.get(4)).toBe(second)
    expect(releaseClaimedRenderTask(pending, 4, second)).toBe(true)
    expect(pending.has(4)).toBe(false)
  })

  it('the hook claims before getPage and gives the claim back on every exit', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain("from '../continuousPaintClaim'")
    expect(hook).toContain('new Map<number, PaintClaim>()')
    expect(hook).toContain('contBusy.current.clear()')
    const paint = hook.slice(
      hook.indexOf('async (n: number, s: number, g: number)'),
      hook.indexOf('}, [pdf]')
    )
    expect(paint).toContain('const claim = claimPaintPage(contBusy.current, n)')
    expect(paint.indexOf('claimPaintPage(contBusy.current, n)')).toBeLessThan(
      paint.indexOf('await boundedPdfPageRead')
    )
    expect(paint).not.toContain('contBusy.current.add(n)')
    expect(paint).not.toContain('contBusy.current.delete(n)')
    expect(paint).not.toContain('contPending.current.delete(n)')
    expect(paint).toContain('releaseClaimedRenderTask(contPending.current, n, task)')
    expect(paint).toContain('releasePaintPage(contBusy.current, n, claim)')
    // the whole body, including the first await, is inside the try/finally
    expect(paint.indexOf('try {')).toBeLessThan(paint.indexOf('await boundedPdfPageRead'))
    expect(paint.lastIndexOf('finally {')).toBeLessThan(
      paint.indexOf('releasePaintPage(contBusy.current, n, claim)')
    )
    expect((paint.match(/if \(!current\(\)\) return/g) ?? []).length).toBe(2)
  })
})
