import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  BATCH_PROGRESS_STEPS,
  DOWNLOAD_FLUSH_EVERY,
  DOWNLOAD_LANES
} from '../src/lib/budgets'

/**
 * Three bulk-work budgets used to be literals inside the loops they bounded.
 * Naming them is only safe if no number moved: every old expression is kept
 * here as a control and compared over a large batch of sizes.
 */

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

describe('the named budgets are the old literals', () => {
  it('the values did not change', () => {
    expect(DOWNLOAD_LANES).toBe(3)
    expect(DOWNLOAD_FLUSH_EVERY).toBe(10)
    expect(BATCH_PROGRESS_STEPS).toBe(20)
  })

  it('lane count, flush points and progress steps match for every size', () => {
    for (let n = 0; n <= 500; n++) {
      expect(Math.min(DOWNLOAD_LANES, n), `lanes/${n}`).toBe(Math.min(3, n))
      expect(n % DOWNLOAD_FLUSH_EVERY === 0, `flush/${n}`).toBe(n % 10 === 0)
      expect(Math.max(1, Math.floor(n / BATCH_PROGRESS_STEPS)), `steps/${n}`).toBe(
        Math.max(1, Math.floor(n / 20))
      )
    }
  })

  it('a batch still reports progress at least once and at the last item', () => {
    for (const total of [1, 2, 20, 21, 100]) {
      const every = Math.max(1, Math.floor(total / BATCH_PROGRESS_STEPS))
      const points: number[] = []
      for (let i = 0; i < total; i++) {
        if (i % every === 0 || i === total - 1) points.push(i + 1)
      }
      expect(points[0]).toBe(1)
      expect(points[points.length - 1]).toBe(total)
      expect(points.length).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 2)
    }
  })
})

describe('the call sites use the names', () => {
  it('the detector can see the old literals', () => {
    expect('const lanes = Math.min(3, queue.length)').toContain('Math.min(3, queue.length)')
    expect('if (done % 10 === 0) flush()').toContain('done % 10 === 0')
    expect('Math.floor(items.length / 20)').toContain('items.length / 20')
  })

  it('App.tsx and batch.ts no longer carry the bare numbers', () => {
    const app = readAppSource(read)
    const batch = read('src/lib/batch.ts')
    // The quiet launch pull uses one lane, a manual one three; both come
    // from the named budgets rather than literals in the loop.
    expect(app).toContain('Math.min(quiet ? STARTUP_DOWNLOAD_LANES : DOWNLOAD_LANES, queue.length)')
    expect(app).toContain('STARTUP_DOWNLOAD_LANES')
    expect(app).toContain('done % DOWNLOAD_FLUSH_EVERY === 0')
    expect(app).not.toContain('Math.min(3, queue.length)')
    expect(app).not.toContain('done % 10 === 0')
    expect(batch).toContain('const every = progressEvery(items.length, BATCH_PROGRESS_STEPS)')
    expect(batch).not.toContain('items.length / 20)')
    // A hundred-paper batch is three round trips at a time, not a hundred.
    expect(batch).toContain('parallelInOrder<T, { item: T; failed: boolean }>')
    expect(batch).toContain('BATCH_LANES')
  })

  it('a launch download nobody asked for says so and offers the switch', () => {
    const app = readAppSource(read)
    expect(app).toContain('quiet: boolean')
    expect(app).toContain('setDlRun({ done: 0, total: need.length, quiet })')
    expect(app).toContain('setDlRun({ done, total: need.length, quiet })')
    expect(app).toContain("translator('启动时按设置自动补齐')")
    expect(app).toContain("translator(dlStopping ? '正在停止…' : '停止并去设置')")
    expect(app).toContain('disabled={dlStopping}')
    expect(app).toContain("setSetSec('同步')")
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain("'启动时按设置自动补齐':")
    expect(dict).toContain("'停下这次下载，并打开控制它的设置':")
    expect(dict).toContain("'停止并去设置':")
  })
})
