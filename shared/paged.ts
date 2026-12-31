/**
 * Walk a marker-paged API endpoint without looping forever when the marker
 * is wrong.
 *
 * `/files` used `document_id` as its marker and the server answered with page
 * one again; the old loop asked for two hundred pages of the same rows and
 * ended up with just the first page's worth of ids (182). That guard now lives
 * here for every paged endpoint: a page whose ids are all already seen ends
 * the walk, and so does a marker that does not move forward.
 *
 * The second guard is a clock for the whole walk. Each individual request has
 * its own `AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)`, but two hundred
 * pages of thirty seconds is a hundred minutes during which the sync queue,
 * the button and the reader all wait. Worse, a page that answers at second 29
 * on a slow link is a *successful* page: the walk keeps going, the renderer's
 * own ceiling gives up first, and the main process later writes a library
 * built from a prefix of the catalogue. A walk that runs out of its budget is
 * therefore a named failure, never a partial answer that looks complete.
 *
 * Nothing here touches the network: the caller injects the page fetcher.
 *
 * The third guard is a row ceiling. `limit` is a request parameter and
 * `maxPages` counts requests, so neither one bounds what an endpoint can
 * answer with: `out` and `seen` are cumulative for the whole walk, and a
 * page of unbounded rows would be spread into `out.push(...fresh)` before
 * any existing rule could look at it.
 */
import { isCloudAnswerAllowed, isCloudIdAllowed } from './ipcInputCaps'
import {
  MAX_LOCAL_TABLE_BYTES, MAX_PAGED_ROWS, pagedPageRowsAllowed, pagedTotalRowsAllowed
} from './readBudget'
import { normalizedInjectedRoom } from './workQueueCeiling'

/** Injected clock and ceiling, so a walk of hundreds of pages can be tested
 *  without waiting for a real network or a real three minutes. */
export interface PagedOptions {
  /** `Infinity` or `0` opts out; the default is PAGED_COLLECT_TIMEOUT_MS. */
  timeoutMs?: number
  now?: () => number
  /** The walk's cumulative text room. An injected absurd value must not turn
   *  the door into a no-op, so it clamps to the named maximum like every
   *  other injected room in the shared rules. */
  textCap?: number
}

/** One ceiling for all pages of one walk. It matches MANUAL_SYNC_TIMEOUT_MS:
 *  the renderer and the main process give up on the same pull instead of one
 *  of them continuing to write after the other has shown a failure. `Infinity`
 *  is the explicit opt-out for a caller that owns its own clock. */
export const PAGED_COLLECT_TIMEOUT_MS = 180000

/** `maxPages` is the *request* count, so it is the last unbounded loop bound
 *  in this module: `timeoutMs` is normalised, both row budgets are named, but
 *  an injected `maxPages = Infinity` (with `timeoutMs: Infinity`, the documented
 *  opt-out) leaves only the server's cooperation to end the walk. Every caller
 *  asks for 200 or fewer; a finite-but-absurd value is clamped to that same
 *  named maximum instead of trusted. [推断] */
export const MAX_PAGED_PAGES = 200

/**
 * One text room for the *whole* walk, in the same units the library table it
 * feeds is read with. `MAX_PAGED_ROWS` counts rows and
 * `isCloudAnswerAllowed` bounds one row's text, but 50,000 individually
 * legal rows still stringify into a gigabyte-sized `library.json` and an
 * equally large structured clone to the renderer. Per-page response bytes
 * cannot see this: each of the 200 pages is legal on its own. A walk that
 * runs out of this room is a named failure, like the row and clock budgets,
 * never a truncated catalogue that looks complete. [推断] A real 20,000
 * document library with abstracts is well under one local-table ceiling.
 */
export const MAX_PAGED_WALK_TEXT = MAX_LOCAL_TABLE_BYTES

/** Sum the strings one row contributes to the whole-table stringify.
 *  `isCloudAnswerAllowed` has already bounded depth (8), node count (20,000)
 *  and total text (256 KiB) for every row this is called on, so this stack
 *  walk is bounded by that answer instead of by a second set of rules, and
 *  it never builds the string whose cost the door exists to avoid. */
export function pagedRowTextLength(row: unknown): number {
  let total = 0
  const stack: unknown[] = [row]
  while (stack.length) {
    const value = stack.pop()
    if (typeof value === 'string') {
      total += value.length
      continue
    }
    if (!value || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      for (const v of value) stack.push(v)
    } else {
      for (const v of Object.values(value as Record<string, unknown>)) stack.push(v)
    }
  }
  return total
}

export function pagedWalkTextAllowed(
  total: number,
  cap: number = MAX_PAGED_WALK_TEXT
): boolean {
  const room = normalizedInjectedRoom(cap, MAX_PAGED_WALK_TEXT, MAX_PAGED_WALK_TEXT)
  return Number.isFinite(total) && total >= 0 && total <= room
}

/** An unusable page count falls back to the default, matching `findStep`'s
 *  answer for an unusable publish step and `normalizedLaneLimit`'s for a pool. */
export function normalizedPagedPages(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return MAX_PAGED_PAGES
  return Math.min(MAX_PAGED_PAGES, Math.max(1, Math.floor(raw)))
}

/** The ASCII `timeout` marker is deliberate: `classifyActionFailure` matches
 *  English causes, so a walk that ran out of time reaches the "check the
 *  connection" line instead of the generic "try again later". */
export class PagedCollectTimeoutError extends Error {
  constructor(public readonly ms: number) {
    super(`paged cloud request did not finish in ${ms} ms (timeout)`)
    this.name = 'PagedCollectTimeoutError'
  }
}

/** `request<T>()` casts parsed JSON to `T`. A malformed page must fail the
 *  walk, not turn a partial catalogue into the result of a full sync. */
export class PagedCollectShapeError extends Error {
  constructor() {
    super('paged cloud answer was not a page of rows')
    this.name = 'PagedCollectShapeError'
  }
}

export class PagedCollectOverflowError extends Error {
  constructor(public readonly scope: 'page' | 'walk' | 'text', public readonly rows: number) {
    super(scope === 'text'
      ? `paged cloud answer exceeded its walk text ceiling (${rows} rows)`
      : `paged cloud answer exceeded its ${scope} row ceiling (${rows} rows)`)
    this.name = 'PagedCollectOverflowError'
  }
}

function withinBudget(now: () => number, deadline: number, timeoutMs: number): void {
  if (now() >= deadline) throw new PagedCollectTimeoutError(timeoutMs)
}

export async function collectPaged<T extends { id?: string | null }>(
  fetchPage: (marker?: string) => Promise<T[] | null | undefined>,
  limit: number,
  maxPages = 200,
  onPage?: (count: number) => void,
  options: PagedOptions = {},
  // File associations need even duplicate file ids, but must never inspect
  // an unchecked page or see rows from a request that missed its deadline.
  observePage?: (rows: readonly T[]) => void
): Promise<T[]> {
  const {
    timeoutMs = PAGED_COLLECT_TIMEOUT_MS, now = Date.now, textCap = MAX_PAGED_WALK_TEXT
  } = options
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Infinity
  const deadline = budget === Infinity ? Infinity : now() + budget
  const textRoom = normalizedInjectedRoom(textCap, MAX_PAGED_WALK_TEXT, MAX_PAGED_WALK_TEXT)
  const out: T[] = []
  const seen = new Set<string>()
  let marker: string | undefined
  let totalText = 0
  /** The one text door for both `out.push` arms. Only rows the final answer
   *  filter will keep are counted, so a page of malformed rows cannot make
   *  an otherwise honest walk fail on text it never copies. */
  const collectText = (batch: T[]): void => {
    let pageText = 0
    for (const r of batch) if (isCloudAnswerAllowed(r)) pageText += pagedRowTextLength(r)
    if (!pagedWalkTextAllowed(totalText + pageText, textRoom)) {
      throw new PagedCollectOverflowError('text', out.length + batch.length)
    }
    totalText += pageText
  }
  for (let page = 0; page < normalizedPagedPages(maxPages); page++) {
    // Ask the clock before and after every page. A request that used up the
    // remaining budget must not push progress or start another page, and the
    // rows it answered with must not be mistaken for the whole catalogue.
    withinBudget(now, deadline, budget)
    const rows = await fetchPage(marker)
    withinBudget(now, deadline, budget)
    // Only an absent page or a real empty array ends a walk. A falsey JSON
    // scalar or { length: 0 } is not evidence that the catalogue is complete.
    if (rows == null) break
    if (!Array.isArray(rows)) throw new PagedCollectShapeError()
    if (rows.length === 0) break
    // A named failure, never a truncated answer that looks like a catalogue.
    if (!pagedPageRowsAllowed(rows.length, limit)) {
      throw new PagedCollectOverflowError('page', rows.length)
    }
    if (!pagedTotalRowsAllowed(out.length + rows.length, MAX_PAGED_ROWS)) {
      throw new PagedCollectOverflowError('walk', out.length + rows.length)
    }
    // Check every row before an observer reads document_id or the walk reads
    // the marker. An early valid id must not hide a later malformed row.
    let hasIds = false
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new PagedCollectShapeError()
      if (row.id) hasIds = true
    }
    observePage?.(rows)
    // An endpoint without ids has no paging marker; keep its single page.
    if (!hasIds) {
      collectText(rows)
      out.push(...rows)
      onPage?.(out.length)
      break
    }
    // Every `id` on the page is an answer too, not just the last one that
    // becomes the marker. It is copied into `out` (and from there into the
    // library's stringify and the renderer's structured clone) and into the
    // cumulative `seen` Set. The byte ceiling on a page bounds the total, not
    // one value, so an 8 MiB answer can still hand back a megabyte-long id.
    // A truncated id would name a different document, so a row outside the
    // cloud-id domain is dropped, the same way filePages skips one bad id.
    // The domain is the shape *and* the ceiling: an id is later spliced into
    // /documents/ and /folders/ paths, so length alone still lets `/`, `?`
    // or a leading dot name a different endpoint.
    const rowIdAllowed = (r: T): boolean => !r.id || isCloudIdAllowed(r.id)
    const fresh = rows.filter((r) => rowIdAllowed(r) && (!r.id || !seen.has(r.id)))
    collectText(fresh)
    const newIds = fresh.filter((r) => !!r.id && !seen.has(r.id)).length
    // Keep this page's rows before deciding to stop: a page can mix duplicate
    // ids with new rows that have no id at all, and those must not be lost.
    out.push(...fresh)
    // The server ignored the marker, or the marker was the wrong field: this
    // is the same page again. Pushing it would write thousands of duplicate
    // folders into library.json, and asking again would never terminate.
    if (newIds === 0) break
    for (const r of fresh) if (r.id) seen.add(r.id)
    onPage?.(out.length)
    if (rows.length < limit) break
    const next = rows[rows.length - 1]?.id
    if (!next || next === marker) break
    // The marker is the last row's own id, so it is an answer from the
    // endpoint, not an input the app owns. It goes straight into
    // `new URLSearchParams({ marker })` for up to 200 more requests, and
    // `rows` is bounded by bytes and by row count but not by the length of
    // one id: an 8 MiB answer can still hand back a megabyte-long final id.
    // The cloud-id ceiling every IPC channel uses is the same value domain
    // here; a marker outside it stops the walk instead of building one more
    // oversized URL. The rows already collected stay honest: stopping on a
    // bad marker is the same answer as a marker that does not move.
    if (!isCloudIdAllowed(next)) break
    marker = next
  }
  // The fourth guard is on the shape of the rows themselves. The id and the
  // marker are answers, but so is every other field the walk has been copying
  // into `out`: a bounded 8 MiB response can still hold one multi-megabyte
  // title, and `out` goes straight into library.json's whole-table stringify
  // and the renderer's structured clone. The single-row answer doors
  // (`acceptCloudAnswer` in ipc/docs.ts) already ask `isCloudAnswerAllowed`;
  // this is the paged sibling of that door. Drop a bad row instead of
  // truncating it or refusing the whole walk: a truncated document would be
  // a different document, and `rowIdAllowed` above already established the
  // one-bad-row answer for this walk.
  return out.filter(isCloudAnswerAllowed)
}
