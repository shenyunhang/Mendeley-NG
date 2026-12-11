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
/** Destination folder and relative names crossing the path boundary. */
export const MAX_EXPORT_PATH_LENGTH = 4096

/** A page can carry dozens of new highlights, not thousands. */
export const MAX_PUSH_HIGHLIGHTS = 200

/** Same diagnostic sample convention as the indexers and the annotation
 *  start-up pass: show a few failed copies, report the real total. */
export const MAX_LEAVE_FAILED_SAMPLE = 30

/** Shape-and-length check for strings crossing IPC. Empty is allowed because
 *  an empty query and an empty template are both real inputs handled by
 *  their callers; a bound on *size* is not a bound on meaning. */
export function isWithinLength(value: unknown, cap: number): boolean {
  return typeof value === 'string' && value.length <= cap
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
  copies: unknown
): boolean {
  if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return false
  if (!Array.isArray(files) || files.length > MAX_EXPORT_FILES) return false
  if (!Array.isArray(copies) || copies.length > MAX_EXPORT_COPIES) return false
  for (const f of files) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false
    const row = f as Record<string, unknown>
    if (!isWithinLength(row.name, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.text, MAX_EXPORT_TEXT)) return false
  }
  for (const c of copies) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false
    const row = c as Record<string, unknown>
    if (!isWithinLength(row.from, MAX_EXPORT_PATH_LENGTH)) return false
    if (!isWithinLength(row.to, MAX_EXPORT_PATH_LENGTH)) return false
  }
  return true
}
