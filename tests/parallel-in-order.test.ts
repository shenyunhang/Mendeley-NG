/**
 * Pushing one page of highlights is a batch of independent network calls.
 * The pool has to keep their order, cap the in-flight count and still fail
 * the batch when one call fails.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { parallelInOrder } from '../src/lib/parallelInOrder'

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

/** Resolve in an order that has nothing to do with the input order. */
async function reverseOrder(
  values: readonly number[],
  concurrency: number
): Promise<{ out: number[]; peak: number; calls: number[] }> {
  let inFlight = 0
  let peak = 0
  const calls: number[] = []
  const out = await parallelInOrder(values, concurrency, async (value) => {
    calls.push(value)
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, (values.length - value) * 2))
    inFlight--
    return value * 10
  })
  return { out, peak, calls }
}

describe('parallelInOrder', () => {
  it('keeps the answer in the order it was asked for', async () => {
    const { out, calls } = await reverseOrder([1, 2, 3, 4, 5, 6], 3)
    expect(out).toEqual([10, 20, 30, 40, 50, 60])
    expect(calls).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('never puts more than the requested number of calls in flight', async () => {
    const { peak } = await reverseOrder([1, 2, 3, 4, 5, 6, 7, 8], 2)
    expect(peak).toBe(2)
    const wide = await reverseOrder([1, 2, 3], 99)
    expect(wide.peak).toBe(3)
  })

  it('clamps a nonsense concurrency to one worker', async () => {
    const { out, peak } = await reverseOrder([1, 2, 3], 0)
    expect(out).toEqual([10, 20, 30])
    expect(peak).toBe(1)
  })

  it('is a no-op for an empty batch and propagates one rejection', async () => {
    expect(await parallelInOrder([], 3, async (x: number) => x)).toEqual([])
    await expect(parallelInOrder([1, 2, 3], 2, async (x) => {
      if (x === 2) throw new Error('bad highlight')
      return x
    })).rejects.toThrow('bad highlight')
  })

  it('the annotation push channel uses the pool instead of a serial loop', () => {
    const src = read('electron/main/ipc/marks.ts')
    expect(src).toContain("from '../../../src/lib/parallelInOrder'")
    expect(src).toContain('const PUSH_CONCURRENCY = 3')
    const block = src.slice(src.indexOf("ipcMain.handle(\n    'annotations:push'"))
    expect(block).toContain('parallelInOrder<HighlightToPush, CloudAnnotation>')
    expect(block.slice(0, 900)).not.toContain('for (const it of items)')
    expect(block.slice(0, 900)).not.toContain('out.push(created)')
  })
})
