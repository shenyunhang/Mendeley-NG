/**
 * Why one progress rule, and why the duplicate pane can finally bail out.
 *
 * Six batch loops answered "when do I tell the window I moved on?" with their
 * own two lines. The BibTeX import answered with the index of the item that
 * just finished rather than a completion count, so its three-lane pool could
 * paint 「导入中 8/20」, then 「导入中 5/20」, and retire on a number that was
 * not the number of entries written. The duplicate browser was the last pane
 * whose every prop was an inline arrow, so each of those progress ticks also
 * rebuilt forty group rows with their badges, tooltips and buttons.
 */
import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  progressEvery,
  progressEveryCeil,
  shouldPublishIntermediateProgress,
  shouldPublishProgress
} from '../shared/progressSteps'
import {
  RENAME_PROGRESS_STEPS,
  renameProgressEvery,
  shouldReportRenameProgress
} from '../shared/renamePlan'
import { progressEvery as importPdfProgressEvery } from '../src/lib/importPdfBatch'
import { BATCH_PROGRESS_STEPS } from '../src/lib/budgets'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

/** The six hand-written steps, exactly as the call sites had them. */
const floorStep = (total: number, steps: number) => Math.max(1, Math.floor(total / steps))
const ceilStep = (total: number, steps: number) => Math.max(1, Math.ceil(total / steps))
const finalStep = (done: number, total: number, every: number) =>
  done % every === 0 || done === total
const intermediateStep = (done: number, total: number, every: number) =>
  done < total && done % every === 0

const TOTALS = [0, 1, 2, 7, 10, 11, 19, 20, 21, 63, 64, 65, 100, 200, 5700]

describe('one step rule for every bounded batch', () => {
  it('answers exactly as the truncated rule over small and library-sized runs', () => {
    for (const total of TOTALS) {
      for (const steps of [1, 3, 10, 20, 64]) {
        expect(progressEvery(total, steps), `${total}/${steps}`).toBe(floorStep(total, steps))
      }
    }
    expect(importPdfProgressEvery).toBe(progressEvery)
  })

  it('answers exactly as the rounded-up rule when the result line is separate', () => {
    for (const total of TOTALS) {
      expect(progressEveryCeil(total, 10), String(total)).toBe(ceilStep(total, 10))
    }
  })

  it('hardens broken input instead of handing a NaN step to a modulo', () => {
    for (const broken of [Number.NaN, Infinity, -Infinity, -9, 0.4]) {
      expect(progressEvery(broken, 20)).toBe(1)
      expect(progressEveryCeil(broken, 10)).toBe(1)
      expect(progressEvery(100, broken)).toBe(100)
      expect(shouldPublishProgress(1, broken, 20)).toBe(true)
      expect(shouldPublishIntermediateProgress(1, broken, 20)).toBe(false)
      expect(shouldPublishProgress(100, 100, broken)).toBe(true)
    }
  })

  it('the rename budget keeps its own number but shares both answers', () => {
    for (const total of TOTALS) {
      expect(renameProgressEvery(total), String(total))
        .toBe(progressEvery(total, RENAME_PROGRESS_STEPS))
      for (const done of [0, 1, 7, 64, total, total + 1]) {
        expect(shouldReportRenameProgress(done, total, renameProgressEvery(total)))
          .toBe(shouldPublishProgress(done, total, renameProgressEvery(total)))
      }
    }
    expect(RENAME_PROGRESS_STEPS).toBe(64)
  })

  it('publishes the same pings the old conditions did, and always the last one', () => {
    for (const total of TOTALS) {
      const every = progressEvery(total, BATCH_PROGRESS_STEPS)
      const pushes = Array.from({ length: total }, (_, i) => i + 1)
        .filter((done) => shouldPublishProgress(done, total, every))
      for (let done = 1; done <= total; done++) {
        expect(shouldPublishProgress(done, total, every), `${done}/${total}`)
          .toBe(finalStep(done, total, every))
      }
      // The truncated step can put just over `steps` evenly spaced pushes in
      // a run, and an unaligned total adds one final push of its own.
      expect(pushes.length).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 2)
      if (total) {
        expect(pushes.at(-1)).toBe(total)
        expect(shouldPublishProgress(0, total, every)).toBe(false)
      } else {
        // An empty run has nothing to finish, so its bar retires at once.
        expect(shouldPublishProgress(0, total, every)).toBe(true)
      }
    }
  })

  it('intermediate-only pings stay under their own ceiling', () => {
    for (const total of TOTALS) {
      const every = progressEveryCeil(total, 10)
      const pushes = Array.from({ length: total }, (_, i) => i + 1)
        .filter((done) => shouldPublishIntermediateProgress(done, total, every))
      for (let done = 1; done <= total; done++) {
        expect(shouldPublishIntermediateProgress(done, total, every), `${done}/${total}`)
          .toBe(intermediateStep(done, total, every))
      }
      expect(pushes.length).toBeLessThanOrEqual(10)
      expect(pushes.every((done) => done < total)).toBe(true)
    }
  })
})

describe('a completion count cannot walk backwards', () => {
  /** Three lanes answer in a different order than they took their work, and
   *  the first item is a slow one that answers last of all. */
  const completionOrder = (total: number): number[] => {
    const out: number[] = []
    for (let base = 0; base < total; base += 3) {
      for (const offset of [2, 0, 1]) {
        const index = base + offset
        if (index < total && index !== 0) out.push(index)
      }
    }
    out.push(0)
    return out
  }

  it('the old index-based counter decreases and retires on a stale number', () => {
    const total = 200
    const every = floorStep(total, BATCH_PROGRESS_STEPS)
    const shown: number[] = []
    for (const index of completionOrder(total)) {
      if (index % every === 0 || index === total - 1) shown.push(index + 1)
    }
    expect(Math.max(...shown)).toBeGreaterThan(shown.at(-1)!)
    expect(shown.some((n, i) => i > 0 && n < shown[i - 1]!)).toBe(true)
    expect(shown.at(-1)).not.toBe(total)
  })

  it('the completion-driven counter is monotone and ends at the true total', () => {
    const total = 200
    const every = progressEvery(total, BATCH_PROGRESS_STEPS)
    const shown: number[] = []
    let done = 0
    for (const _index of completionOrder(total)) {
      done++
      if (shouldPublishProgress(done, total, every)) shown.push(done)
    }
    expect(shown.every((n, i) => i === 0 || n > shown[i - 1]!)).toBe(true)
    expect(shown.at(-1)).toBe(total)
    expect(shown.length).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 1)
  })
})

describe('the rule and the pane boundary are wired in', () => {
  it('no call site keeps its own step arithmetic or modulo', () => {
    const sites: [string, string][] = [
      ['src/App.tsx', 'src/App.tsx'],
      ['src/lib/batch.ts', 'src/lib/batch.ts'],
      ['src/components/ImportView.tsx', 'src/components/ImportView.tsx'],
      ['src/lib/hooks/usePdfAnnotations.ts', 'src/lib/hooks/usePdfAnnotations.ts']
    ]
    for (const [label, file] of sites) {
      const src = file === 'src/App.tsx' ? readAppSource(read) : read(file)
      expect(src, label).not.toContain('Math.floor(picked.length / 20)')
      expect(src, label).not.toContain('Math.floor(need.length / BATCH_PROGRESS_STEPS)')
      expect(src, label).not.toContain('Math.floor(items.length / BATCH_PROGRESS_STEPS)')
      expect(src, label).not.toContain('Math.ceil(total / SYNC_PROGRESS_STEPS)')
    }
    const app = readAppSource(read)
    expect(app).toContain("import { shouldPublishProgress } from '../../../shared/progressSteps'")
    expect(app).toContain('const every = progressEvery(need.length, BATCH_PROGRESS_STEPS)')
    expect(app).toContain('shouldPublishProgress(done, need.length, every)')
    expect(app).toContain('shouldPublishProgress(done, accepted.length, every)')
    expect(read('src/lib/batch.ts')).toContain('shouldPublishProgress(done, items.length, every)')
    const imp = read('src/components/ImportView.tsx')
    expect(imp).toContain('progressEvery(picked.length, BATCH_PROGRESS_STEPS)')
    expect(imp).toContain('shouldPublishProgress(done, picked.length, every)')
    expect(imp).toContain('setProgress(done)')
    expect(imp).not.toContain('setProgress(index + 1)')
    expect(imp).not.toContain('index % every')
    expect(imp).toContain('<span className="sr-only" role="status" aria-live="polite">')
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('progressEveryCeil(total, SYNC_PROGRESS_STEPS)')
    expect(hook).toContain('shouldPublishIntermediateProgress(attempted, total, every)')
    expect(read('shared/renamePlan.ts')).toContain("from './progressSteps'")
  })

  it('the duplicate pane is memoised and receives fixed delegates', () => {
    const pane = read('src/components/DupesView.tsx')
    expect(pane).toContain('memo(function DupesView(')
    const app = readAppSource(read)
    for (const name of [
      'onDupesIgnore', 'onDupesRestore', 'onDupesClose', 'onDupesOpen', 'onDupesMerge'
    ]) {
      expect(app, name).toContain(`${name}:`)
      expect(app, name).toContain(`panes.${name}`)
    }
    expect(app).toContain('mergeDupesLive.current = async (g, keeper) => {')
    expect(app).toContain('mergeDupesLive.current(g, keeper)')
    expect(app).not.toContain('onMerge={async (g, keeper) => {')
    expect(app).toContain('dupeIgnores, setDupeIgnores, writeConfig')
  })
})
