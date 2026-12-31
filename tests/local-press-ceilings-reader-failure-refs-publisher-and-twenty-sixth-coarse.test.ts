/**
 * The four surfaces this pass closed.
 *
 * - The last local presses used `runAcknowledgedAction`, which reports a
 *   rejected channel and an `ok: false` verdict but has no clock at all.
 *   `runBoundAcknowledgedAction` adds the same short neutral ceiling the
 *   toolbar and the setup guide already use; the reading-position write got
 *   its own door through `localAckAnswer`.
 * - `FtStatus.reader` is a pdf.js exception in English. The full-text pane
 *   used to show it verbatim in a monospaced chip and offered no button next
 *   to advice that said to reinstall. `readerFailureLine.ts` classifies it,
 *   keeps the raw text in a tooltip and makes the visible line a dictionary
 *   key; `重试建索引` is the one press that clears the reader flag.
 * - `refs:progress` had a stateless step threshold, so a restarted build's
 *   first beats did not paint. `createRefsProgressPublisher` remembers the
 *   last beat it let through, like the rename and export runs.
 * - The twenty-sixth coarse pass grows the modal input, the details type
 *   select and the two note-recovery buttons.
 *
 * The classification, the ceiling and the publisher are pure and tested with
 * grids and a manual clock. The rest are source-level guards for the wiring,
 * dictionary, CSS, whitelist and handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  READER_UNKNOWN_LINE,
  READER_WORKER_LINE,
  readerFailureKind,
  readerFailureLine
} from '../src/lib/readerFailureLine'
import { localAckAnswer } from '../src/lib/localAckAnswer'
import {
  createRefsProgressPublisher,
  refsProgressShouldRender,
  REFS_PROGRESS_STEPS
} from '../src/lib/refsBuildAnswer'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { progressEvery } from '../shared/progressSteps'
import type { TimeoutClock } from '../shared/clocks'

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
  let delay = 0
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      delay = ms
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
    clears: () => cleared,
    delay: () => delay
  }
}

describe('a broken PDF reader is explained in the interface language', () => {
  it('classifies the same worker-shaped messages as the index build', () => {
    expect(readerFailureKind('Setting up fake worker failed: "pdf.worker"')).toBe('worker')
    expect(readerFailureKind('Missing `GlobalWorkerOptions.workerSrc`')).toBe('worker')
    expect(readerFailureKind('workerSrc is not set')).toBe('worker')
    expect(readerFailureKind('ENOENT: no such file')).toBe('unknown')
    expect(readerFailureKind('')).toBe('unknown')
    expect(readerFailureKind(null)).toBe('unknown')
    expect(readerFailureKind(undefined)).toBe('unknown')
  })

  it('names a dictionary key and keeps the verbatim text only as detail', () => {
    const worker = readerFailureLine('  Setting up fake worker failed  ')
    expect(worker.key).toBe(READER_WORKER_LINE)
    expect(worker.detail).toBe('Setting up fake worker failed')
    const other = readerFailureLine('disk is full')
    expect(other.key).toBe(READER_UNKNOWN_LINE)
    expect(other.detail).toBe('disk is full')
    expect(readerFailureLine('   ')).toEqual({ key: READER_UNKNOWN_LINE, detail: null })
    expect(readerFailureLine(null).detail).toBeNull()
  })

  it('both conclusions exist in English and are not the raw exception', () => {
    const en = makeTranslator('en')
    const keys = new Set(translatedKeys())
    for (const key of [READER_WORKER_LINE, READER_UNKNOWN_LINE]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toContain('worker')
      expect(en(key)).toContain('Every paper fails the same way')
    }
    expect(keys.has('重试建索引')).toBe(true)
    expect(en('重试建索引')).toBe('Retry building the index')
  })

  it('the old pane rendered the English exception with no action at all', () => {
    const oldLine = readerFailureLine('pdf.worker is missing').detail
    expect(oldLine).toBe('pdf.worker is missing')
    expect(readerFailureLine('pdf.worker is missing').key).not.toBe(oldLine)
  })
})

describe('the last local presses have one short neutral ceiling', () => {
  it('a channel that never answers rejects with the named local ceiling', async () => {
    const clock = manualClock()
    const answer = localAckAnswer(new Promise<{ ok: boolean }>(() => {}), clock.clock)
    expect(clock.delay()).toBe(IPC_STATUS_TIMEOUT_MS)
    expect(clock.pending()).toBe(1)
    clock.tick()
    await expect(answer).rejects.toThrow('IPC 未在')
    expect(clock.clears()).toBe(1)
  })

  it('a real answer wins and its clock is retired', async () => {
    const clock = manualClock()
    expect(await localAckAnswer(Promise.resolve({ ok: true }), clock.clock))
      .toEqual({ ok: true })
    expect(clock.clears()).toBe(1)
    expect(clock.pending()).toBe(0)
    clock.tick()
  })

  it('App wires the bounded action into the nine unbounded presses', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { localAckAnswer } from '../localAckAnswer'")
    expect(app).toContain("import { runBoundAcknowledgedAction } from '../localAckAnswer'")
    // The ninth press is "copy file paths" on the row menu: like the other
    // clipboard actions it answers only with an ack, so it needs the same
    // short neutral ceiling instead of a channel that can stay silent.
    expect((app.match(/runBoundAcknowledgedAction\(/g) ?? []).length).toBe(9)
    expect(app).toContain('() => window.api.deferUpdate(),')
    expect(app).toContain('onChangelog={() => void runBoundAcknowledgedAction(')
    expect(app).toContain('const copied = await runBoundAcknowledgedAction(')
    // Three install presses already own updateInstallAnswer's ceiling.
    expect((app.match(/updateInstallAnswer\(window\.api\.installUpdate\(\)\)/g) ?? []).length).toBe(3)
    expect((app.match(/runAcknowledgedAction\(/g) ?? []).length).toBe(3)
  })

  it('the four panes use the bounded action, NotesView keeps its own ceiling', () => {
    for (const file of [
      'src/components/DetailsPanel.tsx',
      'src/components/TrashedDocPanel.tsx',
      'src/components/PdfViewer.tsx'
    ]) {
      const src = read(file)
      expect(src, file).toContain("from '../lib/localAckAnswer'")
      expect(src, file).not.toContain("from '../lib/openAction'")
    }
    expect((read('src/components/DetailsPanel.tsx').match(/runBoundAcknowledgedAction\(/g) ?? []).length).toBe(5)
    expect((read('src/components/TrashedDocPanel.tsx').match(/runBoundAcknowledgedAction\(/g) ?? []).length).toBe(2)
    expect((read('src/components/PdfViewer.tsx').match(/runBoundAcknowledgedAction\(/g) ?? []).length).toBe(2)
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('IPC_STATUS_TIMEOUT_MS')
    expect(notes).toContain('runAcknowledgedAction(')
    expect(read('src/components/Toolbar.tsx')).toContain('runBoundAcknowledgedAction(')
  })

  it('the reading-position write is bounded and reports both failure shapes', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('localAckAnswer, runBoundAcknowledgedAction')
    expect(viewer).toContain('void localAckAnswer(window.api.setReading(id, at))')
    expect(viewer).toContain('if (!answer?.ok) report()')
    expect(viewer).toContain('.catch((e) => report(e))')
    expect(viewer).toContain('const epoch = downloadScope.current.epoch()')
    expect(viewer).toContain('flushReadingPosition(id, 1)')
    expect(viewer).toContain('flushReadingPosition(id, at)')
    expect(viewer).not.toContain('void window.api.setReading(')
  })
})

describe('the references progress publisher remembers the painted beat', () => {
  it('agrees with the stateless rule over one monotone run', () => {
    const total = 1000
    const publisher = createRefsProgressPublisher()
    const old: number[] = []
    const now: number[] = []
    for (let done = 1; done <= total; done++) {
      if (refsProgressShouldRender(done, total)) old.push(done)
      if (publisher.shouldPublish({ done, total })) now.push(done)
    }
    // The publisher answers the first beat (the old stateless rule waited
    // until the first step boundary) and then paints the same boundaries.
    expect(now[0]).toBe(1)
    expect(now.slice(1)).toEqual(old)
    expect(now.length).toBeLessThanOrEqual(REFS_PROGRESS_STEPS + 2)
    expect(now[now.length - 1]).toBe(total)
  })

  it('a changed total, a restart and the first positive beat are whole answers', () => {
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: 0, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 1, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 2, total: 100 })).toBe(false)
    expect(publisher.shouldPublish({ done: 50, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 1, total: 100 })).toBe(true)
    expect(publisher.shouldPublish({ done: 1, total: 200 })).toBe(true)
    expect(publisher.shouldPublish({ done: 2, total: 200 })).toBe(false)
  })

  it('the last beat lands and a repeated beat does not paint', () => {
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: 3, total: 7 })).toBe(true)
    expect(publisher.shouldPublish({ done: 7, total: 7 })).toBe(true)
    expect(publisher.shouldPublish({ done: 7, total: 7 })).toBe(false)
  })

  it('accept and reset move the baseline without changing the step budget', () => {
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: 10, total: 100 })).toBe(true)
    publisher.accept({ done: 46, total: 100 })
    expect(publisher.shouldPublish({ done: 47, total: 100 })).toBe(false)
    expect(publisher.shouldPublish({ done: 50, total: 100 })).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish({ done: 1, total: 100 })).toBe(true)
    expect(progressEvery(100, REFS_PROGRESS_STEPS)).toBe(5)
  })

  it('broken counts are clamped, not allowed to throw', () => {
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: NaN, total: Infinity })).toBe(true)
    expect(publisher.shouldPublish({ done: NaN, total: Infinity })).toBe(false)
    expect(publisher.shouldPublish({ done: 0, total: 10 })).toBe(true)
  })

  it('the old stateless model hid the first beats of a restarted run', () => {
    const total = 1000
    const every = progressEvery(total, REFS_PROGRESS_STEPS)
    expect(every).toBe(50)
    expect(refsProgressShouldRender(1, total)).toBe(false)
    const publisher = createRefsProgressPublisher()
    expect(publisher.shouldPublish({ done: 900, total })).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish({ done: 1, total })).toBe(true)
  })
})

describe('the wiring, dictionary, CSS, whitelist and conventions are in the project', () => {
  it('the reader empty state shows a translated conclusion and one retry press', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain("import { readerFailureLine } from '../lib/readerFailureLine'")
    expect(view).toContain('readerFailureLine(status?.reader)')
    expect(view).toContain('title={readerLine.detail ?? undefined}')
    expect(view).toContain('{t(readerLine.key)}')
    expect(view).toContain("{t('重试建索引')}")
    expect(view).toContain('onClick={() => onBuild(false)}')
    expect(view).not.toContain('className="ft-err"')
    expect(view).not.toContain('阅读器报的是：')
    expect(read('src/styles/overlays.css')).not.toContain('.ft-err {')
  })

  it('the obsolete verbatim-label key is gone from the dictionary', () => {
    expect(new Set(translatedKeys()).has('阅读器报的是：')).toBe(false)
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain("'重试建索引': 'Retry building the index'")
    expect(dict).toContain(READER_WORKER_LINE)
    expect(dict).toContain(READER_UNKNOWN_LINE)
  })

  it('App publishes references progress through the stateful door', () => {
    const app = read('src/lib/hooks/useReferenceSearch.ts')
    expect(app).toContain('createRefsProgressPublisher, refsBuildOutcome, refsProgressIsCurrent')
    expect(app).toContain('const refsProgressPublisher = useRef(createRefsProgressPublisher())')
    expect(app).toContain('refsProgressPublisher.current.reset()')
    expect(app).toContain('if (refsProgressPublisher.current.shouldPublish(p)) setRefsProgress(p)')
    expect(app).toContain('refsBeatRef.current?.()')
    expect(read('src/lib/refsBuildAnswer.ts')).toContain('export function createRefsProgressPublisher(')
  })

  it('the twenty-sixth coarse pass grows only the three remaining surfaces', () => {
    const css = read('src/styles/first-run.css')
    expect(css.indexOf('/* Twenty-sixth pass:')).toBeGreaterThan(css.indexOf('/* Twenty-fifth pass:'))
    const block = css.slice(css.indexOf('/* Twenty-sixth pass:'))
    expect(block).toContain('.modal input:not([type="checkbox"]):not([type="radio"]),')
    expect(block).toContain('.field select,')
    expect(block).toContain('.field button {')
    expect(block).toContain('min-height: 44px;')
    expect(block).not.toContain('min-width: 44px')
    expect(css.indexOf('/* Twenty-sixth pass:')).toBeLessThan(css.indexOf('@media (max-width: 620px)'))
  })

  it('the pure module, the whitelist and the handoff notes are present', () => {
    const cfg = read('tsconfig.node.json')
    expect(cfg).toContain('"src/lib/readerFailureLine.ts"')
    expect(cfg).toContain('"src/lib/localAckAnswer.ts"')
    expect(cfg).toContain('"src/lib/refsBuildAnswer.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('最后一批本地按压与阅读位置写入各有具名上限')
    expect(handoff).toContain('全文阅读器故障态不再把英文异常上屏')
    expect(handoff).toContain('参考文献进度接收端也记住自己画过的那一拍')
    expect(handoff).toContain('第二十六批 coarse 触控')
  })
})
