/**
 * How many workers a bounded batch actually needs.
 *
 * `parallelInOrder` and `runStoppableBatch` each derived the same number from
 * the caller's requested concurrency: at least one, never more than there are
 * items, and one instead of zero/NaN when the caller's value is not usable.
 * Two copies of a clamp are two chances for a future edit to change how many
 * cloud requests a batch opens at once. The answer is a pure number so the
 * edge cases can be pinned down without standing up a worker pool.
 *
 * Pure: no Electron, no filesystem, no clock, no promises.
 */

export function workerCount(length: number, concurrency: number): number {
  const items = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 0
  const requested = Math.floor(concurrency) || 1
  return Math.max(1, Math.min(items, requested))
}
