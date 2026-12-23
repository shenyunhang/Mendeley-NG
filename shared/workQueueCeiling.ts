/**
 * One ceiling for the FIFO that sits behind a bounded lane pool.
 *
 * `createLookupFlights` and `createDownloadLimiter` both cap how much work
 * talks to the network at once, but the queue *waiting* for a lane used to
 * have no ceiling at all. A fast reader clicking through a shortlist, or a
 * batch that hands over thousands of document ids at once, could leave an
 * unbounded number of promises, closures and pending Buffers alive long
 * after the reader stopped caring about them. Nothing retired the queue
 * except the work eventually draining, which on a weak network is exactly
 * when it does not drain.
 *
 * The ceiling is deliberately larger than every lane pool in this app, so
 * ordinary bursts still queue as before. When it is reached the new request
 * is refused as a rejected promise instead of being appended: the caller
 * already turns a rejection into a visible, retryable answer, and the
 * refused key never enters the flight map, so pressing it again starts a
 * real request rather than replaying the rejection.
 *
 * Pure: no Electron, no network, no clock.
 */

/** Twenty-four covers several shortlist bursts while keeping the waiting
 *  closures a small, fixed number. Every lane pool is three or fewer. */
export const DEFAULT_WORK_QUEUE_LIMIT = 24

/** A non-finite or nonsensical ceiling falls back to the named default; an
 *  explicit positive integer is honoured so behaviour tests can use a small
 *  queue without inventing a second rule. */
export function normalizedQueueLimit(raw: number | undefined): number {
  return Number.isFinite(raw) ? Math.max(1, Math.floor(raw as number)) : DEFAULT_WORK_QUEUE_LIMIT
}

export function queueAtCeiling(waiting: number, limit: number): boolean {
  return waiting >= limit
}

/** The channel name stays in the error so the log and the failure banner can
 *  say which queue refused the work. No "timeout" marker: a full queue is a
 *  load answer, not a reason to tell the reader to check the connection. */
export function queueOverflowError(channel: string): Error {
  return new Error(`${channel} queue is full`)
}
