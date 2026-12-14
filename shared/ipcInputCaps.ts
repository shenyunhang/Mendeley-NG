import { errorDetail } from './errorDetail'

/**
 * Bounds on the payloads the renderer may hand the main process.
 *
 * The IPC layer already has concurrency pools, path trust boundaries and
 * capped result sets: `MAX_HITS`, `MAX_SKIPPED`, `MAX_PICKED_FILES`,
 * `MAX_DIALOG_LABEL`, the paged-cloud budget. A pool limits how many things
 * happen at once, not how many things there are, so an unbounded array or an
 * unbounded string still allocates its whole answer on the main thread before
 * the first lane even opens. These caps sit at that boundary instead.
 *
 * Each limit sits well above what the interface can produce (a whole library
 * is a few thousand papers; the largest legitimate text is a whole-library
 * BibTeX file of several megabytes), so valid actions keep exactly the same
 * answer. Where an answer would be a lie if it were truncated, the rule says
 * "refuse"; where the interface already answers with an overflow count, the
 * rule says "take the prefix and report the rest".
 */

/** A rename template is expanded once per local PDF. It cannot usefully be
 *  longer than a few placeholders, and `pdfNameFor` truncates the result to
 *  150 characters anyway. */
export const MAX_PDF_NAME_TEMPLATE = 500

/** Both search channels scan the whole corpus with the normalised term. A
 *  phrase past this length is not a query a reader can act on, and a huge
 *  pattern string makes every `indexOf` over the corpus expensive. */
export const MAX_SEARCH_QUERY = 500

/** A whole library of local PDFs, with room to grow. */
export const MAX_EXPORT_PLAN_FILES = 20_000
export const MAX_EXPORT_COPIES = 20_000
/** The export writes a handful of fixed data files; this is generous. */
export const MAX_EXPORT_FILES = 64
/** Whole-library BibTeX/RIS/EndNote text is legitimately several megabytes. */
export const MAX_EXPORT_TEXT = 64 * 1024 * 1024
/** One file is bounded above, but 64 such files were not: the leave channel
 *  used to accept a sum of 4 GB of text for one dialog press. Two whole-
 *  library files still fit with an order of magnitude of headroom. */
export const MAX_EXPORT_TOTAL_TEXT = 2 * MAX_EXPORT_TEXT
/** Destination folder and relative names crossing the path boundary. */
export const MAX_EXPORT_PATH_LENGTH = 4096

/** A page can carry dozens of new highlights, not thousands. */
export const MAX_PUSH_HIGHLIGHTS = 200

/** `annotations:save` overwrites the whole table in one stringify. A very
 *  large library with highlights on most pages is still a few thousand rows;
 *  this leaves room for an order of magnitude more before refusing. */
export const MAX_ANNOTATION_ROWS = 20_000

/** One paper's note is local text, not a corpus. `notes:set` rewrites the
 *  whole notes file after splicing this string in. */
export const MAX_NOTE_TEXT = 256 * 1024
/** A document id is a cloud UUID; the path cap is a generous shape bound. */
export const MAX_NOTE_DOC_ID_LENGTH = 4096
/** `notes.json` and `reading.json` are plain `{}` maps keyed by document id.
 *  A key that reaches the object's prototype is not a document at all; the
 *  config boundary already keeps this set out of its writes. */
export const FORBIDDEN_DOC_ID_KEYS = ['__proto__', 'constructor', 'prototype'] as const

/** One row of the whole-table annotation door, described in the same units
 *  the scoped edit door uses. Both doors must agree on what a highlight is;
 *  `shared/annotationEdit.ts` aliases its named caps to these. */
export const MAX_ANNOTATION_ROW_ID_LENGTH = 4096
export const MAX_ANNOTATION_ROW_COLOR = 64
export const MAX_ANNOTATION_ROW_TEXT = 64 * 1024
export const MAX_ANNOTATION_ROW_BOXES = 200

/** Stable ASCII verdict from the save-dialog guard. The renderer recognises
 *  the prefix and turns it into a whole sentence in the reader's language. */
export const EXPORT_TEXT_TOO_LARGE = 'export text too long'

/** One dropped PDF is read whole into memory before it is uploaded and
 *  copied next to the library. Journal papers are megabytes; a scanned
 *  volume can be gigabytes. Holding that buffer three times over in
 *  a three-lane pool is what turns one oversized drop into a frozen window,
 *  so the renderer checks the size before the read and the main process
 *  checks the bytes it actually received. */
export const MAX_IMPORT_PDF_BYTES = 256 * 1024 * 1024
/** Stable ASCII verdict from the main-process guard. The renderer turns it
 *  into a sentence in the reader's language instead of showing a raw error. */
export const IMPORT_PDF_TOO_LARGE = 'pdf too large'

/** A whole-library citation list is the largest legitimate clipboard write. */
export const MAX_CLIPBOARD_TEXT = MAX_EXPORT_TEXT

/** Same diagnostic sample convention as the indexers and the annotation
 *  start-up pass: show a few failed copies, report the real total. */
export const MAX_LEAVE_FAILED_SAMPLE = 30

/** Shape-and-length check for strings crossing IPC. Empty is allowed because
 *  an empty query and an empty template are both real inputs handled by
 *  their callers; a bound on *size* is not a bound on meaning. */
export function isWithinLength(value: unknown, cap: number): boolean {
  return typeof value === 'string' && value.length <= cap
}

/** One number decides both the pre-read check on `File.size` and the
 *  post-read check on `ArrayBuffer.byteLength`. A missing or non-numeric
 *  size is not a reason to refuse a file: the post-read check still owns
 *  the boundary, so this rule is only used where a size is supplied. */
export function isImportPdfSizeAllowed(
  size: unknown,
  cap: number = MAX_IMPORT_PDF_BYTES
): boolean {
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 && size <= cap
}

/** The main-process guard's verdict, recognised at the import pool so the
 *  reader sees the same sentence as a file skipped before the read. */
export function isImportPdfTooLargeError(error: unknown): boolean {
  // ipcRenderer wraps a rejected handler's message in its own prefix, so
  // the ASCII verdict has to be found, not compared byte-for-byte. A wrapped
  // `{ error: { error: ... } }` reaches the same answer as the classifier.
  return errorDetail(error).includes(IMPORT_PDF_TOO_LARGE)
}

/** Document ids cross three local write doors (`reading:set`,
 *  `annotations:rowsFor`, `notes:set`) and end up as keys in `{}` JSON maps.
 *  A shape bound alone leaves a prototype-mutating key legitimate, so this
 *  one rule owns all of them. */
export function isDocIdAllowed(value: unknown, cap: number = MAX_NOTE_DOC_ID_LENGTH): boolean {
  return (
    isWithinLength(value, cap) &&
    !FORBIDDEN_DOC_ID_KEYS.includes(value as (typeof FORBIDDEN_DOC_ID_KEYS)[number])
  )
}

/** The whole-table door accepts the same row the scoped edit door accepts.
 *  Absent optional fields stay absent (`{}` is still a valid sparse row, and
 *  the store's shape assertion owns the rest); only the strings and arrays
 *  that could make one `JSON.stringify` unbounded are bounded here. */
export function isAnnotationRowAllowed(row: unknown): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const a = row as Record<string, unknown>
  const texts: [string, number][] = [
    ['id', MAX_ANNOTATION_ROW_ID_LENGTH],
    ['docId', MAX_ANNOTATION_ROW_ID_LENGTH],
    ['type', MAX_ANNOTATION_ROW_COLOR],
    ['color', MAX_ANNOTATION_ROW_COLOR],
    ['created', MAX_ANNOTATION_ROW_ID_LENGTH],
    ['remoteId', MAX_ANNOTATION_ROW_ID_LENGTH],
    ['text', MAX_ANNOTATION_ROW_TEXT],
    ['note', MAX_NOTE_TEXT]
  ]
  for (const [key, cap] of texts) {
    if (a[key] !== undefined && !isWithinLength(a[key], cap)) return false
  }
  for (const key of ['rects', 'pos']) {
    const boxes = a[key]
    if (boxes !== undefined && (!Array.isArray(boxes) || boxes.length > MAX_ANNOTATION_ROW_BOXES)) return false
  }
  if (a.page !== undefined && !(typeof a.page === 'number' && Number.isFinite(a.page))) return false
  return true
}

/** Two whole-table write doors share these shape-and-size rules. Refuse
 *  rather than truncate: a truncated annotation table would silently delete
 *  the reader's highlights, and a truncated note would silently delete the
 *  end of what they wrote. Counting rows alone still let 20,000 rows of
 *  unbounded prose into one stringify on the main thread. */
export function isAnnotationTableAllowed(
  items: unknown,
  cap: number = MAX_ANNOTATION_ROWS
): boolean {
  if (!Array.isArray(items)) return false
  const room = Number.isFinite(cap) && cap > 0 ? Math.max(1, Math.floor(cap)) : MAX_ANNOTATION_ROWS
  return items.length <= room && items.every(isAnnotationRowAllowed)
}

export function isNoteInputAllowed(
  docId: unknown,
  text: unknown,
  textCap: number = MAX_NOTE_TEXT
): boolean {
  if (!isDocIdAllowed(docId)) return false
  const room = Number.isFinite(textCap) && textCap > 0 ? Math.floor(textCap) : MAX_NOTE_TEXT
  return isWithinLength(text, room)
}

/** The save-dialog guard's verdict, recognised at the export calls so the
 *  reader sees the same sentence whichever format exceeded the bound. */
export function isExportTextTooLargeError(error: unknown): boolean {
  return errorDetail(error).includes(EXPORT_TEXT_TOO_LARGE)
}

/** One bounded prefix in dialog order plus the honest count of the rest,
 *  exactly like `limitPickedFilePaths`. */
export interface LimitedExportPlan {
  files: string[]
  overflow: number
}

export function limitExportPlanFiles(
  files: readonly string[],
  cap: number = MAX_EXPORT_PLAN_FILES
): LimitedExportPlan {
  const room = Number.isFinite(cap) && cap > 0 ? Math.max(1, Math.floor(cap)) : MAX_EXPORT_PLAN_FILES
  return { files: files.slice(0, room), overflow: Math.max(0, files.length - room) }
}

/** The push caller pairs each returned cloud id by index with the local
 *  highlight that produced it, so a truncated batch would silently pair the
 *  wrong ids. Refuse the whole batch instead. The numeric fields go straight
 *  into a cloud request body, so they must be finite numbers. */
export function isValidHighlightBatch(items: unknown, cap: number = MAX_PUSH_HIGHLIGHTS): boolean {
  if (!Array.isArray(items)) return false
  const room = Number.isFinite(cap) && cap > 0 ? Math.max(1, Math.floor(cap)) : MAX_PUSH_HIGHLIGHTS
  if (items.length > room) return false
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return false
    const h = it as Record<string, unknown>
    if (!finite(h.page) || !finite(h.x) || !finite(h.y) || !finite(h.w) || !finite(h.h)) return false
  }
  return true
}

/** The export payload is one folder, a few data files and a plan of copies.
 *  Refuse the whole run rather than writing a prefix of somebody's "take
 *  everything with me" folder without telling them. */
export function isWithinExportPayloadCaps(
  dir: unknown,
  files: unknown,
  copies: unknown,
  totalTextCap: number = MAX_EXPORT_TOTAL_TEXT
): boolean {
  if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return false
  if (!Array.isArray(files) || files.length > MAX_EXPORT_FILES) return false
  if (!Array.isArray(copies) || copies.length > MAX_EXPORT_COPIES) return false
  const room = Number.isFinite(totalTextCap) && totalTextCap > 0
    ? Math.floor(totalTextCap)
    : MAX_EXPORT_TOTAL_TEXT
  let totalText = 0
  for (const f of files) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false
    const row = f as Record<string, unknown>
    if (!isWithinLength(row.name, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.text, MAX_EXPORT_TEXT)) return false
    totalText += (row.text as string).length
    if (totalText > room) return false
  }
  for (const c of copies) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false
    const row = c as Record<string, unknown>
    if (!isWithinLength(row.from, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.to, MAX_EXPORT_PATH_LENGTH)) return false
  }
  return true
}
