/**
 * Bounded concurrency for cloud PDF downloads.
 *
 * `pdf:download` answers two callers: App's batch gate and the reader, which
 * asks for a missing attachment directly. The batch gate only orders its own
 * list, so once the two paths meet in the main process, distinct document ids
 * could start an unbounded number of `downloadFile()` calls at once. Each one
 * holds a whole PDF Buffer until the transfer answers or times out, and the
 * download channel is exactly where a reader with many open tabs can ask for
 * many large files in one burst.
 *
 * The limiter is a plain FIFO of acquires, with a slot handed directly from a
 * finishing run to the next waiter. It owns no document ids, no keys and no
 * failure wording: the caller still deduplicates by id, still builds the
 * `{ ok, error }` answer, and still decides what to write. A synchronous
 * throw from `work` is turned into a rejection before the slot is released,
 * so a bad caller cannot leak a lane forever.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
export interface DownloadLimiter<T> {
  run(work: () => Promise<T>): Promise<T>
  active(): number
  queued(): number
}

export function createDownloadLimiter<T>(lanes: number): DownloadLimiter<T> {
  const limit = Number.isFinite(lanes) ? Math.max(1, Math.floor(lanes)) : 1
  let running = 0
  const waiting: (() => void)[] = []

  const acquire = (): Promise<void> => {
    if (running < limit) {
      running += 1
      return Promise.resolve()
    }
    // The slot is transferred by release(), which leaves `running` at the
    // limit; resolving here must not increment it a second time.
    return new Promise<void>((resolve) => waiting.push(resolve))
  }

  const release = (): void => {
    const next = waiting.shift()
    if (next) next()
    else running -= 1
  }

  return {
    run(work: () => Promise<T>): Promise<T> {
      return acquire().then(() => Promise.resolve().then(work).finally(release))
    },
    active: () => running,
    queued: () => waiting.length
  }
}
