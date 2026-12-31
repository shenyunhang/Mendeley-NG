import fsp from 'node:fs/promises'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling, queueOverflowError } from './workQueueCeiling'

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
 * stall, and it happens at the queue head after earlier writes have landed.
 * A failed write resolves the queue so one full-disk error cannot strand every
 * later write, while the rejecting promise is still handed back to the caller.
 * `queueJsonTransform` is the read-modify-write door: it calls the transform
 * at the chain head so its async read of the destination sees every write
 * that landed earlier, rather than a snapshot captured when it queued up.
 *
 * A transform may answer `SKIP_JSON_WRITE` after that fresh read: no
 * stringify, no temp file, no rename. A no-op read-modify-write used to
 * rewrite a multi-megabyte table and wake every reader for an answer that
 * was already on disk. The decision still belongs at the chain head, where
 * no later write can slip between the comparison and the skip.
 *
 * A read-modify-write closure can hold a whole annotation / notes / counts
 * table. On a slow disk the chain of `tail.then` closures used to have no
 * upper bound, and the renderer's invoke timeout cannot cancel a chain that
 * was already handed over (`ipcTimeout.ts`). `queueJsonTransform` therefore
 * shares the lane pools' ceiling: overflow is refused as a rejected promise
 * that every caller already reports, and no closure is appended for it.
 * `queueJsonWrite` (checkpoints and index tables) is deliberately exempt:
 * refusing a checkpoint would change crash-recovery semantics.
 */
export const SKIP_JSON_WRITE = Symbol('skip-json-write')

const tails = new Map<string, Promise<void>>()

/** The single door for a queued write. `makeValue` runs at the chain head,
 *  after every earlier write to this destination has landed, so a
 *  read-modify-write can see the newest table instead of a snapshot captured
 *  when the caller queued up. */
function enqueue(
  file: string,
  makeValue: () => unknown | Promise<unknown>,
  space?: number | string,
  tmpSuffix = '.tmp',
  checkText?: (text: string) => void
): Promise<void> {
  const previous = tails.get(file) ?? Promise.resolve()
  const run = previous.then(async () => {
    const value = await makeValue()
    if (value === SKIP_JSON_WRITE) return
    const text = JSON.stringify(value, null, space)
    checkText?.(text)
    const tmp = file + tmpSuffix
    try {
      await fsp.writeFile(tmp, text, 'utf-8')
      await fsp.rename(tmp, file)
    } catch (error) {
      // A rename that fails (destination busy, permissions, different device)
      // leaves a whole half-written table at `<file>.tmp` in the data folder.
      // The queue resolves either way; only its temp file should not stay.
      await fsp.unlink(tmp).catch(() => undefined)
      throw error
    }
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

export function queueJsonWrite(
  file: string,
  value: unknown,
  space?: number | string,
  /** A destination that also has a synchronous writer (annotations.json)
   *  must not share its `.tmp`, or the sync write truncates a temp file the
   *  async one is still filling. Two atomic renames still decide the winner. */
  tmpSuffix = '.tmp'
): Promise<void> {
  return enqueue(file, () => value, space, tmpSuffix)
}

/**
 * Read-modify-write for one destination, with the read inside the chain.
 *
 * Notes and reading position are whole-file tables written from more than
 * one document at a time. Capturing the old table before `await` and writing
 * it afterwards lets the last rename erase every note saved in between; the
 * synchronous version avoided that only by blocking the main process for the
 * whole stringify-and-flush. `transform` is called once the destination is
 * ours, so it can read the fresh file on libuv and return the next table,
 * or `SKIP_JSON_WRITE` when that table is already the answer.
 */
const transformWaiting = new Map<string, number>()

export function queueJsonTransform(
  file: string,
  transform: () => unknown | Promise<unknown>,
  space?: number | string,
  tmpSuffix = '.tmp',
  checkText?: (text: string) => void
): Promise<void> {
  const waiting = transformWaiting.get(file) ?? 0
  if (queueAtCeiling(waiting, DEFAULT_WORK_QUEUE_LIMIT)) {
    return Promise.reject(queueOverflowError('json-write-transform'))
  }
  transformWaiting.set(file, waiting + 1)
  const run = enqueue(file, transform, space, tmpSuffix, checkText)
  const retire = () => {
    const left = transformWaiting.get(file) ?? 1
    if (left <= 1) transformWaiting.delete(file)
    else transformWaiting.set(file, left - 1)
  }
  // Both branches: a full-disk failure must free the slot too, or the
  // destination's queue would stay refused for the rest of the session.
  void run.then(retire, retire)
  return run
}
