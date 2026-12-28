import { errorDetail } from './errorDetail'
import { normalizedInjectedRoom } from './workQueueCeiling'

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

/** The one-line dialog's answer: a saved view name, a saved search name, a
 *  folder name or a rename template. All four end up in config.json and are
 *  rendered in the sidebar, in menu tooltips and in tooltips on every
 *  keystroke; an unbounded paste stayed in React state and was written whole.
 *  The same 500-character shape as a search phrase, one order of magnitude
 *  above any name a reader can act on. */
export const MAX_DIALOG_TEXT = 500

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
/** One whole-table write stringifies every row in one call. The per-row caps
 *  above still accepted 20,000 rows of a 64 KB highlight plus a 256 KB note:
 *  counting rows never bounded the stringify. Two whole-library BibTeX files
 *  fit with an order of magnitude of headroom, and a real table of a few
 *  thousand short marks is only a few megabytes. The scoped sync door reads
 *  the same number so an answer cannot be refused by one door and accepted by
 *  the other. */
export const MAX_ANNOTATION_TOTAL_TEXT = MAX_EXPORT_TOTAL_TEXT

/** A cloud id is a UUID; the config boundary already uses this same number
 *  for saved paper ids. One shape owns both, so a value that is legal in a
 *  saved view can never be refused by the channel that acts on it. */
export const MAX_CLOUD_ID_LENGTH = 200
/** `filehash` is a hex digest that rides along with every pushed highlight. */
export const MAX_FILE_HASH_LENGTH = 512
/** A pasted DOI or arXiv id, not a prose query. */
export const MAX_IDENTIFIER_LENGTH = MAX_SEARCH_QUERY
/** Fifty batches' worth of ordinary DOIs (200 lookups per batch, ~30 chars
 *  each). The "add by identifier" box takes a migration-sized paste and
 *  keeps the unprocessed tail in view, but the textarea still needs a
 *  ceiling: without one, a whole reference file stays in React state,
 *  `split(/\n/)` builds tens of thousands of strings on the next press and
 *  every batch re-joins the remainder into a multi-megabyte value. This is
 *  the renderer's own input cap; each individual query is bounded by
 *  MAX_IDENTIFIER_LENGTH at the IPC door. */
export const MAX_ID_PASTE_TEXT = 256 * 1024
/** The two values copied out of the registration page. Both are short tokens;
 *  the guide's inputs use the same cap so a whole pasted web page cannot be
 *  sent to the authorization window. */
export const MAX_CLOUD_CREDENTIAL_LENGTH = 500
/** An address handed to the OS shell. Legitimate catalogue links are short. */
export const MAX_EXTERNAL_URL_LENGTH = 4096

/** A cloud PATCH body is a handful of fields. These caps bound the walk that
 *  decides whether it is safe to put in a request body and merge into the
 *  twelve-megabyte library: an unbounded body is an unbounded stringify on
 *  the main thread after the network answers. */
export const MAX_CLOUD_BODY_KEYS = 128
export const MAX_CLOUD_BODY_STRING = MAX_NOTE_TEXT
export const MAX_CLOUD_BODY_ARRAY = 1024
export const MAX_CLOUD_BODY_DEPTH = 8
export const MAX_CLOUD_BODY_NODES = 20_000
/** Per-field caps never bounded the body as a whole: a root with 128 keys of
 *  256 KB each is one node, yet `patchedRow` stringifies and merges 32 MB of
 *  it on the main thread. Sum every string the walk already visits and use
 *  the same budget the export and annotation whole-table doors read. */
export const MAX_CLOUD_BODY_TOTAL_TEXT = MAX_EXPORT_TOTAL_TEXT
/** Stable ASCII verdict from the IPC cloud doors. The renderer's failure
 *  classifier turns it into a short sentence in the reader's language. */
export const CLOUD_INPUT_REFUSED = 'cloud input refused'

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteCoordinate(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A box is a flat finite coordinate record: the four rect values in PDF
 *  space, plus a page for `pos` boxes (`rectToPos` in `src/lib/pdfgeom.ts`).
 *  No other key belongs in a box, so refusing one also bounds the number of
 *  keys — an arbitrary extra key could carry an arbitrary string. */
const ANNOTATION_BOX_KEYS = ['x', 'y', 'w', 'h', 'page']

/** One box rule for both annotation doors. `isAnnotationRowAllowed` used to
 *  bound only the *number* of boxes, so 200 arbitrary objects (or 200
 *  unbounded strings) still went into one main-thread `JSON.stringify` and
 *  then into `assertAnnotationRaw`, which only checks that rows are objects.
 *  The scoped edit door already had this rule; the whole-table door now reads
 *  the same one instead of keeping a second, weaker copy. */
export function annotationBoxesAllowed(
  boxes: unknown,
  cap: number = MAX_ANNOTATION_ROW_BOXES
): boolean {
  if (!Array.isArray(boxes) || boxes.length > cap) return false
  for (const b of boxes) {
    if (!isPlainObject(b)) return false
    for (const key of Object.keys(b)) {
      if (!ANNOTATION_BOX_KEYS.includes(key) || !isFiniteCoordinate(b[key])) return false
    }
  }
  return true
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
 *  one rule owns all of them. The values have their own rules at the write
 *  doors: `normalizeReadingPage` for the page in `reading.json`,
 *  `isNoteInputAllowed` for the note text, and the annotation row bound. */
export function isDocIdAllowed(value: unknown, cap: number = MAX_NOTE_DOC_ID_LENGTH): boolean {
  return (
    isWithinLength(value, cap) &&
    !FORBIDDEN_DOC_ID_KEYS.includes(value as (typeof FORBIDDEN_DOC_ID_KEYS)[number])
  )
}

/** The string fields one row contributes to a whole-table `JSON.stringify`,
 *  with the cap each one is checked against. Both the row door and the total
 *  budget walk this list, so the sum cannot cover a different set of fields
 *  than the individual checks do. */
const ANNOTATION_ROW_TEXT_CAPS: readonly (readonly [string, number])[] = [
  ['id', MAX_ANNOTATION_ROW_ID_LENGTH],
  ['docId', MAX_ANNOTATION_ROW_ID_LENGTH],
  ['type', MAX_ANNOTATION_ROW_COLOR],
  ['color', MAX_ANNOTATION_ROW_COLOR],
  ['created', MAX_ANNOTATION_ROW_ID_LENGTH],
  ['remoteId', MAX_ANNOTATION_ROW_ID_LENGTH],
  ['text', MAX_ANNOTATION_ROW_TEXT],
  ['note', MAX_NOTE_TEXT]
]

/** Every key `Annotation` (shared/types.ts) can carry. The text caps below
 *  name the eight strings, `page` is the finite-number field and `rects` /
 *  `pos` are the two box lists. Per-field caps and the whole-table text sum
 *  only walk these names, so refusing any other key also bounds the number
 *  of keys: an extra key could carry an arbitrary string into the very
 *  `JSON.stringify` those budgets exist to bound. `annotationBoxesAllowed`
 *  and `isValidHighlightBatch` already use the same "no other key" rule. */
export const ANNOTATION_ROW_KEYS: readonly string[] = [
  'id', 'docId', 'type', 'color', 'created', 'remoteId', 'text', 'note',
  'page', 'rects', 'pos'
]

/** Shared by the two local annotation write doors: the whole-table save and
 *  the scoped edit, whose `add` branch appends the raw object it received. */
export function annotationRowKeysAllowed(row: Record<string, unknown>): boolean {
  for (const key of Object.keys(row)) {
    if (!ANNOTATION_ROW_KEYS.includes(key)) return false
  }
  return true
}

/** The whole-table door accepts the same row the scoped edit door accepts.
 *  Absent optional fields stay absent (`{}` is still a valid sparse row, and
 *  the store's shape assertion owns the rest); only the strings and arrays
 *  that could make one `JSON.stringify` unbounded are bounded here. */
export function isAnnotationRowAllowed(row: unknown): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const a = row as Record<string, unknown>
  if (!annotationRowKeysAllowed(a)) return false
  for (const [key, cap] of ANNOTATION_ROW_TEXT_CAPS) {
    if (a[key] !== undefined && !isWithinLength(a[key], cap)) return false
  }
  for (const key of ['rects', 'pos']) {
    const boxes = a[key]
    if (boxes !== undefined && !annotationBoxesAllowed(boxes)) return false
  }
  // `remoteId` is not a local id: the renderer later hands it to
  // `annotations:deleteRemote`, whose `isCloudIdAllowed` refuses a
  // path-shaped or over-long value. The sync intent's `uploaded` rows and
  // the cloud POST answers already name that domain before they write the
  // field; the whole-table save was the last write door that only bounded
  // its length, so a row accepted here could never be deleted remotely.
  if (a.remoteId !== undefined && !isCloudIdAllowed(a.remoteId)) return false
  if (a.page !== undefined && !(typeof a.page === 'number' && Number.isFinite(a.page))) return false
  return true
}

/** Two whole-table write doors share these shape-and-size rules. Refuse
 *  rather than truncate: a truncated annotation table would silently delete
 *  the reader's highlights, and a truncated note would silently delete the
 *  end of what they wrote. Counting rows alone still let 20,000 rows of
 *  individually bounded prose into one unbounded stringify on the main
 *  thread, so the walk also sums the very fields the row door bounds. */
export function isAnnotationTableAllowed(
  items: unknown,
  cap: number = MAX_ANNOTATION_ROWS,
  totalTextCap: number = MAX_ANNOTATION_TOTAL_TEXT
): boolean {
  if (!Array.isArray(items)) return false
  const room = normalizedInjectedRoom(cap, MAX_ANNOTATION_ROWS, MAX_ANNOTATION_ROWS)
  if (items.length > room) return false
  const textRoom = normalizedInjectedRoom(
    totalTextCap, MAX_ANNOTATION_TOTAL_TEXT, MAX_ANNOTATION_TOTAL_TEXT
  )
  let totalText = 0
  for (const row of items) {
    if (!isAnnotationRowAllowed(row)) return false
    const a = row as Record<string, unknown>
    for (const [key] of ANNOTATION_ROW_TEXT_CAPS) {
      const value = a[key]
      if (typeof value === 'string') totalText += value.length
    }
    if (totalText > textRoom) return false
  }
  return true
}

export function isNoteInputAllowed(
  docId: unknown,
  text: unknown,
  textCap: number = MAX_NOTE_TEXT
): boolean {
  if (!isDocIdAllowed(docId)) return false
  // An injected cap is an allocation bound, not a product limit: the other
  // injected rooms clamp to their named maximum so a finite 1e9 cannot turn
  // the door into a no-op. Keep the caller's `> 0` meaning with min = 1.
  const room = normalizedInjectedRoom(textCap, MAX_NOTE_TEXT, MAX_NOTE_TEXT, 1)
  return isWithinLength(text, room)
}

/** A cloud id is a UUID-shaped path segment. `mendeley.ts` concatenates it
 *  straight into `/documents/`, `/folders/`, `/trash/` and `/files/` paths,
 *  so `..`, `/`, `?` and `#` would let one IPC argument address a different
 *  endpoint or inject a query string; a leading dot is refused for the same
 *  reason. No legitimate id uses those characters;
 *  `encodeURIComponent` on every one of the nine call sites would be a
 *  larger change with the same answer for real ids. */
const CLOUD_ID_SHAPE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

/** Every cloud channel takes one document/annotation/folder id. Empty is not
 *  an id a channel can act on, and the prototype keys are refused for the
 *  same reason the local JSON maps refuse them. */
export function isCloudIdAllowed(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    isDocIdAllowed(value, MAX_CLOUD_ID_LENGTH) &&
    CLOUD_ID_SHAPE.test(value)
  )
}

/** `annotations:fileHash` answers `string | null`, and the push channel only
 *  runs when that answer is non-empty. Absent stays legal at the boundary. */
export function isFileHashAllowed(value: unknown): boolean {
  return value === null || value === undefined || isWithinLength(value, MAX_FILE_HASH_LENGTH)
}

/** `doc:importPdf` receives the identifiers the renderer guessed from the
 *  file name. They go into a cloud PATCH and then into `library.json`, so an
 *  unbounded string here inflates the whole-library atomic write. The handler
 *  reads only `doi` and `arxiv`; extra keys used to cross the structured-clone
 *  boundary for no reason, and every sibling object door in this file bounds
 *  its key set before looking at values. */
export function isIdentifierPairAllowed(ids: unknown): boolean {
  if (ids === null || ids === undefined) return true
  if (!ids || typeof ids !== 'object' || Array.isArray(ids)) return false
  const p = ids as Record<string, unknown>
  const keys = Object.keys(p)
  if (keys.length > 2 || !keys.every((k) => k === 'doi' || k === 'arxiv')) return false
  return isWithinLengthAllowingAbsent(p.doi) && isWithinLengthAllowingAbsent(p.arxiv)
}

function isWithinLengthAllowingAbsent(value: unknown): boolean {
  return value === undefined || isWithinLength(value, MAX_IDENTIFIER_LENGTH)
}

export function isCloudCredentialAllowed(clientId: unknown, clientSecret: unknown): boolean {
  return (
    isWithinLength(clientId, MAX_CLOUD_CREDENTIAL_LENGTH) &&
    isWithinLength(clientSecret, MAX_CLOUD_CREDENTIAL_LENGTH)
  )
}

/**
 * A PATCH body is walked with a node budget instead of stringified: measuring
 * its size by building the string is exactly the main-thread cost the door
 * exists to avoid. Flat objects, small arrays, strings, finite numbers,
 * booleans and null are the shapes a metadata editor can produce. Keys that
 * reach a prototype are refused because `patchedRow` merges the reply into a
 * cached row with a spread.
 */
export function isCloudPatchAllowed(
  body: unknown,
  totalTextCap: number = MAX_CLOUD_BODY_TOTAL_TEXT
): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const textRoom = normalizedInjectedRoom(
    totalTextCap, MAX_CLOUD_BODY_TOTAL_TEXT, MAX_CLOUD_BODY_TOTAL_TEXT
  )
  let nodes = 0
  let totalText = 0
  const walk = (value: unknown, depth: number): boolean => {
    if (value === null || value === undefined) return true
    if (typeof value === 'string') {
      if (value.length > MAX_CLOUD_BODY_STRING) return false
      totalText += value.length
      return totalText <= textRoom
    }
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'boolean') return true
    if (typeof value !== 'object') return false
    if (++nodes > MAX_CLOUD_BODY_NODES || depth > MAX_CLOUD_BODY_DEPTH) return false
    if (Array.isArray(value)) {
      if (value.length > MAX_CLOUD_BODY_ARRAY) return false
      return value.every((item) => walk(item, depth + 1))
    }
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length > MAX_CLOUD_BODY_KEYS) return false
    for (const key of keys) {
      if (!isWithinLength(key, MAX_CLOUD_ID_LENGTH)) return false
      if (FORBIDDEN_DOC_ID_KEYS.includes(key as (typeof FORBIDDEN_DOC_ID_KEYS)[number])) return false
      if (!walk((value as Record<string, unknown>)[key], depth + 1)) return false
    }
    return true
  }
  return walk(body, 0)
}

/** `folder:create` bounds the name with the search-query length, but a folder
 *  rename goes through the generic PATCH door whose single-string cap is the
 *  256 KiB note budget. The two handlers write the same `Folder.name` into
 *  library.json, so the same value has to be legal (or refused) in both.
 *  `parent_id`-only patches carry no name and stay untouched. */
export function isFolderPatchAllowed(body: unknown): boolean {
  if (!isCloudPatchAllowed(body)) return false
  const name = (body as { name?: unknown }).name
  return name === undefined || isWithinLength(name, MAX_SEARCH_QUERY)
}

/** One document or folder answer is merged into library.json and handed back
 *  over IPC. `request()` bounds its bytes and parses the JSON, but not the
 *  shape of the object: `patchedRow`, `draft.addDoc` and `applyFolderAnswer`
 *  spread it into the twelve-megabyte table before its next stringify. The
 *  PATCH body door already owns the walk for keys, array lengths, single
 *  strings and finite numbers, so the answer side reads that same walk with
 *  the total-text room of a single library row rather than a whole export.
 *  [推断] No telemetry behind the room: a real row is a few kilobytes. */
export const MAX_CLOUD_ANSWER_TOTAL_TEXT = MAX_NOTE_TEXT
export function isCloudAnswerAllowed(answer: unknown): boolean {
  return isCloudPatchAllowed(answer, MAX_CLOUD_ANSWER_TOTAL_TEXT)
}

/** One verdict for every door. The ASCII marker is deliberately not a network
 *  or a file error: `describeActionFailure` then answers with the ordinary
 *  "try again in a moment" sentence in whichever language the reader picked. */
export function assertCloudInput(allowed: boolean): void {
  if (!allowed) throw new Error(CLOUD_INPUT_REFUSED)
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
  const room = normalizedInjectedRoom(cap, MAX_EXPORT_PLAN_FILES, MAX_EXPORT_PLAN_FILES)
  return { files: files.slice(0, room), overflow: Math.max(0, files.length - room) }
}

/** The push caller pairs each returned cloud id by index with the local
 *  highlight that produced it, so a truncated batch would silently pair the
 *  wrong ids. Refuse the whole batch instead. The numeric fields go straight
 *  into a cloud request body, so they must be finite numbers. */
export function isValidHighlightBatch(items: unknown, cap: number = MAX_PUSH_HIGHLIGHTS): boolean {
  if (!Array.isArray(items)) return false
  const room = normalizedInjectedRoom(cap, MAX_PUSH_HIGHLIGHTS, MAX_PUSH_HIGHLIGHTS)
  if (items.length > room) return false
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return false
    const h = it as Record<string, unknown>
    // A highlight is the same flat coordinate record `annotationBoxesAllowed`
    // names. Counting entries and five numbers still let each of 200 entries
    // carry an arbitrary extra key with an arbitrary string, held by the
    // three-lane push pool until every network round trip settles.
    const keys = Object.keys(h)
    if (keys.length !== ANNOTATION_BOX_KEYS.length) return false
    for (const key of keys) {
      if (!ANNOTATION_BOX_KEYS.includes(key) || !isFiniteCoordinate(h[key])) return false
    }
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
  const room = normalizedInjectedRoom(
    totalTextCap, MAX_EXPORT_TOTAL_TEXT, MAX_EXPORT_TOTAL_TEXT
  )
  let totalText = 0
  for (const f of files) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false
    const row = f as Record<string, unknown>
    // Every sibling object door in this file bounds its key set before
    // looking at values. These rows only ever carry two named fields, so
    // extra keys are pure structured-clone and queue-wait residency.
    const keys = Object.keys(row)
    if (keys.length > 2 || !keys.every((k) => k === 'name' || k === 'text')) return false
    if (!isWithinLength(row.name, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.text, MAX_EXPORT_TEXT)) return false
    totalText += (row.text as string).length
    if (totalText > room) return false
  }
  for (const c of copies) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false
    const row = c as Record<string, unknown>
    const keys = Object.keys(row)
    if (keys.length > 2 || !keys.every((k) => k === 'from' || k === 'to')) return false
    if (!isWithinLength(row.from, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.to, MAX_EXPORT_PATH_LENGTH)) return false
  }
  return true
}
