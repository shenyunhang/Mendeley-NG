/**
 * A ceiling on an IPC answer that has no ceiling of its own.
 *
 * Renderer code awaits `window.api.*` promises, and an Electron invoke has no
 * built-in timeout. Normally the main process answers or the channel rejects.
 * But a busy main thread, a hung file read behind a permission prompt, or a
 * lost channel can leave the promise pending forever: the panel sits at
 * "正在读取…" with no error banner and therefore no retry button, and the
 * reader is told to close and reopen the pane — which only sends the same
 * call into the same stall.
 *
 * A timeout cannot cancel the invoke, so the promise keeps its generation
 * guard at the call site. What it does is turn "never" into a rejection the
 * normal failure path can render, including the button that asks again.
 * The loser of the race still has a handler attached by `Promise.race`, so a
 * late answer cannot become an unhandled rejection.
 *
 * The clock is injected so both branches can be tested without waiting.
 */
export class IpcTimeoutError extends Error {
  constructor(public readonly ms: number) {
    // The ASCII marker is deliberate: the shared failure classifier matches
    // English causes, so a timeout has to say "timeout" to reach the
    // "check the connection" line instead of the generic "try again later".
    super(`IPC 未在 ${ms} ms 内答复 (timeout)`)
    this.name = 'IpcTimeoutError'
  }
}

export interface TimeoutClock {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const realClock: TimeoutClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

export async function raceWithTimeout<T>(
  work: Promise<T>,
  ms: number,
  makeError: () => Error = () => new IpcTimeoutError(ms),
  clock: TimeoutClock = realClock
): Promise<T> {
  let timer: unknown = null
  const ceiling = new Promise<never>((_resolve, reject) => {
    timer = clock.set(() => reject(makeError()), ms)
  })
  try {
    return await Promise.race([work, ceiling])
  } finally {
    if (timer !== null) {
      clock.clear(timer)
      timer = null
    }
  }
}
