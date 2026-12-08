import fsp from 'node:fs/promises'

/**
 * Atomic JSON writes that never share a temp file and never block the main
 * thread.
 *
 * `atomicWriteJson` writes synchronously to `<file>.tmp` and renames it. Two
 * calls for the same destination can therefore overlap only if one is async:
 * the second truncates the first's temp file while the first is still writing,
 * and the rename that lands last decides which table survives. Index
 * checkpoints are the case that matters — a build interleaves checkpoint
 * writes with its own progress, and a second run starts right after the first
 * finishes — so writes are chained per destination file.
 *
 * The chain also answers the other half of the problem: `fsp.writeFile` and
 * `fsp.rename` go through libuv instead of blocking the Electron main process
 * for the whole stringify-and-flush of a multi-megabyte table. JSON.stringify
 * still runs on the main thread; that is CPU work, not a synchronous disk
 * stall, and it happens at the queue head so each write sees the newest table.
 * A failed write resolves the queue so one full-disk error cannot strand every
 * later write, while the rejecting promise is still handed back to the caller.
 */
const tails = new Map<string, Promise<void>>()

export function queueJsonWrite(
  file: string,
  value: unknown,
  space?: number | string
): Promise<void> {
  const previous = tails.get(file) ?? Promise.resolve()
  const run = previous.then(async () => {
    const tmp = file + '.tmp'
    await fsp.writeFile(tmp, JSON.stringify(value, null, space), 'utf-8')
    await fsp.rename(tmp, file)
  })
  // The tail is deliberately non-rejecting: the next write must still run
  // after a failure. The caller gets `run`, not the tail, so it can report it.
  const tail = run.catch(() => undefined)
  tails.set(file, tail)
  void tail.then(() => {
    if (tails.get(file) === tail) tails.delete(file)
  })
  return run
}
