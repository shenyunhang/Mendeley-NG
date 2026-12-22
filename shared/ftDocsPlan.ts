/**
 * Which papers a full-text status or build is about.
 *
 * The synchronous `ftDocs()` and the off-main-thread `ftDocsAsync()` read the
 * same library through different doors, but they must describe the same set
 * of papers: an index built over one set and a status bar reporting another
 * is the kind of disagreement that looks like a broken index and is not.
 * `MENDELEY_FT_LIMIT` exists so one run can exercise indexing without opening
 * every local PDF; with a positive ceiling only papers with a file qualify.
 *
 * The plain `limit <= 0` test is deliberate: it is byte-for-byte the old
 * expression in `ftDocs()`, including its answer for a non-numeric env var.
 * The caller owns `Number(...)` and the read; nothing here knows Electron,
 * the file system or the clock.
 *
 * Pure: fixed arrays in, one answer out, no mutation of the snapshot.
 */
import type { Doc } from './types'

export function ftDocsPlan(all: Doc[], limit: number): Doc[] {
  if (limit <= 0) return all
  return all.filter((d) => d.localPdf).slice(0, limit)
}
