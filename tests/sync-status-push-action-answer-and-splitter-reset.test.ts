/**
 * Three answers that were missing from three different doors.
 *
 * A full pull repainted the App once per API page. Three awaits owned a
 * global action guard while an invoke had no deadline. And the only way to
 * restore a pane width was a mouse double click that `touch-action: none`
 * suppresses. Each fix has a pure rule; these are the rules, the old models
 * they replace, and the wiring that keeps them honest.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createSyncStatusPublisher,
  syncStatusShouldPublish,
  SYNC_STATUS_COUNT_STEP
} from '../src/lib/syncStatusPush'
import { cloudActionAnswer, localCacheAnswer } from '../src/lib/actionAnswer'
import {
  createDoublePressReset,
  resetKeyAction,
  RESET_PRESS_SLOP_PX,
  RESET_PRESS_WINDOW_MS
} from '../src/lib/resetPress'
import { classifyActionFailure, describeActionFailure } from '../src/lib/actionFailure'
import { IpcTimeoutError, type TimeoutClock } from '../src/lib/ipcTimeout'
import { IPC_CLOUD_ACTION_TIMEOUT_MS, IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import type { SyncStatus } from '../shared/types'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const line = (done: number, message = '拉取文献'): SyncStatus => ({
  phase: 'documents', done, total: 0, message
})

/** The old receiver: a new object on every push, so every push published. */
function publishedUnderOldModel(pushes: SyncStatus[]): number {
  return pushes.length
}

function fullPull(papers = 5691, pageSize = 100): SyncStatus[] {
  const pages: SyncStatus[] = [line(0)]
  for (let done = pageSize; done <= papers; done += pageSize) pages.push(line(done))
  if (pages[pages.length - 1].done !== papers) pages.push(line(papers))
  return pages
}

describe('a pull only repaints the window for a count the reader has not seen', () => {
  it('quantises document counts without dropping the phases that carry meaning', () => {
    const pushes: SyncStatus[] = [
      { phase: 'folders', done: 0, total: 0, message: '拉取文件夹' },
      ...fullPull(),
      { phase: 'files', done: 0, total: 0, message: '核对 PDF 挂载' },
      { phase: 'pdf', done: 0, total: 0, message: '匹配本地 PDF' },
      { phase: 'done', done: 5691, total: 5691, summary: { kind: 'full', docs: 5691, folders: 12, trash: 4 } },
      { phase: 'error', done: 0, total: 0 },
      { phase: 'idle', done: 0, total: 0 }
    ]
    const publisher = createSyncStatusPublisher()
    const published = pushes.filter((s) => publisher.shouldPublish(s))
    expect(publishedUnderOldModel(pushes)).toBe(64)
    expect(published.length).toBe(19)
    expect(published[0].phase).toBe('folders')
    // The first positive count and each step boundary are visible.
    expect(published.filter((s) => s.phase === 'documents').map((s) => s.done))
      .toEqual([0, 100, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500])
    for (const phase of ['files', 'pdf', 'done', 'error', 'idle']) {
      expect(published.some((s) => s.phase === phase)).toBe(true)
    }
  })

  it('answers every shape change and every direction of the count', () => {
    expect(syncStatusShouldPublish(null, line(0))).toBe(true)
    expect(syncStatusShouldPublish({ phase: 'folders', done: 0, total: 0 }, line(0))).toBe(true)
    expect(syncStatusShouldPublish(line(0, '核对回收站'), line(0, '拉取文献'))).toBe(true)
    expect(syncStatusShouldPublish(line(100), line(100))).toBe(false)
    expect(syncStatusShouldPublish(line(100), line(200))).toBe(false)
    expect(syncStatusShouldPublish(line(0), line(100))).toBe(true)
    expect(syncStatusShouldPublish(line(600), line(100))).toBe(true)
    expect(syncStatusShouldPublish(line(400), line(600))).toBe(true)
    expect(syncStatusShouldPublish(line(600), line(900))).toBe(false)
    // A status from an older build with no count is not a count of zero.
    expect(syncStatusShouldPublish({ phase: 'documents', done: NaN, total: 0 }, line(100))).toBe(true)
    expect(syncStatusShouldPublish(line(100), {
      phase: 'documents', done: NaN, total: 0, message: '拉取文献'
    })).toBe(false)
    // A changed stage label is still an answer, even without a count.
    expect(syncStatusShouldPublish(line(100), { phase: 'documents', done: NaN, total: 0 })).toBe(true)
    // Every other phase still owns its own answer, including the retirement
    // line and the raw error that StatusBar hides.
    expect(syncStatusShouldPublish({ phase: 'done', done: 1, total: 1 }, {
      phase: 'done', done: 1, total: 1
    })).toBe(true)
    expect(syncStatusShouldPublish({ phase: 'error', done: 0, total: 0 }, {
      phase: 'error', done: 0, total: 0
    })).toBe(true)
  })

  it('remembers only what reached React, and a new subscription starts over', () => {
    const publisher = createSyncStatusPublisher()
    expect(publisher.shouldPublish(line(0))).toBe(true)
    expect(publisher.shouldPublish(line(100))).toBe(true)
    expect(publisher.shouldPublish(line(200))).toBe(false)
    expect(publisher.shouldPublish(line(300))).toBe(false)
    // 400 and 500 were suppressed, but the boundary is measured against the
    // last published 100, so 600 cannot be skipped as well.
    expect(publisher.shouldPublish(line(600))).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish(line(600))).toBe(true)
    expect(SYNC_STATUS_COUNT_STEP).toBe(500)
  })

  it('keeps the receiving end in useLibrary and the idle timer intact', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('createSyncStatusPublisher')
    expect(hook).toContain('if (!syncStatus.current.shouldPublish(s)) return')
    expect(hook).toContain('syncStatus.current.reset()')
    expect(hook).toContain('syncIdleDelayMs(s.phase)')
    expect(hook).toContain('syncIdleTimer.current')
    expect(hook).toContain('offSync()')
    expect(hook).toContain("shown?.phase === 'done' ? null : shown")
  })
})

describe('a cloud action and a local cache read name their own ceiling', () => {
  const immediateTimeout = (): TimeoutClock => ({
    set: (fn: () => void) => { fn(); return 1 },
    clear: () => {}
  })
  const quietClock = (): TimeoutClock => ({
    set: () => 1,
    clear: () => {}
  })

  it('a cloud answer that never came says to check the connection', async () => {
    await expect(cloudActionAnswer(
      new Promise<never>(() => {}), IPC_CLOUD_ACTION_TIMEOUT_MS, immediateTimeout()
    )).rejects.toBeInstanceOf(IpcTimeoutError)
    let caught: unknown
    try {
      await cloudActionAnswer(new Promise<never>(() => {}), 30, immediateTimeout())
    } catch (e) { caught = e }
    expect(classifyActionFailure(caught)).toBe('network')
    expect(describeActionFailure(caught)).toBe('连不上网络，请检查连接后重试。')
  })

  it('a local read that never came says to try again, not to fix the network', async () => {
    let caught: unknown
    try {
      await localCacheAnswer(new Promise<never>(() => {}), IPC_STATUS_TIMEOUT_MS, immediateTimeout())
    } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(Error)
    expect(caught).not.toBeInstanceOf(IpcTimeoutError)
    expect(classifyActionFailure(caught)).toBe('other')
    expect(describeActionFailure(caught)).toBe('操作没能完成，请稍后重试。')
  })

  it('a real answer wins and releases the clock, with the loser handled', async () => {
    let cleared = 0
    const clock: TimeoutClock = { set: () => 7, clear: () => { cleared++ } }
    await expect(cloudActionAnswer(Promise.resolve({ ok: true }), 60, clock))
      .resolves.toEqual({ ok: true })
    await expect(localCacheAnswer(Promise.resolve('cache'), 8, clock))
      .resolves.toBe('cache')
    expect(cleared).toBe(2)
    // An answer that arrives after the ceiling is still observed by Promise.race.
    let arrived = false
    const late = new Promise<string>((resolve) => {
      setTimeout(() => { arrived = true; resolve('late') }, 1)
    })
    await expect(localCacheAnswer(late, 8, quietClock())).resolves.toBe('late')
    expect(arrived).toBe(true)
  })

  it('the four waiting chains call the named answers', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { cloudActionAnswer } from '../actionAnswer'")
    expect(app).toContain('r = await cloudActionAnswer(window.api.purgeDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS)')
    expect(app).toContain('const back = await cloudActionAnswer(window.api.restoreDoc(d.id), IPC_CLOUD_ACTION_TIMEOUT_MS)')
    expect(app).toContain("friendlyError(e, translator('彻底删除失败'), translator)")
    expect(app).toContain("friendlyError(e, translator('撤销删除失败'), translator)")
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('localCacheAnswer(window.api.loadLibrary(), IPC_STATUS_TIMEOUT_MS)')
    expect(hook).toContain('console.warn(')
  })
})

describe('the separator can be reset without a mouse double click', () => {
  it('answers the same keys as the column grips', () => {
    expect(resetKeyAction('Home')).toBe('reset')
    expect(resetKeyAction('Enter')).toBe('reset')
    expect(resetKeyAction('ArrowLeft')).toBe('nudge-left')
    expect(resetKeyAction('ArrowRight')).toBe('nudge-right')
    expect(resetKeyAction('Escape')).toBeNull()
    expect(resetKeyAction('a')).toBeNull()
  })

  it('two touch presses reset, but one press, a mouse or a drag does not', () => {
    const press = (type: string, now: number, x = 100, y = 100) => ({ pointerType: type, x, y, now })
    const pair = createDoublePressReset()
    expect(pair.press(press('touch', 0))).toBe(false)
    expect(pair.press(press('touch', 200))).toBe(true)
    // The pair is consumed: a third press starts a new one.
    expect(pair.press(press('touch', 300))).toBe(false)
    expect(pair.press(press('pen', 500))).toBe(true)

    const mouse = createDoublePressReset()
    expect(mouse.press(press('mouse', 0))).toBe(false)
    expect(mouse.press(press('mouse', 50))).toBe(false)

    const late = createDoublePressReset()
    expect(late.press(press('touch', 0))).toBe(false)
    expect(late.press(press('touch', RESET_PRESS_WINDOW_MS + 1))).toBe(false)
    // The late press is the start of a new pair, not a permanent veto.
    expect(late.press(press('touch', RESET_PRESS_WINDOW_MS + 100))).toBe(true)

    const far = createDoublePressReset()
    expect(far.press(press('touch', 0))).toBe(false)
    expect(far.press(press('touch', 100, 100 + RESET_PRESS_SLOP_PX + 1))).toBe(false)

    const dragged = createDoublePressReset()
    expect(dragged.press(press('touch', 0))).toBe(false)
    dragged.move(100, 100 + RESET_PRESS_SLOP_PX + 1)
    expect(dragged.press(press('touch', 100))).toBe(false)

    const cancelled = createDoublePressReset()
    expect(cancelled.press(press('touch', 0))).toBe(false)
    cancelled.cancel()
    expect(cancelled.press(press('touch', 100))).toBe(false)

    const jitter = createDoublePressReset()
    jitter.press(press('touch', 0))
    jitter.move(100 + RESET_PRESS_SLOP_PX / 2, 100)
    expect(jitter.press(press('touch', 100))).toBe(true)
  })

  it('rejects a backwards clock and non-finite coordinates', () => {
    const pair = createDoublePressReset()
    expect(pair.press({ pointerType: 'touch', x: 10, y: 10, now: 1000 })).toBe(false)
    expect(pair.press({ pointerType: 'touch', x: 10, y: 10, now: 999 })).toBe(false)
    expect(pair.press({ pointerType: 'touch', x: NaN, y: 10, now: 1100 })).toBe(false)
    expect(pair.press({ pointerType: 'touch', x: 10, y: 10, now: 1200 })).toBe(false)
  })

  it('wires the pure rule into Splitter without touching the drag owner', () => {
    const splitter = read('src/components/Splitter.tsx')
    expect(splitter).toContain('onPointerDown={start}')
    expect(splitter).toContain('createDoublePressReset')
    expect(splitter).toContain('presses.current.press({')
    expect(splitter).toContain('presses.current.move(e.clientX, e.clientY)')
    expect(splitter).toContain("if (action === 'reset') {")
    expect(splitter).toContain('onDoubleClick={() => onReset?.()}')
    expect(splitter).toContain('aria-valuenow={value}')
    expect(splitter).toContain('tabIndex={onNudge ? 0 : -1}')
    // The mouse-driven smoke chain keeps its own owner.
    expect(read('src/lib/useDragX.ts')).toContain('setPointerCapture')
  })
})

describe('the three pure rules are in the Node typecheck whitelist', () => {
  it('lists each module explicitly', () => {
    const config = read('tsconfig.node.json')
    for (const mod of ['syncStatusPush.ts', 'actionAnswer.ts', 'resetPress.ts']) {
      expect(config).toContain(`"src/lib/${mod}"`)
    }
  })

  it('names the conventions in HANDOFF', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('syncStatusPush.ts')
    expect(handoff).toContain('actionAnswer.ts')
    expect(handoff).toContain('resetPress.ts')
  })
})
