/**
 * Why the template-name preview has a clock and a bar now.
 *
 * Its stat pass walked every local PDF before a confirmation box could be
 * shown, with no progress, no stop and no ceiling on the invoke. This is the
 * pure rule behind the fix: at most 64 progress pushes for a run of any size,
 * one shared event-loop yield every few attempts, and a ceiling that follows
 * the number of papers instead of a flat guess.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  RENAME_CHECK_LANES,
  RENAME_PROGRESS_STEPS,
  RENAME_YIELD_EVERY,
  renameBudgetMs,
  renameProgressEvery,
  shouldReportRenameProgress
} from '../shared/renamePlan'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

/** The rule as it was written before it became a shared module. */
function referenceEvery(total: number): number {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0
  return Math.max(1, Math.floor(n / 64))
}
function referenceBudget(rows: number, per: number): number {
  const n = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : 0
  const waves = Math.ceil((n * per) / 4)
  return Math.min(180000, Math.max(30000, waves * 8000))
}

describe('rename progress is bounded, not one push per file', () => {
  it('matches the plain rule over small and library-sized runs', () => {
    for (const total of [0, 1, 20, 63, 64, 65, 128, 640, 5700]) {
      expect(renameProgressEvery(total), String(total)).toBe(referenceEvery(total))
    }
    expect(RENAME_PROGRESS_STEPS).toBe(64)
    expect(RENAME_CHECK_LANES).toBe(4)
    expect(RENAME_YIELD_EVERY).toBe(16)
  })

  it('never returns a zero step, even for broken input', () => {
    for (const total of [Number.NaN, Infinity, -9, 0.4]) {
      expect(renameProgressEvery(total)).toBe(1)
      expect(renameBudgetMs(total)).toBe(30000)
    }
  })

  it('publishes the last push and nothing before the first result', () => {
    const total = 200
    const every = renameProgressEvery(total)
    expect(shouldReportRenameProgress(0, total, every)).toBe(false)
    expect(shouldReportRenameProgress(1, total, every)).toBe(false)
    expect(shouldReportRenameProgress(every, total, every)).toBe(true)
    expect(shouldReportRenameProgress(total, total, every)).toBe(true)
    expect(shouldReportRenameProgress(total + 1, total, every)).toBe(true)
    expect(shouldReportRenameProgress(3, 3, 1)).toBe(true)
    expect(shouldReportRenameProgress(0, 0, 1)).toBe(true)
  })

  it('a whole run of 5700 rows pushes at most 65 times', () => {
    const total = 5700
    const every = renameProgressEvery(total)
    const pushes = Array.from({ length: total }, (_, i) => i + 1)
      .filter((done) => shouldReportRenameProgress(done, total, every))
    expect(pushes.length).toBeLessThanOrEqual(RENAME_PROGRESS_STEPS + 1)
    expect(pushes.at(-1)).toBe(total)
  })
})

describe('the invoke ceiling follows the work', () => {
  it('agrees with the reference for one and two IOs per row', () => {
    for (const rows of [0, 1, 4, 20, 100, 5700, 100000]) {
      expect(renameBudgetMs(rows), String(rows)).toBe(referenceBudget(rows, 1))
      expect(renameBudgetMs(rows, 2), String(rows)).toBe(referenceBudget(rows, 2))
    }
  })

  it('has a floor, a cap and a monotonic shape', () => {
    expect(renameBudgetMs(0)).toBe(30000)
    expect(renameBudgetMs(40)).toBe(80000)
    expect(renameBudgetMs(5700)).toBe(180000)
    expect(renameBudgetMs(1e9)).toBe(180000)
    expect(renameBudgetMs(40, 2)).toBeGreaterThan(renameBudgetMs(40, 1))
    expect(renameBudgetMs(40)).toBeGreaterThan(renameBudgetMs(20))
    // A broken multiplier must not turn the ceiling into Infinity.
    expect(renameBudgetMs(20, Number.NaN)).toBe(renameBudgetMs(20, 1))
  })
})

describe('both processes use the same rule', () => {
  it('the main process imports the lane, yield and progress rule', () => {
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain("from '../../../shared/renamePlan'")
    expect(files).toContain('RENAME_CHECK_LANES')
    expect(files).toContain('RENAME_YIELD_EVERY')
    expect(files).toContain("getWin()?.webContents.send('rename:progress', p)")
    expect(files).toContain('reportCheck(checkTotal)')
    expect(files).toContain('reportApply(applyTotal)')
  })

  it('the renderer imports the budget and subscribes with a cleanup', () => {
    const app = read('src/lib/hooks/usePdfRename.ts')
    expect(app).toContain("import { renameBudgetMs, type RenameProgress } from '../../../shared/renamePlan'")
    expect(app).toContain("setRenameRun({ phase, done: 0, total: 0 })")
    expect(app).toContain('renameLife.current.retire(off)')
    expect(app).toContain('renameLife.current.install(off)')
    expect(app).toContain('setRenameRun(null)')
    const progress = read('src/components/OperationProgress.tsx')
    expect(progress).toContain('{renameRun && (')
    expect(progress).toContain('role="status"')
  })

  it('the preload and verifier see the new channel', () => {
    const preload = read('electron/preload/index.ts')
    expect(preload).toContain("ipcRenderer.on('rename:progress', h)")
    expect(preload).toContain("removeListener('rename:progress', h)")
    expect(read('src/global.d.ts')).toContain(
      'onRenameProgress: (cb: (s: RenameProgress) => void) => () => void'
    )
  })

  it('the two new progress sentences are whole dictionary keys', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    for (const key of [
      '正在检查本地 PDF 文件名 {done} / {total}…',
      '正在按新模板改名本地 PDF {done} / {total}…'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key, { done: 3, total: 9 })).toContain('3 / 9')
    }
  })
})
