/**
 * The four surfaces this pass closed.
 *
 * - `auth:authorize` was the last native window without a named ceiling, and
 *   its late success could start a whole-cloud sync behind a view the reader
 *   had already moved to. `authorizeAnswer.ts` names the answer shapes and
 *   pairs them with the token surface's `mayReport(from)`.
 * - The bin's single restore spread a whole-row answer over the current row
 *   in a `some` / `map` pair with no surface door on the success branch,
 *   rebuilding the table even for a no-change answer. `applyRestoreAnswer`
 *   narrows it with the same `patchedRow` rule and `trashAnswerScope`.
 * - The find and reference-list walks read four pages at a time but awaited
 *   one batch before starting the next. `consumeOrderedBatches` reads two
 *   batches ahead and still consumes them in plan order.
 * - The twenty-fifth coarse pass grows the bare buttons in the main library's
 *   empty card and the global error banner.
 *
 * The decision, the row merge and the read-ahead pool are pure and tested
 * with grids and deferred promises. The rest are source-level guards for the
 * wiring, CSS, whitelist, smoke assertions and handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  authorizeDecision,
  authorizeShouldShowLine,
  authorizeShouldSync
} from '../src/lib/authorizeAnswer'
import { applyRestoreAnswer } from '../src/lib/restoreAnswer'
import {
  consumeOrderedBatches,
  ORDERED_BATCH_LANES,
  orderedBatchWorkers
} from '../src/lib/orderedBatchLanes'
import { AUTH_CANCELLED_MESSAGE, AUTH_TIMEOUT_MESSAGE, type Doc } from '../shared/types'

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

const row = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, title: id, ...extra })

/** A promise the test resolves when it wants that batch to answer. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, no) => { resolve = ok; reject = no })
  return { promise, resolve, reject }
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

describe('the last native window has a named answer shape', () => {
  const decide = (r: Parameters<typeof authorizeDecision>[0], ceiling?: unknown) =>
    authorizeDecision(r, ceiling, AUTH_TIMEOUT_MESSAGE, AUTH_CANCELLED_MESSAGE)

  it('names success, the main timeout, the cancelled window and real failures', () => {
    expect(decide({ ok: true })).toEqual({ intent: 'sync', failure: null })
    expect(decide({ ok: false, error: AUTH_TIMEOUT_MESSAGE }))
      .toEqual({ intent: 'timeout', failure: AUTH_TIMEOUT_MESSAGE })
    expect(decide({ ok: false, error: AUTH_CANCELLED_MESSAGE }))
      .toEqual({ intent: 'silent', failure: null })
    expect(decide({ ok: false, error: 'ENOSPC' }))
      .toEqual({ intent: 'report', failure: 'ENOSPC' })
    expect(decide({ ok: false })).toEqual({ intent: 'silent', failure: null })
    expect(decide(null)).toEqual({ intent: 'silent', failure: null })
    expect(decide(undefined)).toEqual({ intent: 'silent', failure: null })
  })

  it('a ceiling failure wins over every answer and stays the technical cause', () => {
    const neutral = new Error('channel did not answer')
    expect(decide({ ok: true }, neutral)).toEqual({ intent: 'report', failure: neutral })
    expect(decide({ ok: false, error: AUTH_TIMEOUT_MESSAGE }, neutral))
      .toEqual({ intent: 'report', failure: neutral })
    expect(decide(undefined, neutral)).toEqual({ intent: 'report', failure: neutral })
  })

  it('the timeout sentinel is a real string, not an empty default', () => {
    expect(authorizeDecision({ ok: false, error: '' }).intent).toBe('silent')
    expect(authorizeDecision({ ok: false, error: AUTH_TIMEOUT_MESSAGE }, undefined, '').intent)
      .toBe('report')
  })

  it('the old model turned a ceiling into a silent disabled button', () => {
    const old = (r: { ok?: boolean; error?: string } | undefined): string => {
      if (r?.ok) return 'sync'
      if (r?.error === AUTH_TIMEOUT_MESSAGE) return 'timeout'
      return r?.error && r.error !== AUTH_CANCELLED_MESSAGE ? 'report' : 'silent'
    }
    expect(old(undefined)).toBe('silent')
    expect(decide(undefined, new Error('stalled')).intent).toBe('report')
    expect(old({ ok: true })).toBe('sync')
    expect(decide({ ok: true }).intent).toBe('sync')
  })

  it('a success only syncs while the surface that opened the window is current', () => {
    expect(authorizeShouldSync(decide({ ok: true }), true)).toBe(true)
    expect(authorizeShouldSync(decide({ ok: true }), false)).toBe(false)
    expect(authorizeShouldSync(decide({ ok: false, error: 'ENOSPC' }), true)).toBe(false)
    expect(authorizeShouldSync(decide(undefined, new Error('stalled')), true)).toBe(false)
    expect(authorizeShouldSync(decide({ ok: false, error: AUTH_TIMEOUT_MESSAGE }), true)).toBe(false)
  })

  it('only the timeout and a real failure can put a line under the fields', () => {
    const line = (r: Parameters<typeof authorizeDecision>[0], ceiling?: unknown) =>
      authorizeShouldShowLine(decide(r, ceiling), true)
    expect(line({ ok: false, error: AUTH_TIMEOUT_MESSAGE })).toBe(true)
    expect(line({ ok: false, error: 'ENOSPC' })).toBe(true)
    expect(line(undefined, new Error('stalled'))).toBe(true)
    expect(line({ ok: true })).toBe(false)
    expect(line({ ok: false, error: AUTH_CANCELLED_MESSAGE })).toBe(false)
    expect(authorizeShouldShowLine(decide({ ok: false, error: 'ENOSPC' }), false)).toBe(false)
  })
})

describe('one restore answer against the row the window holds now', () => {
  it('appends a paper that is genuinely new, at the end', () => {
    const docs = [row('a'), row('b')]
    const back = row('c', { year: 2027 })
    const out = applyRestoreAnswer(docs, back)
    expect(out).toEqual([row('a'), row('b'), back])
    expect(out).not.toBe(docs)
    expect(docs).toEqual([row('a'), row('b')])
  })

  it('only the fields the answer names may speak', () => {
    const docs = [row('a', { starred: true, tags: ['local'], year: 2020 }), row('b')]
    const out = applyRestoreAnswer(docs, row('a', { title: 'from the cloud' }))
    expect(out[0]).toEqual(row('a', { starred: true, tags: ['local'], year: 2020, title: 'from the cloud' }))
    expect(out[1]).toBe(docs[1])
    expect(out).not.toBe(docs)
    expect(docs[0]!.starred).toBe(true)
  })

  it('an unchanged answer hands back the very same array', () => {
    const docs = [row('a', { starred: true, year: 2020 }), row('b')]
    expect(applyRestoreAnswer(docs, row('a', { title: 'a', starred: true, year: 2020 }))).toBe(docs)
  })

  it('a changed answer matches the old model but a no-op answer is no commit', () => {
    const docs = [row('a', { starred: true, tags: ['local'] }), row('b')]
    const back = row('a', { title: 'a', tags: ['cloud'] })
    const old = docs.some((x) => x.id === back.id)
      ? docs.map((x) => (x.id === back.id ? { ...x, ...back } : x))
      : [...docs, back]
    expect(old[0]!.starred).toBe(true)
    expect(old[0]!.tags).toEqual(['cloud'])
    expect(old).not.toBe(docs)
    const out = applyRestoreAnswer(docs, back)
    expect(out[0]!.starred).toBe(true)
    expect(out[0]!.tags).toEqual(['cloud'])
    expect(old[0]).toEqual(out[0])
    // The difference the rule makes: an answer that changes nothing is no
    // commit at all, where the old model still rebuilt the row and the table.
    expect(applyRestoreAnswer(docs, row('a', { title: 'a', starred: true, tags: ['local'] }))).toBe(docs)
    expect(old.length).toBe(2)
  })

  it('an empty table just carries the answered row', () => {
    const back = row('a', { localPdf: 'a.pdf' })
    expect(applyRestoreAnswer([], back)).toEqual([back])
  })
})

describe('read-ahead batches are consumed in the order they were asked for', () => {
  it('the lane count is bounded and never zero', () => {
    expect(ORDERED_BATCH_LANES).toBe(2)
    expect(orderedBatchWorkers(0)).toBe(1)
    expect(orderedBatchWorkers(1)).toBe(1)
    expect(orderedBatchWorkers(9)).toBe(2)
    expect(orderedBatchWorkers(9, 4)).toBe(4)
    expect(orderedBatchWorkers(2, 99)).toBe(2)
    expect(orderedBatchWorkers(9, -3)).toBe(1)
  })

  it('a batch that answers first still waits for its turn', async () => {
    const slots = [deferred<number[]>(), deferred<number[]>(), deferred<number[]>()]
    const started: number[] = []
    const seen: number[][] = []
    const running = consumeOrderedBatches(
      [[1], [2], [3]],
      () => true,
      async (batch) => { started.push(batch[0]!); return slots[batch[0]! - 1]!.promise },
      (_batch, rows) => { seen.push(rows); return false }
    )
    expect(started).toEqual([1, 2])
    slots[1]!.resolve([20])
    await tick()
    expect(seen).toEqual([])
    slots[0]!.resolve([10])
    await tick()
    expect(seen).toEqual([[10], [20]])
    expect(started).toEqual([1, 2, 3])
    slots[2]!.resolve([30])
    expect(await running).toBe(false)
    expect(seen).toEqual([[10], [20], [30]])
  })

  it('counts completed but unconsumed answers against the read-ahead window', async () => {
    const first = deferred<number[]>()
    const consuming = deferred<boolean>()
    const started: number[] = []
    const seen: number[] = []
    const plan = Array.from({ length: 100 }, (_, i) => i)
    const run = consumeOrderedBatches(plan, () => true, async (i) => {
      started.push(i)
      return i === 0 ? first.promise : [i]
    }, async (i, rows) => {
      seen.push(rows[0]!)
      return i === 0 ? consuming.promise : false
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const beforeRead = started.slice()
    first.resolve([0])
    await new Promise<void>((resolve) => setImmediate(resolve))
    const beforeConsume = started.slice()
    consuming.resolve(false)
    expect(await run).toBe(false)
    expect(beforeRead).toEqual([0, 1])
    expect(beforeConsume).toEqual([0, 1])
    expect(seen).toEqual(plan)
  })

  it('no more than the requested number of reads are in flight', async () => {
    const slots = Array.from({ length: 6 }, () => deferred<number[]>())
    let inFlight = 0
    let peak = 0
    const running = consumeOrderedBatches(
      slots.map((_s, i) => [i]),
      () => true,
      async (batch) => {
        inFlight++
        peak = Math.max(peak, inFlight)
        const rows = await slots[batch[0]!]!.promise
        inFlight--
        return rows
      },
      () => false,
      2
    )
    expect(peak).toBe(2)
    for (const s of slots) s.resolve([])
    expect(await running).toBe(false)
    expect(peak).toBe(2)
    expect(inFlight).toBe(0)
  })

  it('consume returning true stops new work and settles the reads in flight', async () => {
    const slots = Array.from({ length: 6 }, () => deferred<number[]>())
    const started: number[] = []
    const seen: number[] = []
    const running = consumeOrderedBatches(
      slots.map((_s, i) => [i]),
      () => true,
      async (batch) => { started.push(batch[0]!); return slots[batch[0]!]!.promise },
      (batch) => { seen.push(batch[0]!); return batch[0] === 0 }
    )
    expect(started).toEqual([0, 1])
    slots[0]!.resolve([])
    await tick()
    // A stop on the first answer drains the second read without refilling.
    slots[1]!.resolve([])
    expect(await running).toBe(true)
    expect(seen).toEqual([0])
    expect(started).toEqual([0, 1])
  })

  it('keepGoing going false stops the walk without hanging on a missing slot', async () => {
    const slots = Array.from({ length: 5 }, () => deferred<number[]>())
    let live = true
    const started: number[] = []
    const seen: number[] = []
    const running = consumeOrderedBatches(
      slots.map((_s, i) => [i]),
      () => live,
      async (batch) => { started.push(batch[0]!); return slots[batch[0]!]!.promise },
      (batch) => { seen.push(batch[0]!); return false }
    )
    expect(started).toEqual([0, 1])
    live = false
    slots[0]!.resolve([])
    slots[1]!.resolve([])
    expect(await running).toBe(false)
    expect(seen).toEqual([])
    expect(started).toEqual([0, 1])
  })

  it('a rejected batch costs its own hits, not the rest of the walk', async () => {
    const seen: number[][] = []
    const hit = await consumeOrderedBatches(
      [[1], [2], [3]],
      () => true,
      async (batch) => {
        if (batch[0] === 1) throw new Error('bad text layer')
        return [batch[0]! * 10]
      },
      (_batch, rows) => { seen.push(rows); return false }
    )
    expect(hit).toBe(false)
    expect(seen).toEqual([[], [20], [30]])
  })

  it('an empty plan answers without starting a worker', async () => {
    let starts = 0
    expect(await consumeOrderedBatches<number[], number>(
      [], () => true,
      async () => { starts++; return [] },
      () => false
    )).toBe(false)
    expect(starts).toBe(0)
  })

  it('an async consumer is awaited before the next slot is offered', async () => {
    const order: string[] = []
    const hit = await consumeOrderedBatches(
      [[1], [2]],
      () => true,
      async (batch) => [batch[0]!],
      async (_batch, rows) => {
        order.push('start ' + rows[0])
        await tick()
        order.push('end ' + rows[0])
        return false
      }
    )
    expect(hit).toBe(false)
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
  })
})

describe('the wiring, whitelist, CSS and conventions are in the project', () => {
  it('the authorization press has the long ceiling and the surface gate', () => {
    const app = read('src/components/WorkspaceRoute.tsx')
    expect(app).toContain('await userDialogAnswer(window.api.authorize(clientId, clientSecret))')
    expect(app).toContain('const from = tokenScope.current.read()')
    expect(app).toContain('authorizeDecision(')
    expect(app).toContain('authorizeShouldSync(decision, mayReport)')
    expect(app).toContain('authorizeShouldShowLine(decision, mayReport)')
    expect(app).toContain('AUTH_TIMEOUT_MESSAGE, AUTH_CANCELLED_MESSAGE')
    expect(app).toContain("translator('授权等待超时，请再试一次。')")
    expect(app).toContain("describeActionFailure(decision.failure, translator)")
    expect(read('src/lib/authorizeAnswer.ts')).toContain('export function authorizeDecision(')
  })

  it('the bin restore uses the narrow answer and the same door as its failure', () => {
    const app = readAppSource(read)
    expect(app).toContain('const docs = applyRestoreAnswer(l.docs, back)')
    expect(app).toContain('return docs === l.docs ? l : { ...l, docs }')
    expect(app).toContain('if (!trashAnswerScope.current.mayReport(from)) return')
    expect(app).not.toContain('x.id === back.id')
    expect(read('src/lib/restoreAnswer.ts')).toContain('patchedRow(docs[at], back)')
  })

  it('both reader walks consume ordered read-ahead batches', () => {
    const refs = read('src/lib/pdfrefs.ts')
    expect(refs).toContain('await raceWithTimeout(')
    expect(refs).toContain('consumeOrderedBatches(')
    expect(refs).toContain('REF_LIST_WALK_TIMEOUT_MS')
    expect(refs).toContain('refListBatches(numPages),')
    expect(refs).toContain('decider.push(pages[i]!, rows[i] ?? [])')
    expect(refs).toContain('await pause()')
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain('await consumeOrderedBatches(')
    expect(find).toContain('findWalkBatches(numPages),')
    expect(find).toContain("import { consumeOrderedBatches } from '../orderedBatchLanes'")
    expect(find).toContain('if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])')
    expect(find).toContain('beat.note(hits.length)')
  })

  it('the twenty-fifth coarse pass grows only the two bare press surfaces', () => {
    const css = read('src/styles/first-run.css')
    expect(css.indexOf('/* Twenty-fifth pass:')).toBeGreaterThan(css.indexOf('/* Twenty-fourth pass:'))
    const block = css.slice(css.indexOf('/* Twenty-fifth pass:'))
    expect(block).toContain('.empty button,')
    expect(block).toContain('.err > button:not(.err-close) {')
    expect(block).toContain('min-height: 44px;')
    expect(block).not.toContain('min-width: 44px')
    expect(css.indexOf('/* Twenty-fifth pass:')).toBeLessThan(css.indexOf('@media (max-width: 620px)'))
  })

  it('the three pure modules, the whitelist and the handoff notes are present', () => {
    const cfg = read('tsconfig.node.json')
    for (const name of ['authorizeAnswer', 'restoreAnswer', 'orderedBatchLanes']) {
      expect(cfg).toContain(`"src/lib/${name}.ts"`)
    }
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('授权窗口是最后一扇没有具名上限的原生对话框')
    expect(handoff).toContain('回收站的单条恢复答复只合进当前行')
    expect(handoff).toContain('两条页遍历的批间等待也走小泳道')
    expect(handoff).toContain('第二十五批 coarse 触控')
  })
})
