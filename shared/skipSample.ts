/**
 * A bounded diagnostic sample with an honest count.
 *
 * Both the full-text index and the start-up annotation pass can fail on
 * thousands of papers in one run. Shipping every name across IPC is wasteful,
 * but showing the capped sample's length as the failure count is a lie: a
 * library whose PDF folder moved says "30 papers could not be indexed" next
 * to "0 / 5245 indexed", and the reader concludes that only thirty files are
 * wrong.
 *
 * The rule lives here so the producer's cap and the consumer's fallback are
 * the same fact, and a status written before `total` existed still answers
 * with the sample length rather than with zero.
 */
export interface SkipSample<T> {
  rows: T[]
  total: number
}

export function makeSkipSample<T>(): SkipSample<T> {
  return { rows: [], total: 0 }
}

export function recordSkipSample<T>(sample: SkipSample<T>, row: T, cap: number): void {
  sample.total++
  if (sample.rows.length < cap) sample.rows.push(row)
}

export function resetSkipSample<T>(sample: SkipSample<T>): void {
  sample.rows = []
  sample.total = 0
}

/** What the panel may quote as the number of failures. */
export function shownSkipCount(total: number | undefined | null, shown: number): number {
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : shown
}
