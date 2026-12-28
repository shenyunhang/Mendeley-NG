/**
 * The shape and the read-only rules of the full-text index table.
 *
 * The state machine that writes `fulltext.dat` and its meta table lives in
 * `electron/main/fulltext.ts`. These are the parts that only look at values:
 * whether a parsed table is safe to use, where a text region ends, which
 * document an offset belongs to, which page it falls on, and whether a parse
 * failed because the whole install is broken rather than because one PDF is.
 *
 * Keeping them out of the module that owns `fs` means the boundaries can be
 * tested with fixed inputs instead of a real library and a real worker.
 */

import {
  MAX_CORPUS_BYTES,
  MAX_FULLTEXT_ENTRY_BOUNDS,
  MAX_FULLTEXT_META_ENTRIES,
  MAX_FULLTEXT_OFFSET
} from './readBudget'
import { isAllowedPageBudget } from './fullTextPages'

export interface FullTextEntry {
  /** Offset into the text corpus, counted in UTF-16 code units. */
  start: number
  len: number
  /** Absolute offsets of the end of each indexed page, for hit to page. */
  bounds: number[]
  mtime: number
  size: number
  /**
   * Which file the text came from. Older entries lack it, which counts as
   * "not the same file" for an append. See `sameIndexedFile`.
   */
  file?: string
}

export interface FullTextMeta {
  version: 2
  /** The budget this index was built with: leading pages, or
   *  `FULL_TEXT_ALL_PAGES` when whole documents were read. An index built
   *  under a different budget is voided rather than searched. */
  pages: number
  /**
   * How many bytes of the text file the entry table actually describes.
   * Offsets are UTF-16 code units while the file is UTF-8 bytes; the two are
   * not convertible without reading the whole corpus, so the byte length is
   * carried alongside the entries and is the only place a build can resume.
   */
  bytes: number
  entries: Record<string, FullTextEntry>
}

/**
 * Whether a parsed table has the shape the rest of the index reads. A legal
 * JSON object with the right version but a missing `entries` or `bytes` used
 * to be cached and written back, while `Object.keys(m.entries)` threw on
 * every later call.
 */
/** Code-unit offsets are whole, non-negative and inside the corpus ceiling.
 *  `Number.isFinite` alone let a hand-edited table claim `start: -1`,
 *  `len: 1e300` or fractional offsets: `endOf` returned Infinity, the
 *  sorted-entry binary search lost its ordering, and `pageOf` attributed a
 *  hit to a page beyond the paper that produced it. */
function isOffset(v: unknown): boolean {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_FULLTEXT_OFFSET
}

export function isFullTextMetaShape(m: unknown): m is FullTextMeta {
  if (!m || typeof m !== 'object') return false
  const x = m as FullTextMeta
  if (x.version !== 2) return false
  // `bytes` describes the same corpus the offsets index, and `pages` is the
  // budget the index was built with; both are read back into a state machine.
  if (!isAllowedPageBudget(x.pages)) return false
  if (!isOffset(x.bytes) || x.bytes > MAX_CORPUS_BYTES) return false
  if (!x.entries || typeof x.entries !== 'object' || Array.isArray(x.entries)) return false
  // The byte ceiling covers the file, not the number of offsets parsed out of
  // it: a 32 MB table of minimal `{"start":0,"len":0,"bounds":[]}` entries
  // still holds hundreds of thousands of keys, and this shape check used to
  // allocate an `Object.values` array of all of them before validating one.
  // `adoptMeta` already treats a failed shape as a fresh, empty index, so a
  // refusal here keeps hit attribution intact instead of trusting a prefix.
  const keys = Object.keys(x.entries)
  if (keys.length > MAX_FULLTEXT_META_ENTRIES) return false
  for (const key of keys) {
    const e = x.entries[key]
    if (!e || typeof e !== 'object') return false
    if (!isOffset(e.start) || !isOffset(e.len)) return false
    const end = e.start + e.len
    if (end > MAX_FULLTEXT_OFFSET) return false
    if (!Array.isArray(e.bounds) || e.bounds.length > MAX_FULLTEXT_ENTRY_BOUNDS) return false
    // Builds write cumulative absolute page ends in increasing order, all
    // inside the entry's own text. `pageOf` reads them as a sorted list.
    let previous = e.start
    for (const b of e.bounds) {
      if (!isOffset(b) || b < previous || b > end) return false
      previous = b
    }
    if (e.mtime !== undefined && (typeof e.mtime !== 'number' || !Number.isFinite(e.mtime))) return false
    if (e.size !== undefined && (typeof e.size !== 'number' || !Number.isFinite(e.size))) return false
  }
  return true
}

/** The highest offset the entry table claims, in code units. */
export function endOf(m: FullTextMeta): number {
  let at = 0
  // The offset table is capped at MAX_FULLTEXT_META_ENTRIES keys, but
  // `Object.values` still materialises one array of every entry just to
  // read two numbers from each. Walking own keys keeps the cold-start
  // adoption and the append point allocation-free, like the counted walks
  // in the other local row tables.
  for (const key in m.entries) {
    if (!Object.hasOwn(m.entries, key)) continue
    const e = m.entries[key]
    if (e && e.start + e.len > at) at = e.start + e.len
  }
  return at
}

/** Which document an offset into the text file belongs to, by binary search. */
export function docAt(
  sorted: [string, FullTextEntry][],
  off: number
): [string, FullTextEntry] | null {
  let lo = 0
  let hi = sorted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const e = sorted[mid][1]
    if (off < e.start) hi = mid - 1
    else if (off >= e.start + e.len) lo = mid + 1
    else return sorted[mid]
  }
  return null
}

/** The 1-based page an offset falls on; the last page owns all trailing text. */
export function pageOf(e: FullTextEntry, off: number): number {
  for (let i = 0; i < e.bounds.length; i++) {
    if (off < e.bounds[i]) return i + 1
  }
  return e.bounds.length
}

/**
 * These are the messages pdf.js gives when its worker is missing, and then
 * every document fails identically whatever is in it. Telling that apart is
 * the difference between "your PDFs are broken" and "this install is".
 */
export function isReaderFailure(err: string): boolean {
  return /fake worker|workerSrc|pdf\.worker|GlobalWorkerOptions/i.test(err)
}
