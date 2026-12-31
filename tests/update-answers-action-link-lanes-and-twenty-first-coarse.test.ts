/**
 * The four surfaces this pass closed.
 *
 * - `checkUpdate` / `downloadUpdate` / `installUpdate` were the last renderer
 *   invokes a reader presses with no ceiling of their own. Main races its own
 *   transfers and always answers with a verdict object, so a lost channel was
 *   a promise that never settled: `actionGuard.attempt` never reached its
 *   `finally`, and the menu's `.catch` never had anything to report.
 * - `available` means main already started the download, yet the settings
 *   button said 「重试下载」 and was enabled next to a line saying the download
 *   was under way. A press answered `{ ok: true }` without starting anything.
 * - One destination per internal link was a serial worker round trip inside a
 *   single page's read ceiling; a dense contents page could use up the whole
 *   ceiling on the first few links and answer `[]` for the rest.
 * - The multi-select batch bar kept the generic ~29px button and select
 *   geometry while its neighbouring stop button was already 44px on touch.
 *
 * The ceilings, the phase rule and the fold are pure. The rest are
 * source-level guards for wiring, the dictionary, CSS, the tsconfig whitelist
 * and the handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import type { UpdateState } from '../shared/types'
import type { TimeoutClock } from '../shared/clocks'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { parallelInOrder } from '../src/lib/parallelInOrder'
import { PAGE_WALK_LANES } from '../src/lib/pageWalk'
import { foldLinkPages, LINK_DEST_LANES } from '../src/lib/linkDestLanes'
import { updateActionFor } from '../src/lib/updateAction'
import { updateBusy } from '../src/lib/updateText'
import {
  updateCheckAnswer,
  updateDownloadAnswer,
  updateInstallAnswer
} from '../src/lib/updateAnswer'
import {
  UPDATE_CHECK_ANSWER_MS,
  UPDATE_DOWNLOAD_ANSWER_MS,
  UPDATE_INSTALL_ANSWER_MS,
  IPC_STATUS_TIMEOUT_MS
} from '../src/lib/timing'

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

/** A clock whose deadlines only fire when the test says so. */
function manualClock() {
  const tasks = new Map<number, () => void>()
  let id = 0
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn) => {
      const key = ++id
      tasks.set(key, fn)
      return key
    },
    clear: (h) => {
      tasks.delete(h as number)
      cleared += 1
    },
    now: () => 0
  }
  return {
    clock,
    tick: () => {
      for (const [key, fn] of [...tasks]) {
        tasks.delete(key)
        fn()
      }
    },
    pending: () => tasks.size,
    clears: () => cleared
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('the three update invokes have named ceilings', () => {
  it('the named budgets leave margin over main-process timeouts', () => {
    expect(UPDATE_CHECK_ANSWER_MS).toBe(40000)
    expect(UPDATE_CHECK_ANSWER_MS).toBeGreaterThan(30000)
    expect(UPDATE_DOWNLOAD_ANSWER_MS).toBe(320000)
    expect(UPDATE_DOWNLOAD_ANSWER_MS).toBeGreaterThan(300000)
    expect(UPDATE_INSTALL_ANSWER_MS).toBe(IPC_STATUS_TIMEOUT_MS)
    expect(UPDATE_INSTALL_ANSWER_MS).toBe(8000)
  })

  it('a verdict that arrives first is the answer and its timer is cleared', async () => {
    const c = manualClock()
    const r = { error: 'ENOTFOUND' }
    await expect(updateCheckAnswer(Promise.resolve(r), c.clock)).resolves.toBe(r)
    expect(c.pending()).toBe(0)
    expect(c.clears()).toBe(1)
    c.tick()
    expect(c.pending()).toBe(0)
  })

  it('a stalled check answers a network-shaped timeout with its own budget', async () => {
    const c = manualClock()
    const pending = deferred<{ error?: string }>()
    const answer = updateCheckAnswer(pending.promise, c.clock)
    expect(c.pending()).toBe(1)
    c.tick()
    await expect(answer).rejects.toThrow('timeout')
    await expect(answer).rejects.toHaveProperty('ms', UPDATE_CHECK_ANSWER_MS)
    expect(c.clears()).toBe(1)
    // Promise.race keeps a handler on the loser, so this is not unhandled.
    pending.resolve({ error: 'late' })
    await Promise.resolve()
  })

  it('a stalled download answers a network-shaped timeout with its own budget', async () => {
    const c = manualClock()
    const answer = updateDownloadAnswer(deferred<{ ok: boolean }>().promise, c.clock)
    c.tick()
    await expect(answer).rejects.toThrow('timeout')
    await expect(answer).rejects.toHaveProperty('ms', UPDATE_DOWNLOAD_ANSWER_MS)
    expect(c.clears()).toBe(1)
  })

  it('a stalled install answers the neutral local error, not a connection line', async () => {
    const c = manualClock()
    const answer = updateInstallAnswer(deferred<{ ok: boolean }>().promise, c.clock)
    c.tick()
    await expect(answer).rejects.toThrow('IPC 未在 8000 ms 内答复')
    await expect(answer).rejects.not.toThrow('timeout')
    expect(c.clears()).toBe(1)
  })

  it('a real rejection keeps its own cause before the deadline', async () => {
    const c = manualClock()
    const answer = updateCheckAnswer(Promise.reject(new Error('channel lost')), c.clock)
    await expect(answer).rejects.toThrow('channel lost')
    expect(c.pending()).toBe(0)
  })
})

describe('one rule owns what the update button says and whether it works', () => {
  const phases: UpdateState['phase'][] = [
    'idle', 'checking', 'available', 'not-available', 'downloading',
    'downloaded', 'error', 'unsupported'
  ]
  const state = (phase: UpdateState['phase'], extra: Partial<UpdateState> = {}) =>
    ({ phase, ...extra } as UpdateState)

  it('only checking, downloading and available are busy, and busy means disabled', () => {
    for (const phase of phases) {
      const upd = state(phase)
      const action = updateActionFor(upd)
      const expected = updateBusy(upd) || phase === 'available'
      expect(action.disabled, phase).toBe(expected)
      expect(action.intent === 'wait', phase).toBe(expected)
    }
    expect(updateActionFor(null).disabled).toBe(false)
    expect(updateActionFor(undefined).intent).toBe('check')
  })

  it('an available phase says the download is under way instead of offering a dead press', () => {
    const action = updateActionFor(state('available', { version: '0.1.146' }))
    expect(action).toEqual({
      intent: 'wait',
      labelKey: '正在后台下载',
      disabled: true
    })
    expect(translatedKeys()).toContain('正在后台下载')
    expect(makeTranslator('en')('正在后台下载')).toBe('Downloading in the background')
    expect(makeTranslator('zh')('正在后台下载')).toBe('正在后台下载')
    // The old wording stays a dictionary key for other surfaces, but is no
    // longer the label this phase renders.
    expect(read('src/components/Settings.tsx')).not.toContain("? t('重试下载')")
  })

  it('the other phases keep their labels and the downloaded phase installs', () => {
    expect(updateActionFor(state('downloaded')).intent).toBe('install')
    expect(updateActionFor(state('downloaded')).labelKey).toBe('重启并安装')
    expect(updateActionFor(state('checking')).labelKey).toBe('检查中…')
    expect(updateActionFor(state('idle')).labelKey).toBe('检查更新')
    expect(updateActionFor(state('error')).labelKey).toBe('检查更新')
    const running = updateActionFor(state('downloading', { percent: 37 }))
    expect(running.labelKey).toBe('下载中 {percent}%')
    expect(running.labelVars).toEqual({ percent: 37 })
    expect(updateActionFor(state('downloading')).labelVars).toEqual({ percent: 0 })
  })
})

describe('internal link destinations keep their slots on small lanes', () => {
  it('the pool matches the page-walk width', () => {
    expect(LINK_DEST_LANES).toBe(PAGE_WALK_LANES)
    expect(LINK_DEST_LANES).toBe(4)
  })

  it('the fold is the old serial loop, one slot at a time', () => {
    const boxes = [{ x: 0 }, { x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }, { x: 5 }]
    const pages: (number | null | undefined)[] = [3, null, 0, -1, 7, Number.NaN]
    const serial = []
    for (let i = 0; i < boxes.length; i++) {
      const page = pages[i]
      if (page == null || !Number.isFinite(page) || page < 1) continue
      serial.push({ index: i, box: boxes[i], page })
    }
    expect(foldLinkPages(boxes, pages)).toEqual(serial)
    expect(serial).toEqual([
      { index: 0, box: { x: 0 }, page: 3 },
      { index: 4, box: { x: 4 }, page: 7 }
    ])
  })

  it('short answer arrays drop the tail instead of throwing', () => {
    expect(foldLinkPages([{ x: 0 }, { x: 1 }], [2])).toEqual([
      { index: 0, box: { x: 0 }, page: 2 }
    ])
    expect(foldLinkPages([], [])).toEqual([])
    expect(foldLinkPages([{ x: 0 }], [])).toEqual([])
  })

  it('out-of-order worker replies cannot move a link to another slot', async () => {
    const waiting = Array.from({ length: 6 }, deferred<number | null>)
    let inFlight = 0
    let peak = 0
    const answer = parallelInOrder(
      waiting.map(() => 0),
      LINK_DEST_LANES,
      async (_item, index) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        const page = await waiting[index]!.promise
        inFlight -= 1
        return page
      }
    )
    await Promise.resolve()
    expect(peak).toBe(LINK_DEST_LANES)
    // Finish in reverse, with one destination that pdf.js could not resolve.
    for (const i of [5, 4, 3, 2, 1, 0]) waiting[i]!.resolve(i === 2 ? null : i + 1)
    const pages = await answer
    expect(pages).toEqual([1, 2, null, 4, 5, 6])
    const boxes = Array.from({ length: 6 }, (_, i) => ({ x: i }))
    expect(foldLinkPages(boxes, pages).map((p) => [p.index, p.page])).toEqual([
      [0, 1], [1, 2], [3, 4], [4, 5], [5, 6]
    ])
  })
})

describe('wiring and interface guards', () => {
  it('both pressed settings channels and the toolbar menu go through a ceiling', () => {
    const app = readAppSource(read)
    expect(app).toContain('updateCheckAnswer(window.api.checkUpdate())')
    expect(app).toContain('updateDownloadAnswer(window.api.downloadUpdate())')
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('updateCheckAnswer(window.api.checkUpdate()).then(')
    expect(toolbar).toContain('updateInstallAnswer(window.api.installUpdate()).then(')
    expect(toolbar).toContain('disabled: updateActionFor(p.upd).disabled,')
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('const updAction = updateActionFor(upd)')
    expect(settings).toContain('t(updAction.labelKey, updAction.labelVars)')
    expect(settings).toContain('disabled={updAction.disabled}')
    expect(settings).toContain('aria-busy={updAction.disabled || undefined}')
  })

  it('the page read keeps its ceiling while destinations read on lanes', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('boundedPdfPageRead(() => readLinksOf(pdf, n))')
    expect(links).toContain('out.push({ ...box, page })')
    expect(links).toContain('parallelInOrder(dests, LINK_DEST_LANES,')
    expect(links).toContain('for (const pair of foldLinkPages(boxes, pages))')
    expect(links).toContain('const destBySlot = new Map<number, number>()')
  })

  it('the twenty-first coarse pass grows the batch bar on touch only', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('/* Twenty-first pass:'))
    expect(css.indexOf('/* Twenty-first pass:')).toBeGreaterThan(css.indexOf('/* Twentieth pass:'))
    expect(block).toContain('.batch-bar button,')
    expect(block).toContain('.batch-bar select {')
    expect(block).toContain('min-height: 44px;')
    expect(block).not.toContain('min-width: 44px')
    const results = read('src/styles/results.css')
    expect(results).toContain('max-width: 220px;')
    expect(results).toContain('min-width: 0;')
    expect(results).not.toContain('.batch-bar button')
  })

  it('the three new pure modules, budgets and conventions are in the project', () => {
    const tsconfig = read('tsconfig.node.json')
    expect(tsconfig).toContain('"src/lib/updateAction.ts"')
    expect(tsconfig).toContain('"src/lib/updateAnswer.ts"')
    expect(tsconfig).toContain('"src/lib/linkDestLanes.ts"')
    expect(read('src/lib/timing.ts')).toContain('export const UPDATE_CHECK_ANSWER_MS = 40000')
    expect(read('src/lib/i18n.ts')).toContain("'正在后台下载': 'Downloading in the background'")
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('三个更新入口各有具名上限')
    expect(handoff).toContain('一页里的内部链接目标改走小泳道')
    expect(handoff).toContain('第二十一批 coarse 触控')
  })
})
