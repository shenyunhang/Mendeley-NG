/**
 * A long import has to be stoppable without losing the shape of its answer.
 * The renderer needs a dense, ordered prefix plus the count it never tried,
 * otherwise "retry exactly what did not land" is a guess over a sparse array.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { runStoppableBatch } from '../src/lib/stoppableBatch'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

describe('runStoppableBatch', () => {
  it('answers in the order it was asked for with a bounded pool', async () => {
    let inFlight = 0
    let peak = 0
    const { answers, attempted, stopped } = await runStoppableBatch(
      [1, 2, 3, 4, 5],
      2,
      async (n) => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((r) => setTimeout(r, (5 - n) * 2))
        inFlight--
        return n * 10
      },
      () => false
    )
    expect(answers).toEqual([10, 20, 30, 40, 50])
    expect(attempted).toBe(5)
    expect(stopped).toBe(false)
    expect(peak).toBe(2)
  })

  it('starts no new work after the stop and reports an exact contiguous prefix', async () => {
    const calls: number[] = []
    let stop = false
    const { answers, attempted, stopped } = await runStoppableBatch(
      [0, 1, 2, 3, 4, 5, 6, 7],
      3,
      async (n) => {
        calls.push(n)
        if (n === 2) stop = true
        await new Promise((r) => setTimeout(r, 1))
        return n
      },
      () => stop
    )
    expect(calls).toEqual([0, 1, 2])
    expect(attempted).toBe(3)
    expect(answers).toEqual([0, 1, 2])
    expect(stopped).toBe(true)
  })

  it('lets the calls already in flight finish before reporting the stop', async () => {
    let stop = false
    let finished = 0
    const batch = runStoppableBatch(
      [0, 1, 2, 3, 4, 5],
      2,
      async (n) => {
        await new Promise((r) => setTimeout(r, 3))
        finished++
        return n
      },
      () => stop
    )
    // The press lands while the first two calls are out; neither is aborted.
    setTimeout(() => { stop = true }, 1)
    const { answers, attempted, stopped } = await batch
    expect(finished).toBe(2)
    expect(answers).toEqual([0, 1])
    expect(attempted).toBe(2)
    expect(stopped).toBe(true)
  })

  it('a stop raised while work is in flight keeps only the pulled prefix', async () => {
    let stop = false
    const { answers, attempted, stopped } = await runStoppableBatch(
      [0, 1, 2, 3, 4, 5],
      2,
      async (n) => {
        if (n === 1) stop = true
        await new Promise((r) => setTimeout(r, 2))
        return n
      },
      () => stop
    )
    expect(answers).toEqual([0, 1])
    expect(attempted).toBe(2)
    expect(stopped).toBe(true)
  })

  it('an empty batch and a rejection behave like the plain bounded pool', async () => {
    expect(await runStoppableBatch([], 3, async (n: number) => n, () => false))
      .toEqual({ answers: [], attempted: 0, stopped: false })
    await expect(runStoppableBatch([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('bad entry')
      return n
    }, () => false)).rejects.toThrow('bad entry')
  })

  it('the import preview owns a stop button and never writes state after unmount', () => {
    const src = read('src/components/ImportView.tsx')
    expect(src).toContain('runStoppableBatch(')
    expect(src).toContain('() => stopRef.current')
    expect(src).toContain("onClick={() => { stopRef.current = true; onClose() }}")
    expect(src).toContain('aliveRef.current = false')
    expect(src).toContain('if (aliveRef.current) setBusy(false)')
    expect(src).toContain('if (created.length) onImported(created)')
    expect(src).toContain('...picked.slice(attempted)')
    expect(src).toContain('describeActionFailure(e, t)')
    expect(src).toContain('role="alert"')
  })
})

describe('dropping a batch of PDFs has the same way out', () => {
  it('checks the stop flag before each file and keeps the papers already imported', () => {
    const src = readAppSource(read)
    const block = src.slice(src.indexOf('const importPdfFiles = async ('))
    const run = block.slice(0, block.indexOf('const onDrop = async'))
    expect(run).toContain('() => importStop.current')
    expect(run).toContain('IMPORT_PDF_LANES')
    expect(run).toContain('setImportRun({ done, total: accepted.length, stopping: importStop.current })')
    expect(run).toContain('progressEvery(accepted.length, BATCH_PROGRESS_STEPS)')
    expect(run).toContain("translator('已停止，导入了 {n} 篇，剩下的可以重新拖入'")
    expect(run).toContain('setImportRun(null)')
    expect(run).toContain('importStop.current = false')
    expect(run).toContain('} finally {')
    expect(src).toContain("title={translator('停下这次导入，已经导入的文献会留着')}")
    expect(src).toContain('disabled={importRun.stopping}')
    expect(src).toContain("translator(importRun.stopping ? '正在停止…' : '停止')")
    expect(src).toContain('setImportRun((r) => (r ? { ...r, stopping: true } : r))')
  })

  it('the progress line and its stop control are whole dictionary keys', () => {
    const keys = new Set(translatedKeys())
    for (const key of [
      '正在导入 PDF {done} / {total}…',
      '停下这次导入，已经导入的文献会留着',
      '已停止，导入了 {n} 篇，剩下的可以重新拖入'
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
    expect(makeTranslator('en')('已停止，导入了 {n} 篇，剩下的可以重新拖入', { n: 0 }))
      .toContain('0 papers imported')
  })
})
