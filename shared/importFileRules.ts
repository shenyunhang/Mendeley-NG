/**
 * How a file chosen in the import dialog travels across the IPC boundary.
 *
 * Bibliography formats are UTF-8 text and go to the preview, where a reader
 * can untick duplicates before anything is created. A PDF is the paper
 * itself: its bytes have to reach create-from-file untouched, and its
 * metadata is read by the server rather than by the renderer. One dialog can
 * return both kinds, so the split is a rule of its own rather than a branch
 * buried in a button handler.
 */

import { normalizedInjectedRoom } from './workQueueCeiling'

/** One file returned by the open dialog. Exactly one payload is present;
 *  which one is decided by the file name in the main process. */
export interface PickedImportFile {
  name: string
  text?: string
  bytes?: ArrayBuffer
}

export interface PickedImportPdf {
  name: string
  bytes: ArrayBuffer
}

/**
 * What one dialog returns. `skipped` are the basenames that disappeared or
 * could not be read while the picker was open. Dropping them silently used to
 * make "I picked ten files" turn into eight imported papers with no explanation;
 * the names travel as an answer rather than as an error so the readable ones
 * still import and the reader can tell exactly which ones to retry.
 */
export interface PickedImportFiles {
  files: PickedImportFile[]
  skipped: string[]
  /** How many of the chosen files were left for a second dialog. */
  overflow: number
}

/** One dialog is allowed to select a whole folder, and one folder can hold
 *  thousands of PDFs. Three read lanes bound concurrency but not the payload:
 *  every buffer crosses IPC and sits in the renderer before the first upload
 *  starts, so an unbounded selection is a memory and window-freeze risk rather
 *  than just a slow import. Take a bounded prefix in dialog order and answer
 *  with the count of the rest, so the reader gets one honest sentence and a
 *  clear next action instead of a silent, truncated import. */
export const MAX_PICKED_FILES = 200

export interface LimitedPickedPaths {
  paths: string[]
  overflow: number
}

export function limitPickedFilePaths(
  paths: readonly string[],
  cap: number = MAX_PICKED_FILES
): LimitedPickedPaths {
  const room = normalizedInjectedRoom(cap, MAX_PICKED_FILES, MAX_PICKED_FILES)
  return { paths: paths.slice(0, room), overflow: Math.max(0, paths.length - room) }
}

export function isPdfImportFileName(name: string): boolean {
  return /\.pdf$/i.test(name)
}

/** The picker's count cap says nothing about the size of the payload. Three
 *  read lanes bound concurrency, but every buffer crosses IPC and sits in the
 *  renderer before the first upload starts: two hundred large PDFs would put
 *  tens of gigabytes into the main process and then into the window. The
 *  post-IPC import guard (`MAX_IMPORT_PDF_BYTES`) is too late for that, so the
 *  picker stats each path before reading and keeps a budget shared by all
 *  lanes. Files that do not fit are named in `skipped`, exactly like files
 *  that disappeared while the dialog was open, so the reader can retry them
 *  in a smaller selection. */
export const MAX_PICKED_PDF_BYTES = 256 * 1024 * 1024
export const MAX_PICKED_TEXT_BYTES = 16 * 1024 * 1024
export const MAX_PICKED_TOTAL_BYTES = 512 * 1024 * 1024

/** The byte ceilings bound the *read*, not what the parser allocates. A legal
 *  16 MiB RIS/BibTeX/EndNote text can carry millions of lines or `<record>`
 *  nodes, and all three readers run synchronously in the renderer. One entry
 *  ceiling for the three of them, far above a real reference export. [推断] */
export const MAX_IMPORT_TEXT_ENTRIES = 20_000

/** One BibTeX record with unbalanced braces used to walk to the end of the
 *  file, so 20,000 such headers could each re-scan a 16 MiB text. The body
 *  ceiling keeps a broken record local: a real exported entry is a few KB,
 *  and the reader is synchronous in the renderer. [推断] */
export const MAX_IMPORT_RECORD_CHARS = 256 * 1024

export function pickedFileByteCap(name: string): number {
  return isPdfImportFileName(name) ? MAX_PICKED_PDF_BYTES : MAX_PICKED_TEXT_BYTES
}

export type PickedSizeVerdict = 'ok' | 'too-large' | 'over-budget' | 'unknown-size'

/** Decide before the read. A missing or non-finite stat is not a refusal: the
 *  existing read guard owns unreadable files and reports them in `skipped`. */
export function pickedSizeVerdict(
  size: unknown,
  used: number,
  cap: number = MAX_PICKED_PDF_BYTES,
  total: number = MAX_PICKED_TOTAL_BYTES
): PickedSizeVerdict {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return 'unknown-size'
  // The injected room is a *test* seam, not a second product limit: a finite
  // but absurd value must not raise the named byte ceilings that bound the
  // read. The used counter is owned by the caller and already bounded by the
  // files it has accepted, so it needs no reinjection here.
  const fileRoom = normalizedInjectedRoom(cap, MAX_PICKED_PDF_BYTES, MAX_PICKED_PDF_BYTES)
  const totalRoom = normalizedInjectedRoom(total, MAX_PICKED_TOTAL_BYTES, MAX_PICKED_TOTAL_BYTES)
  if (size > fileRoom) return 'too-large'
  if (used + size > totalRoom) return 'over-budget'
  return 'ok'
}

export function splitPickedImportFiles(files: PickedImportFile[]): {
  pdfs: PickedImportPdf[]
  bibliographies: PickedImportFile[]
} {
  const pdfs: PickedImportPdf[] = []
  const bibliographies: PickedImportFile[] = []
  for (const file of files) {
    // An empty ArrayBuffer is still an object, so this is a shape test rather
    // than a size test: a zero-byte PDF must reach the upload and be reported
    // there, not be quietly treated as an empty bibliography file.
    if (file.bytes) pdfs.push({ name: file.name, bytes: file.bytes })
    else bibliographies.push(file)
  }
  return { pdfs, bibliographies }
}
