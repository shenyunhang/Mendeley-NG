import { performance } from 'node:perf_hooks'
import { ipcMain } from 'electron'
import { createTimingRing } from '../../../shared/timingRing'
import { ignoreFailure, FAILURE } from '../../../shared/failures'

/**
 * How long an IPC handler kept the main process to itself.
 *
 * The performance observer in `perf.ts` lives in the renderer. It can only
 * report long tasks in the process it was installed in, so a handler that
 * synchronously scans the full-text corpus in the main process shows up as
 * zero long tasks while every other channel waits behind it. These records
 * are taken on the main side, where that block actually happens.
 *
 * `syncMs` is the time from entry until the handler returned a value or a
 * promise. That is the part which occupies the event loop without yielding.
 * `totalMs` also includes the wait for a promise to settle, so a slow network
 * request can be told apart from a slow computation. A handler that returns
 * a plain value is still returned as a plain value: changing every channel
 * into a promise would change the shape of the answers, not just measure them.
 */
export interface IpcTimingRecord {
  channel: string
  syncMs: number
  totalMs: number
  settled: 'sync' | 'resolved' | 'rejected'
}

const MAX_RECORDS = 4000
/** One fixed set of slots, reused for the life of the process. A growing
 *  array trimmed by `slice(-MAX_RECORDS)` on every push copied 4,000 records
 *  inside the very callback that was measuring the IPC's `totalMs`. */
const records = createTimingRing<IpcTimingRecord>(MAX_RECORDS)
let installed = false

function round(n: number) {
  return Math.round(n * 10) / 10
}

function push(channel: string, syncMs: number, settled: IpcTimingRecord['settled'], totalMs: number) {
  records.push({ channel, syncMs: round(syncMs), totalMs: round(totalMs), settled })
}

/**
 * Wrap `ipcMain.handle` once, before any domain registers its channels.
 * Only `--perf` installs it; an ordinary launch does not pay even the cost of
 * a ring buffer. Idempotent, because `registerIpc` and the measurement run
 * share one process and one `ipcMain`.
 */
export function installIpcTiming() {
  if (installed) return
  installed = true
  const original = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = ((channel: string, handler: (...args: any[]) => any) =>
    original(channel, (...args: any[]) => {
      const t0 = performance.now()
      let answer: unknown
      try {
        answer = handler(...args)
      } catch (e) {
        const ms = performance.now() - t0
        push(channel, ms, 'rejected', ms)
        throw e
      }
      const syncMs = performance.now() - t0
      if (answer && typeof (answer as PromiseLike<unknown>).then === 'function') {
        const p = answer as Promise<unknown>
        // Measuring must not add an unhandled rejection of its own: if a push
        // throws, name it through the same two-arm tail the other modules use.
        void p.then(
          () => push(channel, syncMs, 'resolved', performance.now() - t0),
          () => push(channel, syncMs, 'rejected', performance.now() - t0)
        ).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
        return answer
      }
      push(channel, syncMs, 'sync', syncMs)
      return answer
    })) as typeof ipcMain.handle
}

export function getIpcTimings(): IpcTimingRecord[] {
  return records.toArray()
}

export function resetIpcTimings() {
  records.clear()
}

interface IpcTimingSummary {
  calls: number
  /** Sum of the non-yielding parts. Two calls that overlap cannot, in fact,
   *  overlap on one event loop, so this is a lower bound on occupied time. */
  blockedMs: number
  worstBlockMs: number
  slowest: { channel: string; syncMs: number; settled: IpcTimingRecord['settled'] }[]
  byChannel: Record<string, { calls: number; blockedMs: number; worstBlockMs: number }>
}

/**
 * The eight slowest calls, without copying and sorting the whole ring.
 *
 * A `--perf` run asks for the summary several times while up to 4,000 records
 * are live; `[...list].sort()` allocated a second full array and paid
 * O(N log N) each time to keep eight rows. A bounded insertion keeps at most
 * `n` records and allocates `n` answer objects. New records are placed after
 * equals, so ties come out in the same call order as the stable sort did.
 */
export function slowestIpc(
  list: readonly IpcTimingRecord[],
  n = 8
): IpcTimingSummary['slowest'] {
  // NaN and Infinity pass `n <= 0`, then fail every `at >= n` /
  // `top.length >= n` comparison: the bounded insertion stops being bounded
  // and appends the whole 4,000-record ring. `--perf` normally passes 8, but
  // the exported rule answers any caller with a finite, integer room.
  if (!Number.isFinite(n) || n <= 0) return []
  const room = Math.min(MAX_RECORDS, Math.max(1, Math.floor(n)))
  const top: IpcTimingRecord[] = []
  for (const r of list) {
    let at = 0
    while (at < top.length && top[at]!.syncMs >= r.syncMs) at++
    if (at >= room) continue
    if (top.length >= room) top.length = room - 1
    top.splice(at, 0, r)
  }
  return top.map((r) => ({ channel: r.channel, syncMs: r.syncMs, settled: r.settled }))
}

export function summariseIpcTimings(list: readonly IpcTimingRecord[] = getIpcTimings()): IpcTimingSummary {
  const byChannel: IpcTimingSummary['byChannel'] = {}
  let blockedMs = 0
  let worstBlockMs = 0
  for (const r of list) {
    blockedMs += r.syncMs
    if (r.syncMs > worstBlockMs) worstBlockMs = r.syncMs
    const b = (byChannel[r.channel] ??= { calls: 0, blockedMs: 0, worstBlockMs: 0 })
    b.calls++
    b.blockedMs += r.syncMs
    if (r.syncMs > b.worstBlockMs) b.worstBlockMs = r.syncMs
  }
  for (const b of Object.values(byChannel)) {
    b.blockedMs = round(b.blockedMs)
    b.worstBlockMs = round(b.worstBlockMs)
  }
  const slowest = slowestIpc(list, 8)
  return {
    calls: list.length,
    blockedMs: round(blockedMs),
    worstBlockMs: round(worstBlockMs),
    slowest,
    byChannel
  }
}
