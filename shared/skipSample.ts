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
 *
 * The cap is injected by three producers (full-text skips, start-up marks and
 * export failures) and all three pass the same small number. It is still an
 * allocation bound: `Number.isFinite(1e9)` is true, so a bad injected value
 * would let the sample grow to the size of the library it is diagnosing.
 * Every other injected room in the shared rules goes through
 * `normalizedInjectedRoom`; this one now does too.
 */
import { normalizedInjectedRoom } from './workQueueCeiling'
import { MAX_DIALOG_TEXT } from './ipcInputCaps'

/** The largest honest diagnostic sample: thirty rows is already more than a
 *  failure panel can quote, and the honest `total` carries the rest. [推断] */
export const MAX_SKIP_SAMPLE_ROWS = 30

export interface SkipSample<T> {
  rows: T[]
  total: number
}

export function makeSkipSample<T>(): SkipSample<T> {
  return { rows: [], total: 0 }
}

export function recordSkipSample<T>(sample: SkipSample<T>, row: T, cap: number): void {
  sample.total++
  const room = normalizedInjectedRoom(cap, MAX_SKIP_SAMPLE_ROWS, MAX_SKIP_SAMPLE_ROWS)
  if (sample.rows.length < room) sample.rows.push(row)
}

export function resetSkipSample<T>(sample: SkipSample<T>): void {
  sample.rows = []
  sample.total = 0
}

/** What the panel may quote as the number of failures. */
export function shownSkipCount(total: number | undefined | null, shown: number): number {
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : shown
}

/**
 * The name in a diagnostic row is an external answer too: a full-text skip
 * takes `path.basename()` of a cached `localPdf`, and the import picker takes
 * one from a path the OS dialog chose. Neither file can have a name anywhere
 * near a dialog-sized string, so the same one-line ceiling the saved-view
 * names use is a generous bound. The *count* stays honest through `total`;
 * only the quoted prefix is capped. [推断]
 */
export function boundedSkipSampleName(raw: unknown): string {
  return typeof raw === 'string' ? raw.slice(0, MAX_DIALOG_TEXT) : ''
}
