import { unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'

/**
 * A heartbeat for a long local run whose invoke has no ceiling of its own.
 *
 * `raceWithTimeout` bounds one answer, but a references-index build walks
 * thousands of PDFs and is *supposed* to take minutes: a fixed ceiling would
 * either be too short for a real library or too long to help when the channel
 * is lost. What the run does promise is progress -- the main process reads at
 * most twenty tail pages per paper with a twenty-second cap per paper over
 * three lanes, and emits `{ done, total }` throttled to 200 ms. Ninety
 * seconds without a beat is therefore several whole paper timeouts with no
 * answer at all, which is a stall rather than a slow build.
 *
 * Every beat re-arms the same clock, so a healthy long run never expires.
 * `expired` is raced against the invoke; its rejection travels through the
 * caller's normal failure path, so the reader gets the same actionable line
 * and retry button as any other fault. The error is deliberately neutral
 * (no "timeout" marker): a lost *local* channel has nothing to do with the
 * network, and telling the reader to check the connection sends them to fix
 * the wrong thing.
 *
 * Nothing here touches React or Electron. The clock is injected so a run of
 * hundreds of beats can be tested without waiting.
 */
export const REFS_BUILD_STALL_MS = 90_000

const realClock: TimeoutClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

export interface ProgressWatch {
  /** Progress arrived: start the stall budget over. */
  beat(): void
  /** Rejects once `stallMs` passes with no beat. */
  expired: Promise<never>
  /** The run is over; the heartbeat must not outlive it. */
  stop(): void
  /** Diagnostics and tests. */
  beats(): number
  stalled(): boolean
}

export function createProgressWatch(
  stallMs: number = REFS_BUILD_STALL_MS,
  clock: TimeoutClock = realClock
): ProgressWatch {
  const ms = Number.isFinite(stallMs) && stallMs > 0 ? stallMs : REFS_BUILD_STALL_MS
  let handle: unknown = null
  let done = false
  let stalled = false
  let beats = 0
  let fail: (e: unknown) => void = () => {}
  const expired = new Promise<never>((_resolve, reject) => {
    fail = reject
  })
  const arm = (): void => {
    if (done) return
    if (handle !== null) clock.clear(handle)
    handle = clock.set(() => {
      handle = null
      if (done) return
      done = true
      stalled = true
      fail(unresponsiveIpcError(ms))
    }, ms)
  }
  arm()
  return {
    beat() {
      if (done) return
      beats++
      arm()
    },
    expired,
    stop() {
      if (done) return
      done = true
      if (handle !== null) clock.clear(handle)
      handle = null
    },
    beats: () => beats,
    stalled: () => stalled
  }
}
