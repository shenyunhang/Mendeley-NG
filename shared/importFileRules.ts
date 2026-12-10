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
  const room = Number.isFinite(cap) && cap > 0 ? Math.max(1, Math.floor(cap)) : MAX_PICKED_FILES
  return { paths: paths.slice(0, room), overflow: Math.max(0, paths.length - room) }
}

export function isPdfImportFileName(name: string): boolean {
  return /\.pdf$/i.test(name)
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
