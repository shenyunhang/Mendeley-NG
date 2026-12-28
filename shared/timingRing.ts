/**
 * A fixed-capacity ring of the most recent records, in arrival order.
 *
 * `--perf` records a line for every IPC call. The old array kept growing past
 * its nominal cap and then called `slice(-MAX_RECORDS)` on *every* push, so a
 * run with a few thousand calls paid a few thousand 4,000-element copies --
 * inside the `.then` callback whose `totalMs` the ring was measuring. The
 * copy both inflated the numbers and delayed the IPC answers behind it.
 *
 * Slots are allocated once. A push after the ring is full overwrites the
 * oldest slot and advances the head, so recording is O(1) with no allocation
 * beyond the one answer object the caller already made. `toArray` is the only
 * O(N) operation, and the summary asks for it a handful of times per run.
 *
 * Pure: no Electron, no clock, no filesystem.
 */
import { normalizedAnswerCacheLimit } from './workQueueCeiling'

export interface TimingRing<T> {
  readonly capacity: number
  readonly size: number
  /** The newest record replaces the oldest one once the ring is full. */
  push: (value: T) => void
  /** Oldest first, so ties in `slowestIpc` keep their call order. */
  toArray: () => T[]
  clear: () => void
}

export function createTimingRing<T>(capacity: number): TimingRing<T> {
  // `new Array(size)` allocates once and `clear()`/`toArray()` walk all of it;
  // the ring's own slots therefore take the same named cache ceiling as the
  // lookup answer tables. The production caller passes 4000.
  const size = normalizedAnswerCacheLimit(capacity, 1, 1)
  const slots: (T | undefined)[] = new Array<T | undefined>(size)
  let count = 0
  /** Index of the oldest live record. */
  let head = 0
  return {
    capacity: size,
    get size() {
      return count
    },
    push(value: T) {
      const at = (head + count) % size
      slots[at] = value
      if (count < size) count++
      else head = (head + 1) % size
    },
    toArray() {
      const out: T[] = []
      for (let i = 0; i < count; i++) out.push(slots[(head + i) % size]!)
      return out
    },
    clear() {
      for (let i = 0; i < size; i++) slots[i] = undefined
      count = 0
      head = 0
    }
  }
}
