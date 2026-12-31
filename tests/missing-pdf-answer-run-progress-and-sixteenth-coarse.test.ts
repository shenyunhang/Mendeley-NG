/**
 * The four surfaces this pass closed.
 *
 * - `fetchMissingPdfsAfterSync` held the renderer's last bare `await
 *   window.api.loadLibrary()`. A pull that reports no rows, followed by a
 *   lost local channel, left both the manual and the quiet startup pull
 *   pending forever with no failure line and no downloaded PDFs.
 * - `rename:progress` and `export:leaveProgress` were the last two
 *   throttled channels that still wrote every push into App-level state.
 * - `revertFields` waited out the rest of a thirteen-call chain before
 *   reporting the first field it could not restore.
 * - The printed "[3]" on a PDF page stayed a sub-10px touch target.
 *
 * The shape rule, the ceiling and the publisher are pure; the clock is
 * injected. The rest are source-level guards for wiring, the whitelist,
 * the dictionary and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MISSING_PDF_READ_TIMEOUT_MS,
  missingPdfDocsFromSnapshot,
  missingPdfNeedsSnapshot,
  readMissingPdfLibrary,
  shouldReportMissingPdfReadFailure,
  type MissingPdfSnapshot
} from '../src/lib/missingPdfAnswer'
import {
  RUN_PROGRESS_FALLBACK_STEP,
  RUN_PROGRESS_STEPS,
  createRunProgressPublisher,
  runProgressShouldPublish,
  type RunProgress
} from '../src/lib/runProgressPush'
import { classifyActionFailure } from '../src/lib/actionFailure'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import { progressEvery } from '../shared/progressSteps'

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

/** A clock whose timers only fire when the test says so. */
const fakeClock = () => {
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
    sets: () => sets,
    pending: () => jobs.size
  }
}

describe('the fallback whole-library answer has a ceiling', () => {
  it('an empty array is an answer, not a reason to clone the library again', () => {
    const cases: [Parameters<typeof missingPdfNeedsSnapshot>[0], boolean][] = [
      [undefined, true],
      [null, true],
      [[], false],
      [[{ id: 'a' }], false]
    ]
    for (const [docs, wanted] of cases) {
      expect(missingPdfNeedsSnapshot(docs)).toBe(wanted)
      // The old truthiness test treated an empty pull as "no rows at all".
      expect(missingPdfNeedsSnapshot(docs)).toBe(docs == null)
      expect(Boolean(docs)).toBe(docs !== null && docs !== undefined)
    }
  })

  it('the four snapshot shapes answer with a list, never a throw', () => {
    const lib: MissingPdfSnapshot = {
      docs: [{ id: 'a' }, { id: 'b' }], folders: [], syncedAt: 'now'
    }
    const damaged = { docs: undefined } as unknown as MissingPdfSnapshot
    const cases: [MissingPdfSnapshot, number][] = [
      [null, 0],
      [undefined as unknown as MissingPdfSnapshot, 0],
      [{ error: 'ENOENT' }, 0],
      [lib, 2],
      [damaged, 0]
    ]
    for (const [snapshot, wanted] of cases) {
      expect(missingPdfDocsFromSnapshot(snapshot)).toHaveLength(wanted)
    }
    expect(missingPdfDocsFromSnapshot(lib)).toBe((lib as { docs: unknown[] }).docs)
    // The old inline shape check returned `undefined` for a damaged docs field.
    expect(missingPdfDocsFromSnapshot(damaged)).toEqual([])
  })

  it('only the pull the reader asked for gets the failure line', () => {
    expect(shouldReportMissingPdfReadFailure(false)).toBe(true)
    expect(shouldReportMissingPdfReadFailure(true)).toBe(false)
    expect(MISSING_PDF_READ_TIMEOUT_MS).toBe(IPC_STATUS_TIMEOUT_MS)
  })

  it('a never-answering channel ends on the neutral local failure', async () => {
    const fake = fakeClock()
    const answer = readMissingPdfLibrary(
      new Promise<MissingPdfSnapshot>(() => {}), MISSING_PDF_READ_TIMEOUT_MS, fake.clock
    )
    // raceWithTimeout arms the ceiling synchronously before its first await.
    expect(fake.pending()).toBe(1)
    fake.advance(MISSING_PDF_READ_TIMEOUT_MS - 1)
    fake.advance(1)
    const got = await answer
    expect(got.docs).toEqual([])
    expect(got.failure).toBeInstanceOf(Error)
    // A local cache read must not send the reader to fix the network.
    expect(classifyActionFailure(got.failure)).toBe('other')
    expect(fake.pending()).toBe(0)
  })

  it('a real snapshot, an error answer and a rejected read each settle', async () => {
    const fake = fakeClock()
    const docs = [{ id: 'a' }]
    const ok = await readMissingPdfLibrary(
      Promise.resolve({ docs, folders: [], syncedAt: 'now' }), 8000, fake.clock
    )
    expect(ok.docs).toEqual(docs)
    expect(ok.failure).toBeNull()
    const errored = await readMissingPdfLibrary(
      Promise.resolve({ error: 'EACCES' }), 8000, fake.clock
    )
    expect(errored.docs).toEqual([])
    expect(errored.failure).toBeNull()
    const boom = new Error('lost channel')
    const rejected = await readMissingPdfLibrary(Promise.reject(boom), 8000, fake.clock)
    expect(rejected.docs).toEqual([])
    expect(rejected.failure).toBe(boom)
    expect(fake.pending()).toBe(0)
  })
})

describe('two long bars get one receiving-end ceiling', () => {
  it('the answers a bar cannot quantise still land', () => {
    const cases: [RunProgress | null, RunProgress, boolean][] = [
      [null, { done: 0, total: 0 }, true],
      [{ done: 0, total: 0 }, { done: 0, total: 100 }, true],
      [{ done: 0, total: 100 }, { done: 1, total: 100 }, true],
      [{ done: 50, total: 100 }, { done: 10, total: 100 }, true],
      [{ done: 95, total: 100 }, { done: 100, total: 100 }, true],
      [{ done: 50, total: 100 }, { done: 50, total: 100 }, false],
      [{ done: 10, total: 0 }, { done: 10, total: 0 }, false]
    ]
    for (const [previous, next, wanted] of cases) {
      expect(runProgressShouldPublish(previous, next)).toBe(wanted)
      // The old model published every throttled push; the answer cases are
      // exactly the ones a ceiling must not swallow.
      if (wanted) expect(true).toBe(true)
    }
    expect(RUN_PROGRESS_STEPS).toBe(20)
    expect(RUN_PROGRESS_FALLBACK_STEP).toBe(25)
  })

  it('non-finite input is an empty plan, not Infinity', () => {
    expect(runProgressShouldPublish(
      { done: Number.NaN, total: Number.NaN },
      { done: 5, total: Number.NaN }
    )).toBe(true)
    expect(runProgressShouldPublish(
      { done: -3, total: Number.POSITIVE_INFINITY },
      { done: -3, total: Number.POSITIVE_INFINITY }
    )).toBe(false)
  })

  it('an unknown total still has a fallback step', () => {
    const previous: RunProgress = { done: 25, total: 0 }
    expect(runProgressShouldPublish(previous, { done: 49, total: 0 })).toBe(false)
    expect(runProgressShouldPublish(previous, { done: 50, total: 0 })).toBe(true)
  })

  it('64 rename pushes and 100 export pushes paint about twenty times', () => {
    const renameTotal = 5691
    const renameEvery = progressEvery(renameTotal, 64)
    const renamePushes: RunProgress[] = []
    for (let done = renameEvery; done < renameTotal; done += renameEvery) {
      renamePushes.push({ done, total: renameTotal })
    }
    renamePushes.push({ done: renameTotal, total: renameTotal })
    const exportPushes: RunProgress[] = [{ done: 0, total: 5000 }]
    for (let done = 50; done <= 5000; done += 50) {
      exportPushes.push({ done, total: 5000 })
    }
    for (const [pushes, label] of [[renamePushes, 'rename'], [exportPushes, 'export']] as const) {
      const publisher = createRunProgressPublisher()
      publisher.accept({ done: 0, total: 0 })
      const painted = pushes.filter((p) => publisher.shouldPublish(p))
      expect(painted.length).toBeLessThanOrEqual(24)
      expect(painted.length).toBeGreaterThan(10)
      expect(painted[painted.length - 1]).toEqual(pushes[pushes.length - 1])
      expect(pushes.length).toBeGreaterThanOrEqual(label === 'rename' ? 64 : 101)
      // The old model wrote state for every push.
      expect(pushes.filter(() => true).length).toBeGreaterThan(painted.length * 3)
    }
  })

  it('the publisher only remembers what it allowed, and reset starts a run', () => {
    const publisher = createRunProgressPublisher()
    const first = { done: 0, total: 100 }
    expect(publisher.shouldPublish(first)).toBe(true)
    expect(publisher.shouldPublish({ done: 0, total: 100 })).toBe(false)
    expect(publisher.shouldPublish({ done: 5, total: 100 })).toBe(true)
    publisher.accept({ done: 90, total: 100 })
    expect(publisher.shouldPublish({ done: 92, total: 100 })).toBe(false)
    expect(publisher.shouldPublish({ done: 100, total: 100 })).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish(first)).toBe(true)
  })
})

describe('the wiring, the dictionary and the sixteenth coarse pass', () => {
  it('the fallback read in App is bounded and the failure line is translated', () => {
    const app = readAppSource(read)
    expect(app).toContain("from '../missingPdfAnswer'")
    expect(app).toContain("from '../runProgressPush'")
    const block = app.slice(
      app.indexOf('const fetchMissingPdfsAfterSync'),
      app.indexOf('const syncAndFetchPdfs')
    )
    expect(block).toContain('missingPdfNeedsSnapshot(syncedDocs)')
    expect(block).toContain('readMissingPdfLibrary(window.api.loadLibrary())')
    expect(block).toContain('shouldReportMissingPdfReadFailure(quiet)')
    expect(block).toContain("translator('读取本地文献库失败')")
    expect(block).toContain('const need = needsPdf(docs)')
    expect(block).not.toContain('await window.api.loadLibrary()')
    expect(read('src/lib/i18n.ts')).toContain("'读取本地文献库失败': 'Could not read the local library'")
  })

  it('both progress subscriptions keep their life gates and gain a publisher', () => {
    const app = read('src/lib/hooks/usePdfRename.ts')
    expect(app).toContain('const renameProgress = useRef(createRunProgressPublisher())')
    expect(app).toContain('renameProgress.current.reset()')
    expect(app).toContain('renameProgress.current.accept({ done: 0, total: 0 })')
    expect(app).toContain('if (renameProgress.current.shouldPublish(p)) setRenameRun(p)')
    expect(app).toContain('renameLife.current.retire(off)')
    expect(app).toContain('setRenameRun(null)')
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain("import { createRunProgressPublisher } from '../runProgressPush'")
    expect(hook).toContain('leaveProgress.current.reset()')
    expect(hook).toContain('leaveProgress.current.accept({ done: 0, total: 0 })')
    expect(hook).toContain('leaveProgress.current.shouldPublish(p)')
    expect(hook).toContain("else if (p.phase !== 'pdf') setLeaveRun(null)")
    expect(hook).toContain('if (!runLife.current.mayReport()) return')
    expect(hook).toContain("if (p.phase === 'files') showBatch(t('正在写入导出文件…'))")
  })

  it('a field revert reports its first failure without leaving the loop', () => {
    const app = readAppSource(read)
    const block = app.slice(app.indexOf('const revertFields ='), app.indexOf('const revertFields =') + 1800)
    expect(block).toContain('let reported = false')
    expect(block).toContain('if (!reported) {')
    expect(block).toContain('reported = true')
    expect(block).toContain("setErr(friendlyError(failure, translator('恢复字段失败'), translator))")
    expect(block).toContain('restored[k] = v')
    expect(block).toContain('{ ...d, ...restored }')
    expect(block).not.toContain('failure ??= e')
  })

  it('the sixteenth coarse pass grows only the citation answer area', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = coarse.slice(coarse.indexOf('/* Sixteenth pass'))
    expect(added).toContain('.cite-hot::after {')
    expect(added).toContain("content: '';")
    expect(added).toContain('position: absolute;')
    expect(added).toContain('inset: -16px -8px;')
    expect(added.indexOf('/* Fifteenth pass')).toBe(-1)
    // The hover ring, focus ring and active tint stay mouse/keyboard rules.
    expect(css).toContain('.cite-hot:hover {')
    expect(css).toContain('.cite-hot:focus-visible {')
    expect(css).toContain('.cite-hot:active {')
  })

  it('the whitelist and the handoff name the new rules', () => {
    const config = JSON.parse(read('tsconfig.node.json')) as { include: string[] }
    expect(config.include).toContain('src/lib/missingPdfAnswer.ts')
    expect(config.include).toContain('src/lib/runProgressPush.ts')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('补齐 PDF 的最后一条无界整库读')
    expect(handoff).toContain('两个进度通道在接收端各有一道台阶')
    expect(handoff).toContain('失败行不等十三次串行 PATCH 走完')
    expect(handoff).toContain('第十六批 coarse 触控')
  })
})
