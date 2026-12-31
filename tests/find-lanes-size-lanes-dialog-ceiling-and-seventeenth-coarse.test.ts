/**
 * The four surfaces this pass closed.
 *
 * - "Find in this paper" awaited one `pdf.getPage` / `getTextContent` pair per
 *   page. A hundred-page paper queued a hundred worker round trips end to end
 *   even though the other two page walks in the reader already read a batch on
 *   four lanes. The find walk now uses the publish boundary it already had as
 *   its batch boundary, and folds the answers back in page order.
 * - The two size-measurement callers awaited one sixteen-page batch before
 *   starting the next. Batches do not depend on one another: heights merge
 *   inside a functional updater and the prefix sum only consumes a
 *   consecutive run.
 * - `AskDialog` was the last input with no ceiling and no reason attached to
 *   a disabled primary button. Four callers each had their own empty-name
 *   guard, and their answers go into config.json and into tooltips.
 * - A plain `<span aria-label>` cannot be named, the row menu announced only
 *   "menu", and the dialog action row still asked a fingertip for 26px.
 *
 * The batch plans and the ordered lane reads are pure; the rest are
 * source-level guards for wiring, the dictionary, the whitelist and the
 * handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FIND_LANES,
  findStep,
  findWalkBatches,
  readFindBatch
} from '../src/lib/findLanes'
import {
  SIZE_BATCH_LANES,
  batchStep,
  consecutiveBatches,
  pageGroupBatches,
  runBatchLanes
} from '../src/lib/batchLanes'
import { FIND_PUBLISH_EVERY, shouldPublishFindHits } from '../src/lib/findPublish'
import { PAGE_WALK_LANES } from '../src/lib/pageWalk'
import { workerCount } from '../src/lib/workerCount'
import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import { atInputCap, clipInputText, inputCapMessage } from '../src/lib/inputCeiling'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** A deferred promise so completion order is decided by the test. */
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('one find walk has one batch plan', () => {
  it('the publish step is the batch size, and bad steps fail back to it', () => {
    expect(FIND_LANES).toBe(PAGE_WALK_LANES)
    expect(findStep()).toBe(FIND_PUBLISH_EVERY)
    const cases: [number, number][] = [
      [FIND_PUBLISH_EVERY, FIND_PUBLISH_EVERY],
      [3, 3],
      [1.9, 1],
      [0, FIND_PUBLISH_EVERY],
      [-2, FIND_PUBLISH_EVERY],
      [Number.NaN, FIND_PUBLISH_EVERY],
      [Number.POSITIVE_INFINITY, FIND_PUBLISH_EVERY]
    ]
    for (const [given, wanted] of cases) expect(findStep(given)).toBe(wanted)
  })

  it('unusable paper lengths are an empty plan, not one page of Infinity', () => {
    const cases: [number, number][] = [[0, 0], [-3, 0], [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0]]
    for (const [last, wanted] of cases) {
      expect(findWalkBatches(last)).toHaveLength(wanted)
    }
    expect(findWalkBatches(1)).toEqual([[1]])
    expect(findWalkBatches(8)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]])
    expect(findWalkBatches(9)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9]])
  })

  it('the plan covers every page once, in order, and ends on publish boundaries', () => {
    for (const last of [2, 8, 9, 17, 100, 1000]) {
      const batches = findWalkBatches(last)
      const flat = batches.flat()
      expect(flat).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      expect(new Set(flat).size).toBe(last)
      for (const batch of batches) {
        const end = batch[batch.length - 1]!
        if (end < last) expect(shouldPublishFindHits(end, last)).toBe(true)
        for (const n of batch) {
          if (n < end) expect(shouldPublishFindHits(n, last)).toBe(false)
        }
      }
    }
    expect(findWalkBatches(100, 3)[0]).toEqual([1, 2, 3])
    expect(findWalkBatches(100, 3)).toHaveLength(34)
  })

  it('a hundred-page paper no longer queues a hundred round trips in turn', () => {
    const last = 100
    const batches = findWalkBatches(last)
    // The old walk awaited every page before starting the next.
    const sequentialRounds = last
    const laneRounds = batches.reduce(
      (sum, batch) => sum + Math.ceil(batch.length / workerCount(batch.length, FIND_LANES)),
      0
    )
    expect(sequentialRounds).toBe(100)
    expect(laneRounds).toBeLessThan(sequentialRounds / 3)
    expect(laneRounds).toBeGreaterThan(0)
    // Both models must still answer with the same ordered hits.
    const hits = (n: number) => [n, n * 2]
    const sequential = Array.from({ length: last }, (_, i) => hits(i + 1)).flat()
    const laned = batches.flatMap((b) => b.flatMap(hits))
    expect(laned).toEqual(sequential)
  })
})

describe('the find batch answers in page order', () => {
  it('four lanes are the ceiling and late pages cannot scramble the fold', async () => {
    const pages = [1, 2, 3, 4, 5, 6, 7, 8]
    let inFlight = 0
    let peak = 0
    const gates = pages.map(() => deferred<string[]>())
    const answer = readFindBatch(pages, (n) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      return gates[n - 1]!.promise.finally(() => { inFlight-- })
    }, 4)
    // Only the first lane's worth of reads has started.
    expect(peak).toBe(4)
    // Resolve in reverse: page 8 answers first, page 5 second, and so on.
    for (const n of [8, 7, 6, 5]) gates[n - 1]!.resolve([`p${n}`])
    await Promise.resolve()
    for (const n of [4, 3, 2, 1]) gates[n - 1]!.resolve([`p${n}`])
    expect(await answer).toEqual([
      ['p1'], ['p2'], ['p3'], ['p4'], ['p5'], ['p6'], ['p7'], ['p8']
    ])
    expect(peak).toBeLessThanOrEqual(4)
    expect(gates.every((g) => g.promise)).toBe(true)
  })

  it('a page that rejects costs a hit, not the batch', async () => {
    const boom = new Error('no text layer')
    const rows = await readFindBatch(
      [1, 2, 3, 4],
      (n) => n === 3 ? Promise.reject(boom) : Promise.resolve([{ n }]),
      2
    )
    expect(rows).toEqual([[{ n: 1 }], [{ n: 2 }], [], [{ n: 4 }]])
    expect(await readFindBatch([], async () => [1])).toEqual([])
  })

  it('a lane cap of one still reads the whole batch in order', async () => {
    const seen: number[] = []
    const rows = await readFindBatch([1, 2, 3], async (n) => {
      seen.push(n)
      return [n]
    }, 1)
    expect(seen).toEqual([1, 2, 3])
    expect(rows).toEqual([[1], [2], [3]])
  })
})

describe('size batches start on a few lanes, from the top', () => {
  it('both plans are consecutive, ordered and bounded by their step', () => {
    expect(SIZE_BATCH_LANES).toBe(3)
    expect(batchStep(16)).toBe(16)
    expect(batchStep(0)).toBe(1)
    expect(batchStep(Number.NaN)).toBe(1)
    expect(consecutiveBatches(0, 16)).toEqual([])
    expect(consecutiveBatches(Number.NaN, 16)).toEqual([])
    expect(consecutiveBatches(33, 16)).toEqual([
      Array.from({ length: 16 }, (_, i) => i + 1),
      Array.from({ length: 16 }, (_, i) => i + 17),
      [33]
    ])
    const sparse = [1, 2, 9, 40, 41]
    expect(pageGroupBatches(sparse, 2)).toEqual([[1, 2], [9, 40], [41]])
    expect(pageGroupBatches([], 16)).toEqual([])
  })

  it('the dead flag stops new batches without cancelling one in flight', async () => {
    const batches = consecutiveBatches(80, 16)
    let dead = false
    let inFlight = 0
    let peak = 0
    const started: number[] = []
    const gates = batches.map(() => deferred<void>())
    const answer = runBatchLanes(batches, SIZE_BATCH_LANES, () => dead, (batch) => {
      started.push(batch[0]!)
      inFlight++
      peak = Math.max(peak, inFlight)
      return gates[started.length - 1]!.promise.finally(() => { inFlight-- })
    })
    expect(started).toEqual([1, 17, 33])
    dead = true
    for (const g of gates.slice(0, 3)) g.resolve()
    await answer
    // No batch was started after the flag went up.
    expect(started).toEqual([1, 17, 33])
    expect(peak).toBeLessThanOrEqual(SIZE_BATCH_LANES)
    expect(await runBatchLanes([[1]], 3, () => true, async () => {})).toBeUndefined()
  })

  it('the first rejection settles the pool before it reaches the caller', async () => {
    const boom = new Error('worker gone')
    let finished = 0
    const gate = deferred<void>()
    const answer = runBatchLanes([[1], [2], [3], [4]], 2, () => false, (b) => {
      if (b[0] === 1) {
        return gate.promise.then(() => { finished++; return })
      }
      return Promise.reject(boom)
    })
    gate.resolve()
    await expect(answer).rejects.toBe(boom)
    expect(finished).toBe(1)
  })
})

describe('the dialog ceiling, the accessibility names and the touch row', () => {
  it('the cap is the same shape as a search phrase and clips restored values', () => {
    expect(MAX_DIALOG_TEXT).toBe(500)
    const long = 'x'.repeat(640)
    expect(clipInputText(long, MAX_DIALOG_TEXT)).toEqual({
      text: 'x'.repeat(500),
      clipped: true
    })
    expect(clipInputText('folder', MAX_DIALOG_TEXT)).toEqual({ text: 'folder', clipped: false })
    expect(atInputCap('x'.repeat(500), MAX_DIALOG_TEXT)).toBe(true)
    expect(atInputCap('x'.repeat(499), MAX_DIALOG_TEXT)).toBe(false)
    const en = makeTranslator('en')
    expect(inputCapMessage(en, en('这段内容'), MAX_DIALOG_TEXT))
      .toBe('This text is limited to 500 characters; the rest was left out')
  })

  it('AskDialog clips, disables an empty answer and announces the ceiling', () => {
    const dialog = read('src/components/AskDialog.tsx')
    expect(dialog).toContain("import { MAX_DIALOG_TEXT } from '../../shared/ipcInputCaps'")
    expect(dialog).toContain("import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'")
    expect(dialog).toContain('clipInputText(initial, MAX_DIALOG_TEXT)')
    expect(dialog).toContain('maxLength={MAX_DIALOG_TEXT}')
    expect(dialog).toContain('aria-describedby={atCap || clipped')
    expect(dialog).toContain('const canSubmit = v.trim().length > 0')
    expect(dialog).toContain('disabled={!canSubmit}')
    expect(dialog).toContain("className=\"cap-hint ask-cap-hint\" aria-live=\"off\"")
    expect(dialog).toContain("inputCapMessage(t, t('这段内容'), MAX_DIALOG_TEXT)")
    expect(dialog).toContain('const ok = () => {')
    expect(dialog).not.toContain('onClick={() => onOk(v.trim())}')
    expect(read('src/styles/layout.css')).toContain('.ask-cap-hint {')
    expect(read('shared/ipcInputCaps.ts')).toContain('export const MAX_DIALOG_TEXT = 500')
  })

  it('the filter count is real described-by text and the menu has a name', () => {
    const filter = read('src/components/FilterMenu.tsx')
    expect(filter).toContain('aria-describedby={countId}')
    expect(filter).toContain('<span className="sr-only" id={countId}>{row.count}</span>')
    expect(filter).toContain('<span className="dim-text" aria-hidden="true">')
    expect(filter).not.toContain('aria-label={row.count}')
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('role="menu"')
    expect(menu).toContain("aria-label={t('行操作菜单')}")
    expect(menu).toContain("import { useI18n } from '../lib/i18nContext'")
    expect(read('src/lib/i18n.ts')).toContain("'行操作菜单': 'Row actions'")
    expect(makeTranslator('en')('行操作菜单')).toBe('Row actions')
  })

  it('the seventeenth coarse pass grows only the dialog action row', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const start = coarse.indexOf('/* Seventeenth pass')
    const end = coarse.indexOf('/* Eighteenth pass')
    const added = coarse.slice(start, end)
    expect(end).toBeGreaterThan(start)
    expect(added).toContain('.modal-acts button {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('min-width: 44px;')
    expect(added).not.toContain('.cand-actions button')
    expect(css).toContain('.cite-hot::after {')
  })
})

describe('the wiring, the whitelist and the handoff', () => {
  it('the find walk keeps its publish rule and gains lanes', () => {
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain("import { shouldPublishFindHits } from '../findPublish'")
    expect(find).toContain("import { FIND_LANES, findWalkBatches, readFindBatch } from '../findLanes'")
    expect(find).toContain('await consumeOrderedBatches(')
    expect(find).toContain('findWalkBatches(numPages),')
    expect(find).toContain('() => s.alive(),')
    expect(find).toContain('if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])')
    expect(find).toContain('if (queryDriven.current && !openedBar) {')
    expect(find).not.toContain('for (let n = 1; n <= numPages; n++)')
    const block = find.slice(find.indexOf('const runFind ='), find.indexOf('// a query is worth a scan'))
    expect(block).toContain('const cache = textCache.current')
    expect(block.indexOf('const cache = textCache.current')).toBeLessThan(block.indexOf('await consumeOrderedBatches('))
    expect(block).toContain('(n) => findInPage(pdf, cache, n, needle)')
    expect(block.slice(block.indexOf('await consumeOrderedBatches('))).not.toContain('textCache.current')
    expect(block).toContain('if (!s.alive()) return')
    expect(block).toContain('s.finish(all)')
  })

  it('both measurement loops share the lane pool and keep their dead gates', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain("} from '../batchLanes'")
    expect(hook).toContain('SIZE_BATCH_LANES')
    expect(hook).toContain('pageGroupBatches')
    expect(hook).toContain('SIZE_MEASURE_BATCH')
    expect(hook).toContain('consecutiveBatches(numPages, SIZE_MEASURE_BATCH)')
    expect(hook).toContain('pageGroupBatches(missing, SIZE_MEASURE_BATCH)')
    expect(hook).toContain('(batch) => o.sizeOfBatch(batch)')
    expect(hook).toContain('}, [pdf, continuous, numPages, o.sizeOfBatch])')
    expect(hook).toContain('}, [pdf, continuous, numPages, sizes, o.sizeOfBatch])')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { SIZE_BATCH_LANES, pageGroupBatches, runBatchLanes } from '../lib/batchLanes'")
    expect(viewer).toContain('pageGroupBatches(pages, SIZE_MEASURE_BATCH)')
    expect(viewer).toContain('if (dead) return')
    expect(viewer).toContain('}, [pdf, annotationPageNumbers, page, sizeOfBatch])')
  })

  it('the whitelist and the handoff name the new rules', () => {
    const config = JSON.parse(read('tsconfig.node.json')) as { include: string[] }
    expect(config.include).toContain('src/lib/findLanes.ts')
    expect(config.include).toContain('src/lib/batchLanes.ts')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('查找也按发布边界分批走泳道')
    expect(handoff).toContain('尺寸测量的批间等待不是依赖')
    expect(handoff).toContain('单行对话框的输入也有上限')
    expect(handoff).toContain('第十七批 coarse 触控')
  })
})
