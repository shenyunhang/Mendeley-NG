/**
 * One set of byte and row ceilings for everything the app *reads*.
 *
 * The write side has had budgets for a long time (annotation rows, cloud
 * patch bodies, clipboard text, export strings). The read side only had a
 * clock: `AbortSignal.timeout` bounds how long a response may take, not how
 * many bytes it may hand back, and `JSON.parse` on a local table has no
 * ceiling at all. A response that answers fast with hundreds of megabytes
 * passes every existing gate; so does a hand-edited `library.json`.
 *
 * Two shapes of read live here:
 *  - local files: the caller already owns a `Buffer`, so `boundedUtf8`
 *    decides whether decoding is safe;
 *  - network responses: a real `Response` owns a stream, so the byte reader
 *    stops pulling chunks as soon as the ceiling is crossed and cancels the
 *    reader instead of waiting for the rest of the body. Response-like
 *    doubles without a stream (unit-test fetch stubs, null-body answers)
 *    fall back to their own `text()` / `json()` with a byte check afterwards.
 *
 * Nothing here imports Electron, React, fs or fetch. The caps are generous
 * multiples of the largest legitimate answer in this repository: a 20,000
 * document library, a 200-page × 100-row cloud walk, a 300 MB corpus.
 */

import { MAX_EXTERNAL_URL_LENGTH } from './ipcInputCaps'
import { normalizedInjectedRoom } from './workQueueCeiling'

/** A full library JSON table is a few MB; 64 MB leaves room for abstracts. */
export const MAX_LOCAL_TABLE_BYTES = 64 * 1024 * 1024
/** config.json is small enough that `loadConfig()` is on every hot path. */
export const MAX_CONFIG_BYTES = 1024 * 1024
/** OAuth token files, including ones derived from a Desktop install. */
export const MAX_TOKEN_BYTES = 1024 * 1024
/** The trailing-References table and the full-text offset table. */
export const MAX_REFS_CACHE_BYTES = 32 * 1024 * 1024
export const MAX_FULLTEXT_META_BYTES = 32 * 1024 * 1024
/** The corpus is deliberately the largest local read; builds append to it. */
export const MAX_CORPUS_BYTES = 320 * 1024 * 1024
/** Crossref / arXiv / catalogue / citation-count JSON answers. */
export const MAX_CLOUD_RESPONSE_BYTES = 8 * 1024 * 1024
/** A signed PDF download, aligned with MAX_IMPORT_PDF_BYTES. */
export const MAX_CLOUD_DOWNLOAD_BYTES = 256 * 1024 * 1024

export const MAX_REFS_CACHE_ENTRIES = 20_000
export const MAX_REF_ENTRY_TEXT = 256 * 1024
export const MAX_CROSSREF_ITEMS = 64
export const MAX_ARXIV_ENTRIES = 64
/** `?limit=3` on the catalogue endpoint is a request parameter, not a
 *  promise about the response, exactly like Crossref's `rows=5`. */
export const MAX_CATALOG_ITEMS = 64
export const MAX_RELEASE_NOTES_TEXT = 8 * 1024
export const MAX_RELEASE_NOTES_ENTRIES = 64
export const MAX_PDF_LISTING_ENTRIES = 20_000
/** A hand-edited or half-written offset table is rejected, not truncated:
 *  attributing a prefix of its hits to the wrong papers would be worse. */
export const MAX_FULLTEXT_META_ENTRIES = 20_000
/** Offsets are UTF-16 code units into the corpus, whose UTF-8 bytes are
 *  capped by MAX_CORPUS_BYTES. UTF-8 never spends fewer bytes than code
 *  units on the same text, so the byte ceiling also bounds every offset. */
export const MAX_FULLTEXT_OFFSET = MAX_CORPUS_BYTES
/** One absolute page-end offset per page, and a PDF's page count has its own
 *  ceiling in shared/readingPage.ts. */
export const MAX_FULLTEXT_ENTRY_BOUNDS = 100_000
/** The read-side counterpart of the write gate's MAX_ANNOTATION_ROWS. */
export const MAX_LOCAL_ANNOTATION_ROWS = 20_000
/** `reading.json` is a plain object, not an array: Object.entries/values on a
 *  legal 64 MiB file would materialise hundreds of thousands of pairs on the
 *  main thread before any value was even looked at. Same ceiling as the
 *  annotation table, and the same answer when it is exceeded. */
export const MAX_LOCAL_READING_ROWS = 20_000
/** `notes.json` has the same plain-object shape as `reading.json`: one key per
 *  document, and a legal 64 MiB file can still carry hundreds of thousands of
 *  empty-string entries. The same ceiling and the same "reject, do not
 *  truncate" answer as the other two local row tables. */
export const MAX_LOCAL_NOTES_ROWS = 20_000
/** pdf.js answers `getTextContent()` with one run per positioned fragment.
 *  Both indexers join that array in a synchronous loop on the main process,
 *  where the twenty-second parse clock cannot interrupt it. The page-count
 *  ceiling bounds pages; this one bounds what a single page may answer. */
export const MAX_PDF_TEXT_RUNS = 100_000
export const MAX_PAGED_ROWS = 50_000
/** A server may answer a little more than `limit` rows; four times is not. */
export const MAX_PAGED_PAGE_ROWS_MULTIPLE = 4

/** `cap` is always a positive, finite number, even when a caller passes junk,
 *  and never exceeds the largest read ceiling this module declares. */
function byteCap(cap: number): number {
  return normalizedInjectedRoom(cap, MAX_LOCAL_TABLE_BYTES, MAX_CORPUS_BYTES)
}

export function isWithinByteCap(byteLength: number, cap: number): boolean {
  return Number.isFinite(byteLength) && byteLength >= 0 && byteLength <= byteCap(cap)
}

/** Decode only after the byte check. `fatal` keeps the strict UTF-8 rule that
 *  the local table readers use; a null answer means "too large or not UTF-8". */
export function boundedUtf8(
  bytes: Uint8Array,
  cap: number,
  fatal = false
): string | null {
  if (!isWithinByteCap(bytes.byteLength, cap)) return null
  try {
    return new TextDecoder('utf-8', { fatal }).decode(bytes)
  } catch {
    return null
  }
}

/** A structured response, or the small doubles the tests hand to `fetch`. */
export interface ResponseLike {
  readonly body?: unknown
  readonly headers?: { get(name: string): string | null }
  text?: () => Promise<string>
  json?: () => Promise<unknown>
  arrayBuffer?: () => Promise<ArrayBuffer>
}

interface ChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
  cancel(reason?: unknown): Promise<void>
  releaseLock?(): void
}

/** A declared length above the ceiling refuses the body before it is read.
 *  Absent or malformed `content-length` is not a refusal: the stream owns it. */
function declaredBytesOver(res: ResponseLike, cap: number): boolean {
  const raw = res.headers?.get('content-length')
  if (raw == null) return false
  const n = Number(raw)
  return Number.isFinite(n) && n > cap
}

function bodyReader(res: ResponseLike): ChunkReader | null {
  const body = res.body as { getReader?: () => ChunkReader } | null | undefined
  if (!body || typeof body.getReader !== 'function') return null
  try {
    return body.getReader()
  } catch {
    return null
  }
}

/** The byte cap bounds the answer, not the number of chunks that carry it.
 *  `parts` is an array of Uint8Array, and an endpoint that answers with
 *  one-byte chunks can hand the reader millions of them before `total`
 *  crosses the ceiling: 4096 leaves room for the smallest chunks any HTTP
 *  stack in this app produces while keeping the array a fixed small size.
 *  [推断] */
export const MAX_RESPONSE_CHUNKS = 4096

async function collectBytes(reader: ChunkReader, cap: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      const chunk = step.value ?? new Uint8Array(0)
      total += chunk.byteLength
      if (total > cap || parts.length >= MAX_RESPONSE_CHUNKS) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      parts.push(chunk)
    }
  } finally {
    reader.releaseLock?.()
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

/** Null means the ceiling was crossed or there was no body to read. */
export async function readBoundedResponseBytes(
  res: ResponseLike,
  cap: number = MAX_CLOUD_DOWNLOAD_BYTES
): Promise<Uint8Array | null> {
  const limit = byteCap(cap)
  if (declaredBytesOver(res, limit)) return null
  const reader = bodyReader(res)
  if (reader) return collectBytes(reader, limit)
  const whole = await res.arrayBuffer?.()
  if (!whole) return null
  return isWithinByteCap(whole.byteLength, limit) ? new Uint8Array(whole) : null
}

/** `Response.text()` semantics: replacement characters rather than a fatal
 *  decoder, so a broken cloud answer cannot change the error text format. */
export async function readBoundedResponseText(
  res: ResponseLike,
  cap: number = MAX_CLOUD_RESPONSE_BYTES
): Promise<string | null> {
  const limit = byteCap(cap)
  if (declaredBytesOver(res, limit)) return null
  const reader = bodyReader(res)
  if (reader) {
    const bytes = await collectBytes(reader, limit)
    return bytes === null ? null : new TextDecoder('utf-8').decode(bytes)
  }
  const text = (await res.text?.()) ?? ''
  return isWithinByteCap(new TextEncoder().encode(text).byteLength, limit) ? text : null
}

/** JSON answers are parsed from the bounded text when a stream exists, and
 *  from `json()` when the caller supplied a response-like double. */
export async function readBoundedResponseJson(
  res: ResponseLike,
  cap: number = MAX_CLOUD_RESPONSE_BYTES
): Promise<unknown | null> {
  const limit = byteCap(cap)
  if (declaredBytesOver(res, limit)) return null
  const reader = bodyReader(res)
  if (!reader) {
    // The no-stream double has no byte counter of its own. The text sibling
    // measures its fallback after decoding, so measure the parsed answer the
    // same way instead of returning `json()` unchecked: otherwise the only
    // gate on this branch is the declared Content-Length.
    const value = (await res.json?.()) ?? null
    if (value === null) return null
    // A response-like double can hand back any JS value, not just parsed
    // JSON: `JSON.stringify` throws on a BigInt or a cycle. The stream
    // branch already answers null for a body it cannot decode, so this
    // fallback must not turn the same class of bad answer into a reject.
    try {
      return isWithinByteCap(new TextEncoder().encode(JSON.stringify(value)).byteLength, limit)
        ? value
        : null
    } catch {
      return null
    }
  }
  const bytes = await collectBytes(reader, limit)
  if (bytes === null) return null
  // A 200 whose body is an HTML error page, or a stream cut off mid-object,
  // is a bounded but unparseable answer. `boundedUtf8` already answers null
  // for bytes it cannot decode, so the JSON sibling does the same instead of
  // rejecting with a SyntaxError: `createDocumentFromFile` has no catch of
  // its own and would hand that raw text to the import pane's failure line.
  try {
    return JSON.parse(new TextDecoder('utf-8').decode(bytes)) as unknown
  } catch {
    return null
  }
}

/** GET /files/{id} answers 303 to a presigned URL. Only HTTPS, without
 *  embedded credentials, may receive the follow-up request: a `file://` or
 *  `http://` location would turn a download of one document into a read of
 *  another scheme. The host is deliberately not allow-listed — Mendeley has
 *  used more than one CDN host for signed URLs. */
export function isAllowedCloudRedirect(location: string): boolean {
  // Same URL ceiling the renderer and `isSafeExternalUrl` use: a URL
  // constructor on an unbounded string is a main-thread stall before the
  // scheme is even checked.
  if (location.length > MAX_EXTERNAL_URL_LENGTH) return false
  try {
    const u = new URL(location)
    return u.protocol === 'https:' && !u.username && !u.password
  } catch {
    return false
  }
}

/** A page is allowed to carry a little more than the requested `limit`, but
 *  not an arbitrary number of rows: `out.push(...rows)` and the `seen` Set
 *  are both cumulative on the same walk. */
export function pagedPageRowsAllowed(count: number, limit: number): boolean {
  const asked = Number.isFinite(limit) && limit > 0 ? Math.ceil(limit) : 1
  return (
    Number.isFinite(count) && count >= 0 &&
    count <= Math.max(64, asked * MAX_PAGED_PAGE_ROWS_MULTIPLE) &&
    count <= MAX_PAGED_ROWS
  )
}

export function pagedTotalRowsAllowed(count: number, cap: number = MAX_PAGED_ROWS): boolean {
  // `byteCap` normalises an injected *byte* ceiling up to MAX_CORPUS_BYTES.
  // Using it for a row count let any finite injected `cap` (or the default
  // fallback of MAX_LOCAL_TABLE_BYTES) raise the walk's row ceiling to
  // hundreds of millions, so the one rule that should name the maximum for
  // `out.push(...fresh)` was the last one still using the wrong domain.
  const rows = normalizedInjectedRoom(cap, MAX_PAGED_ROWS, MAX_PAGED_ROWS)
  return Number.isFinite(count) && count >= 0 && count <= rows
}

/** One answer out of pdf.js, used by both indexers before their synchronous
 *  join loops. A missing or non-array `items` is not a usable text layer; an
 *  over-ceiling one is refused rather than truncated, because a prefix of a
 *  page's runs would silently describe a corpus the file does not have. */
export function pdfTextRunsAllowed(count: unknown): boolean {
  return Number.isInteger(count) && (count as number) >= 0 &&
    (count as number) <= MAX_PDF_TEXT_RUNS
}
