/**
 * The three surfaces this pass closed.
 *
 * - "Add by identifier" awaited up to two hundred `resolveIdentifier` calls
 *   and then as many `createDoc` calls end to end, with the catalogues' rate
 *   limit as the reason. Three bounded lanes keep that intent while the
 *   answers fold back into paste order, so `qi:ci` still names the row that
 *   produced them.
 * - Each completed round trip wrote a fresh progress object into state,
 *   repainting the pane head and the stop button two hundred times for a
 *   number that moved by one. A phase-aware publisher reuses the shared
 *   twenty-step rule.
 * - The result rows had been 44px tall on touch since the third coarse pass,
 *   but their native checkbox was still 13px and 查询 was still 29px.
 *
 * The lane pool and the publisher are pure; the rest are source-level guards
 * for wiring, CSS, the whitelist and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { CATALOG_LANES, runCatalogLanes } from '../src/lib/catalogLanes'
import {
  catalogProgressShouldPublish,
  createCatalogProgressPublisher,
  type CatalogProgress
} from '../src/lib/catalogProgress'
import { runProgressShouldPublish } from '../src/lib/runProgressPush'
import { workerCount } from '../src/lib/workerCount'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../src/lib/timing'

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

const byId = () => read('src/components/AddByIdView.tsx')
const css = () => read('src/styles/first-run.css')

/** A deferred answer so completion order is decided by the test. */
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const bar = (done: number, total: number, phase: CatalogProgress['phase']): CatalogProgress =>
  ({ done, total, phase })

describe('a catalogue batch keeps a small pool and paste order', () => {
  it('three lanes is the same small pool as the page walks', () => {
    expect(CATALOG_LANES).toBe(3)
    expect(workerCount(200, CATALOG_LANES)).toBe(3)
    expect(workerCount(2, CATALOG_LANES)).toBe(2)
    for (const lanes of [0, -2, Number.NaN]) {
      expect(workerCount(5, lanes)).toBe(1)
    }
    expect(workerCount(0, CATALOG_LANES)).toBe(1)
  })

  it('an empty paste pulls nothing', async () => {
    const calls: number[] = []
    const run = await runCatalogLanes([], CATALOG_LANES, async (_q: string, i: number) => {
      calls.push(i)
      return i
    }, () => false)
    expect(run).toEqual({ answers: [], attempted: 0, stopped: false })
    expect(calls).toEqual([])
  })

  it('later lanes cannot shuffle the answers or the progress count', async () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const holds = items.map(() => deferred<string>())
    const starts: number[] = []
    const beats: [number, number][] = []
    const pending = runCatalogLanes(
      items,
      CATALOG_LANES,
      async (q, i) => { starts.push(i); return holds[i]!.promise.then((v) => `${v}${i}`) },
      () => false,
      (done, total) => { beats.push([done, total]) }
    )
    // Resolve the three in flight from the back, then let the pool refill.
    await Promise.resolve()
    expect(starts).toEqual([0, 1, 2])
    const settled = new Set<number>()
    for (const i of [2, 1, 0]) {
      holds[i]!.resolve(items[i]!)
      settled.add(i)
    }
    const flush = async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }
    for (let guard = 0; guard < 30 && settled.size < items.length; guard++) {
      await flush()
      for (const i of starts) {
        if (!settled.has(i)) {
          holds[i]!.resolve(items[i]!)
          settled.add(i)
        }
      }
    }
    expect(settled.size).toBe(items.length)
    const run = await pending
    expect(run.answers).toEqual(['a0', 'b1', 'c2', 'd3', 'e4', 'f5', 'g6'])
    expect(run.attempted).toBe(items.length)
    expect(run.stopped).toBe(false)
    expect(beats.map(([done]) => done)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(beats.every(([, total]) => total === items.length)).toBe(true)
  })

  it('never opens more than the requested number of calls at once', async () => {
    const items = Array.from({ length: 12 }, (_, i) => i)
    let inFlight = 0
    let peak = 0
    const run = await runCatalogLanes(
      items,
      CATALOG_LANES,
      async (i) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await Promise.resolve()
        inFlight -= 1
        return i * 2
      },
      () => false
    )
    expect(peak).toBe(CATALOG_LANES)
    expect(run.answers).toEqual(items.map((i) => i * 2))
  })

  it('a stop leaves a whole prefix and reports the untouched suffix', async () => {
    const items = Array.from({ length: 20 }, (_, i) => i)
    let started = 0
    let stop = false
    const run = await runCatalogLanes(
      items,
      CATALOG_LANES,
      async (i) => {
        started += 1
        if (started === CATALOG_LANES) stop = true
        await Promise.resolve()
        return `q${i}`
      },
      () => stop
    )
    expect(run.stopped).toBe(true)
    expect(run.attempted).toBe(CATALOG_LANES)
    expect(run.answers).toHaveLength(CATALOG_LANES)
    expect(run.answers.every((a) => typeof a === 'string')).toBe(true)
    expect(items.slice(run.attempted)).toHaveLength(items.length - CATALOG_LANES)
  })

  it('a stop raised before the first pull starts nothing', async () => {
    const run = await runCatalogLanes(['a', 'b'], CATALOG_LANES,
      async (q) => q, () => true)
    expect(run).toEqual({ answers: [], attempted: 0, stopped: true })
  })

  it('an escaping rejection stops new work, waits for in-flight, and rethrows', async () => {
    const items = Array.from({ length: 9 }, (_, i) => i)
    const holds = items.slice(0, CATALOG_LANES).map(() => deferred<number>())
    const started: number[] = []
    const error = new Error('channel lost')
    const pending = runCatalogLanes(
      items,
      CATALOG_LANES,
      async (i) => { started.push(i); return holds[i]!.promise },
      () => false
    )
    await Promise.resolve()
    holds[1]!.reject(error)
    holds[0]!.resolve(0)
    holds[2]!.resolve(2)
    await expect(pending).rejects.toBe(error)
    expect(started).toEqual([0, 1, 2])
  })
})

describe('the identifier bar has one receiving-end ceiling', () => {
  it('a phase change is a new answer even when the numbers are not', () => {
    expect(catalogProgressShouldPublish(null, bar(0, 5, 'resolve'))).toBe(true)
    expect(catalogProgressShouldPublish(bar(0, 5, 'resolve'), bar(0, 5, 'add'))).toBe(true)
    expect(catalogProgressShouldPublish(bar(0, 5, 'resolve'), bar(0, 5, 'resolve'))).toBe(false)
    expect(catalogProgressShouldPublish(bar(3, 5, 'add'), bar(3, 5, 'add'))).toBe(false)
  })

  it('the count rule is the shared twenty-step rule inside one phase', () => {
    for (let done = 0; done <= 200; done++) {
      const previous = bar(Math.max(0, done - 1), 200, 'resolve')
      expect(catalogProgressShouldPublish(previous, bar(done, 200, 'resolve')))
        .toBe(runProgressShouldPublish(previous, bar(done, 200, 'resolve')))
    }
  })

  it('a total change, the first positive count, a restart and the last push land', () => {
    expect(catalogProgressShouldPublish(bar(20, 200, 'resolve'), bar(20, 100, 'resolve'))).toBe(true)
    expect(catalogProgressShouldPublish(bar(0, 200, 'resolve'), bar(1, 200, 'resolve'))).toBe(true)
    expect(catalogProgressShouldPublish(bar(80, 200, 'resolve'), bar(20, 200, 'resolve'))).toBe(true)
    expect(catalogProgressShouldPublish(bar(190, 200, 'resolve'), bar(200, 200, 'resolve'))).toBe(true)
  })

  it('two hundred completions are about twenty renders, not two hundred', () => {
    const publisher = createCatalogProgressPublisher()
    const shown: CatalogProgress[] = []
    for (let done = 0; done <= 200; done++) {
      const next = bar(done, 200, 'resolve')
      if (publisher.shouldPublish(next)) shown.push(next)
    }
    expect(shown).toHaveLength(22)
    expect(shown[0]).toEqual(bar(0, 200, 'resolve'))
    expect(shown[shown.length - 1]).toEqual(bar(200, 200, 'resolve'))
    expect(shown.map((s) => s.done)).toEqual([...shown.map((s) => s.done)].sort((a, b) => a - b))
    // The second phase starts from nothing to compare against.
    expect(publisher.shouldPublish(bar(0, 200, 'add'))).toBe(true)
  })

  it('the publisher only remembers a bar it let through, and reset clears it', () => {
    const publisher = createCatalogProgressPublisher()
    expect(publisher.shouldPublish(bar(20, 200, 'add'))).toBe(true)
    expect(publisher.shouldPublish(bar(23, 200, 'add'))).toBe(false)
    expect(publisher.shouldPublish(bar(23, 200, 'add'))).toBe(false)
    expect(publisher.shouldPublish(bar(30, 200, 'add'))).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish(bar(20, 200, 'add'))).toBe(true)
  })
})

describe('the wiring, CSS, whitelist and handoff keep the same answers', () => {
  it('both runs share the pool and every bar goes through one door', () => {
    const view = byId()
    expect(view).toContain("from '../lib/catalogLanes'")
    expect(view).toContain("from '../lib/catalogProgress'")
    expect((view.match(/runCatalogLanes\(/g) ?? []).length).toBe(2)
    expect((view.match(/CATALOG_LANES,/g) ?? []).length).toBe(3)
    expect(view).toContain('useMemo(createCatalogProgressPublisher, [])')
    expect(view).toContain("publishProgress({ done: 0, total: qs.length, phase: 'resolve' }, true)")
    expect(view).toContain("publishProgress({ done: 0, total: picked.length, phase: 'add' }, true)")
    expect(view).toContain('publishProgress(null)')
    expect((view.match(/publishProgress\(/g) ?? []).length).toBe(6)
    expect((view.match(/setProgress\(/g) ?? []).length).toBe(1)
    expect(view).toContain('if (aliveRef.current) setProgress(next)')
  })

  it('the retry keys, the timeouts and the three unlock paths stay', () => {
    const view = byId()
    expect(view).toContain('const MAX_QUERIES = 200')
    expect(view).toContain(`window.api.resolveIdentifier(q), IPC_CLOUD_ACTION_TIMEOUT_MS`)
    expect(view).toContain('window.api.createDoc(body), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(IPC_CLOUD_ACTION_TIMEOUT_MS).toBeGreaterThan(0)
    expect(view).toContain('failedKeys.push(...picked.slice(run.attempted))')
    expect(view).toContain('setPicked(failedKeys)')
    expect(view).toContain('onAdded(created)')
    expect(view).toContain('out.forEach((f, i) => {')
    expect(view).toContain('if (first >= 0) picks.push(key(i, first))')
    expect((view.match(/finally \{/g) ?? []).length).toBe(3)
    expect((view.match(/className="(?:primary )?mini-btn"/g) ?? []).length).toBe(4)
  })

  it('the eighteenth coarse pass grows only the touch controls', () => {
    const text = css()
    const coarse = text.slice(text.indexOf('@media (pointer: coarse)'))
    expect(coarse).toContain('.modal-acts button {')
    expect(coarse).toMatch(/\.cand-actions button \{\s*min-height: 44px;\s*\}/)
    expect(coarse).toMatch(
      /\.cand-row input\[type="checkbox"\] \{\s*width: 24px;\s*height: 24px;\s*\}/
    )
    // The mouse-driven window keeps the shared button and row geometry.
    const mouse = text.slice(0, text.indexOf('@media (pointer: coarse)'))
    expect(mouse).toMatch(/\.cand-row \{\s*display: flex;/)
    expect(mouse).not.toContain('.cand-actions button {')
  })

  it('both pure modules are in the Node whitelist and the handoff', () => {
    const whitelist = read('tsconfig.node.json')
    expect(whitelist).toContain('"src/lib/catalogLanes.ts"')
    expect(whitelist).toContain('"src/lib/catalogProgress.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('src/lib/catalogLanes.ts')
    expect(handoff).toContain('src/lib/catalogProgress.ts')
    expect(handoff).toContain('第十八批 coarse 触控')
  })
})
