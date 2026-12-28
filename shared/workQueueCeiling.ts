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

/** An injected ceiling four times the default is still a bounded queue;
 *  beyond it the ceiling is refused outright. Every other cap in the shared
 *  rules clamps to a named maximum instead of trusting a finite-but-absurd
 *  number (`Number.isFinite(1e9)` is true) that would turn `queueAtCeiling`
 *  into a no-op and let the waiting FIFO grow without limit. */
export const MAX_WORK_QUEUE_LIMIT = DEFAULT_WORK_QUEUE_LIMIT * 4

/** The *active* pool has its own ceiling. Both lane pools are three or fewer
 *  in this app; eight leaves headroom for an injected test value but keeps a
 *  finite-but-absurd `lanes` from turning `running < limit` into "never
 *  refuse". A lane is more expensive than a queued closure: each one holds a
 *  whole PDF Buffer or a live network answer until it settles. [推断] */
export const MAX_WORK_LANES = 8

/** Same normalisation as the waiting FIFO, with 1 as the fallback because a
 *  lane pool must always have one slot for the caller's work to make progress. */
export function normalizedLaneLimit(raw: number | undefined): number {
  if (!Number.isFinite(raw)) return 1
  return Math.min(MAX_WORK_LANES, Math.max(1, Math.floor(raw as number)))
}

/** A non-finite or nonsensical ceiling falls back to the named default; an
 *  explicit positive integer is honoured so behaviour tests can use a small
 *  queue without inventing a second rule. */
export function normalizedQueueLimit(raw: number | undefined): number {
  if (!Number.isFinite(raw)) return DEFAULT_WORK_QUEUE_LIMIT
  return Math.min(MAX_WORK_QUEUE_LIMIT, Math.max(1, Math.floor(raw as number)))
}

/** An answer cache's capacity is an allocation bound in exactly the same
 *  sense: `new Array(capacity)` and `while (map.size > limit)` both trust it
 *  as the only thing standing between an injected finite number and the
 *  process's memory. `Number.isFinite(1e9)` is true, so the LRU/ring rules
 *  that only checked finiteness still had no usable ceiling. 4096 sits above
 *  every production capacity (the IPC timing ring is 4000, the lookup answer
 *  caches 24 and 32, the count-label tables 64) while keeping one diagnostic
 *  ring's slots a fixed, small number. [推断] */
export const MAX_ANSWER_CACHE_LIMIT = 4096

/** Normalise an injected cache/ring capacity. `fallback` and `min` belong to
 *  the caller: a lookup answer cache may be disabled with 0, while a table of
 *  translated labels and a timing ring must always have at least one slot.
 *  Non-finite input keeps the caller's old fallback rather than the ceiling. */
export function normalizedAnswerCacheLimit(
  raw: number | undefined,
  fallback: number,
  min: number = 0
): number {
  const n = Number.isFinite(raw) ? Math.floor(raw as number) : fallback
  return Math.min(MAX_ANSWER_CACHE_LIMIT, Math.max(min, n))
}

/** The same rule for every *injected* row, byte and text room that is not a
 *  queue or an answer cache. `Number.isFinite(1e9)` is true, so a rule that
 *  only checks finiteness turns its own ceiling into a no-op when a caller
 *  (or a bad config value) supplies an absurd but finite number. Each caller
 *  owns the named maximum and the fallback, so the clamp never invents a new
 *  product limit; it only refuses to exceed the one already declared. */
export function normalizedInjectedRoom(
  raw: number,
  fallback: number,
  ceiling: number,
  min: number = 1
): number {
  const n = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback
  return Math.min(ceiling, Math.max(min, n))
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
