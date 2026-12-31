/**
 * Three boundaries the last pass left open, each with a pure rule underneath.
 *
 * - A fixed citation card was re-placed on window resize only. Scrolling a
 *   nested pane, a font step and a language switch all move the marker it
 *   hangs off, so a pinned card stayed at the old coordinates until its page
 *   was left. `createCardSpotter.follow()` is the one answer for those events.
 * - The references build re-armed its 90-second stall timer on every 200ms
 *   progress beat. `heartbeatRearmDue` adds the time side to the count side
 *   already in `shared/progressSteps.ts`, without weakening the stall budget.
 * - The citation card's 打开 command is a row button, outside the coarse
 *   group the sixth pass covered, so a finger still had a 26px target for the
 *   card's main action.
 *
 * Pure rules are checked against the old behaviour and against event grids;
 * the rest are source-level guards for the wiring, the clock shape, the coarse
 * stylesheet and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createCardSpotter,
  spotFor,
  spotState,
  type Box,
  type Spot,
  type Viewport
} from '../src/lib/cardSpot'
import { heartbeatRearmDue, HEARTBEAT_REARM_DIVISOR } from '../shared/progressSteps'
import { createProgressWatch, REFS_BUILD_STALL_MS } from '../src/lib/progressWatch'
import { realTimeoutClock, type TimeoutClock } from '../shared/clocks'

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

const box = (top: number, left: number): Box => ({
  top,
  bottom: top + 20,
  left,
  width: 120,
  height: 20
})
const view: Viewport = { width: 1000, height: 800 }

/** A fake clock that also counts every timer it is asked to create. */
const countingClock = () => {
  type Job = { at: number; fn: () => void }
  let now = 0
  let id = 0
  let sets = 0
  const jobs = new Map<number, Job>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      sets++
      const key = ++id
      jobs.set(key, { at: now + ms, fn })
      return key
    },
    clear: (h) => jobs.delete(h as number),
    now: () => now
  }
  return {
    clock,
    advance: (ms: number) => {
      now += ms
      for (const [key, job] of [...jobs]) {
        if (job.at > now) continue
        jobs.delete(key)
        job.fn()
      }
    },
    rewind: (ms: number) => { now -= ms },
    sets: () => sets,
    pending: () => jobs.size
  }
}

describe('a heartbeat only re-arms when the deadline is close', () => {
  it('the rule matches an explicit elapsed / rewind / bad-input grid', () => {
    const table: [number, number, number, boolean][] = [
      [0, 0, 90_000, false],
      [44_999, 0, 90_000, false],
      [45_000, 0, 90_000, true],
      [89_000, 0, 90_000, true],
      [100, 1_000, 90_000, true], // clock rewound
      [0, 0, 2, false],
      [1, 0, 2, true],
      [0, 0, 0, false],
      [1, 0, 0, true],
      [Number.NaN, 0, 90_000, true],
      [100, Number.NaN, 90_000, true],
      [100, 0, Number.NaN, true],
      [100, 0, -5, true]
    ]
    for (const [now, lastArm, stall, want] of table) {
      expect(heartbeatRearmDue(now, lastArm, stall), `${now}/${lastArm}/${stall}`).toBe(want)
    }
    expect(HEARTBEAT_REARM_DIVISOR).toBe(2)
  })

  it('a five-minute build keeps half the budget and cuts the timer churn', () => {
    const stall = REFS_BUILD_STALL_MS
    let lastArm = 0
    let rearms = 0
    for (let now = 200; now <= 300_000; now += 200) {
      if (!heartbeatRearmDue(now, lastArm, stall)) {
        // The skipped beat must still leave at least half the stall budget.
        expect(lastArm + stall - now).toBeGreaterThanOrEqual(stall / HEARTBEAT_REARM_DIVISOR)
        continue
      }
      rearms++
      lastArm = now
    }
    // 1,500 beats, one re-arm every 45 seconds instead of one per beat.
    expect(rearms).toBeGreaterThan(0)
    expect(rearms).toBeLessThanOrEqual(8)
  })

  it('the watch stays alive over a healthy run without setting a timer per beat', async () => {
    const c = countingClock()
    const watch = createProgressWatch(90_000, c.clock)
    let rejected = false
    void watch.expired.catch(() => { rejected = true })
    for (let i = 0; i < 300; i++) {
      watch.beat()
      c.advance(200)
    }
    await Promise.resolve()
    expect(watch.beats()).toBe(300)
    expect(watch.stalled()).toBe(false)
    expect(rejected).toBe(false)
    expect(c.sets()).toBeLessThanOrEqual(4)
    watch.stop()
    expect(c.pending()).toBe(0)
  })

  it('a clock rewind re-arms at once, then silence still rejects', async () => {
    const c = countingClock()
    const watch = createProgressWatch(1_000, c.clock)
    c.advance(600)
    watch.beat() // half the budget has gone: this beat owns a fresh deadline
    const before = c.sets()
    c.advance(100)
    c.rewind(600) // NTP correction: now is behind the last arm
    watch.beat()
    expect(c.sets()).toBe(before + 1)
    c.advance(1_000)
    await expect(watch.expired).rejects.toThrow('IPC')
    expect(watch.stalled()).toBe(true)
    watch.stop()
    expect(c.pending()).toBe(0)
  })

  it('the real clock answers with a usable wall time', () => {
    const now = realTimeoutClock.now?.()
    expect(typeof now).toBe('number')
    expect(Number.isFinite(now)).toBe(true)
    expect(now).toBeGreaterThan(0)
  })
})

describe('a card that hangs off a marker follows it', () => {
  const spotter = (reading: () => { anchor: Box | null; card: Box | null; view: Viewport }) => {
    const rendered: (Spot | null)[] = []
    let gone = 0
    const s = createCardSpotter(reading, (v) => rendered.push(v), () => { gone++ })
    return { s, rendered, gone: () => gone }
  }

  it('a first measure with no marker hides the card; a later one closes it', () => {
    let anchor: Box | null = null
    const a = spotter(() => ({ anchor, card: box(0, 0), view }))
    a.s.measure()
    expect(a.rendered).toEqual([null])
    expect(a.gone()).toBe(0)
    a.s.resize()
    expect(a.gone()).toBe(1)
    a.s.follow()
    expect(a.gone()).toBe(2)
    anchor = box(100, 200)
    a.s.follow()
    expect(a.rendered.at(-1)).toEqual(spotFor(anchor, box(0, 0), view))
    expect(a.gone()).toBe(2)
  })

  it('follow re-places from fresh boxes, resize does the same', () => {
    let anchor = box(100, 200)
    const a = spotter(() => ({ anchor, card: box(0, 0), view }))
    a.s.measure()
    const first = a.rendered.at(-1)
    for (const top of [140, 180, 700, 740]) {
      anchor = box(top, 200)
      a.s.follow()
      expect(a.rendered.at(-1)).toEqual(spotFor(anchor, box(0, 0), view))
    }
    anchor = box(760, 900)
    a.s.resize()
    expect(a.rendered.at(-1)).toEqual(spotFor(anchor, box(0, 0), view))
    expect(first).toEqual(spotFor(box(100, 200), box(0, 0), view))
    expect(a.gone()).toBe(0)
  })

  it('an unchanged reading cannot re-render the reader', () => {
    const anchor = box(100, 200)
    const a = spotter(() => ({ anchor, card: box(0, 0), view }))
    a.s.measure()
    let prev: Spot | null = null
    for (let i = 0; i < 20; i++) {
      a.s.follow()
      const next = a.rendered.at(-1) ?? null
      prev = spotState(prev, next)
    }
    expect(prev).toEqual(spotFor(anchor, box(0, 0), view))
    expect(a.rendered.length).toBe(21)
  })

  it('dispose blocks every later reading', () => {
    let anchor: Box | null = box(100, 200)
    const a = spotter(() => ({ anchor, card: box(0, 0), view }))
    a.s.dispose()
    anchor = null
    const before = a.rendered.length
    a.s.measure()
    a.s.resize()
    a.s.follow()
    expect(a.rendered.length).toBe(before)
    expect(a.gone()).toBe(0)
  })
})

describe('the wiring, the clock shape and the touch target', () => {
  it('the spotter has one follow rule and the hook uses one frame clock', () => {
    const card = read('src/lib/cardSpot.ts')
    expect(card).toContain('follow: () => apply(true)')
    expect(card).toContain('follow: () => void')
    const hook = read('src/lib/hooks/useCiteCard.ts')
    expect(hook).toContain('() => spotter.follow()')
    expect(hook).toContain("window.addEventListener('scroll', schedule, true)")
    expect(hook).toContain("window.removeEventListener('scroll', schedule, true)")
    expect(hook).toContain('new ResizeObserver(schedule)')
    expect(hook).toContain('observer.observe(cite.anchor)')
    expect(hook).toContain('observer?.disconnect()')
    expect(hook).toContain("window.addEventListener('resize', schedule)")
    expect(hook).toContain('frames.dispose()')
  })

  it('the time rule is in the shared progress file and drives the watch', () => {
    expect(read('shared/progressSteps.ts')).toContain('export function heartbeatRearmDue')
    const watch = read('src/lib/progressWatch.ts')
    expect(watch).toContain("import { heartbeatRearmDue } from '../../shared/progressSteps'")
    expect(watch).toContain('const nowOf = (): number => clock.now?.() ?? Date.now()')
    expect(watch).toContain('if (heartbeatRearmDue(nowOf(), lastArm, ms)) arm()')
    expect(read('shared/clocks.ts')).toContain('now?: () => number')
    expect(read('shared/clocks.ts')).toContain('now: () => Date.now()')
    expect(read('src/lib/hooks/useReferenceSearch.ts')).toContain('createProgressWatch(REFS_BUILD_STALL_MS)')
  })

  it('the eleventh coarse pass covers the row command alone', () => {
    const coarse = read('src/styles/first-run.css').slice(
      read('src/styles/first-run.css').indexOf('@media (pointer: coarse)')
    )
    expect(coarse).toContain('Eleventh pass: the card')
    const rule = coarse.slice(coarse.indexOf('.cite-open {'))
    expect(rule).toContain('min-height: 44px')
    expect(rule).toContain('min-width: 44px')
    expect(rule).toContain('align-self: center')
    expect(coarse).toContain('.cite-pop-head button {')
  })

  it('the handoff records all three rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('引文卡跟着它量的那个标记走')
    expect(handoff).toContain('看门狗的心跳只在快到期时才重上发条')
    expect(handoff).toContain('第十一批 coarse 触控')
  })
})
