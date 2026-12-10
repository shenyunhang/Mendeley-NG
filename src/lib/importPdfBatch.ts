/**
 * A pile of dropped PDFs is a batch, not a queue.
 *
 * One PDF at a time meant one cloud create-and-upload per round trip end to
 * end, plus one `setLib` and one progress `setState` per file at the App root
 * — each of those re-renders the whole window over the entire library. This
 * module holds the facts that let the renderer use the same bounded shape as
 * the batch download: a small pool, a capped number of progress pings, one
 * library append every few papers, and an in-order report of what landed.
 *
 * File names are reader data, not interface words. They travel as placeholder
 * values so the sentence around them stays a whole dictionary key.
 */
import type { Doc } from '../../shared/types'

/** Three uploads in flight: enough to hide the network latency of a pile of
 *  papers, small enough that one reader cannot flood the create endpoint or
 *  hold three pdf.js parses and three whole PDFs in memory at once. */
export const IMPORT_PDF_LANES = 3

/** A library append re-renders the whole window. New papers should still show
 *  up while a long batch runs, so flush the accumulated rows in small groups
 *  rather than once at the very end or once per file. */
export const IMPORT_PDF_FLUSH_EVERY = 8

/** How many file names a banner spells before falling back to a count. */
export const IMPORT_NAMES_SHOWN = 3

export interface ImportPdfAnswer {
  name: string
  /** The document the cloud created, or nothing if this file failed. */
  doc?: Doc
  /** The original failure, kept for the console and the failure classifier. */
  error?: unknown
}

export interface ImportPdfSummary {
  docs: Doc[]
  failed: string[]
  firstError: unknown
}

/** Answers arrive in input order even though they finished out of order, so
 *  the counts, the failure list and the first error describe the same prefix
 *  of the batch. A failure is an answer, not a rejection: one unreadable PDF
 *  must not stop the rest of the pile from being imported. */
export function summarizeImportAnswers(
  answers: readonly ImportPdfAnswer[]
): ImportPdfSummary {
  const docs: Doc[] = []
  const failed: string[] = []
  let firstError: unknown = null
  for (const answer of answers) {
    if (answer.doc) {
      docs.push(answer.doc)
    } else {
      failed.push(answer.name)
      firstError ??= answer.error ?? null
    }
  }
  return { docs, failed, firstError }
}

/** A banner that named every file in a hundred-PDF batch would be unreadable.
 *  Name the first few and count the rest, so the reader can still tell which
 *  papers to drag in again. */
export function formatFileNames(
  names: readonly string[],
  limit: number = IMPORT_NAMES_SHOWN
): string {
  const shown = Math.max(1, Math.floor(limit) || 1)
  const head = names.slice(0, shown).join('、')
  return names.length > shown ? `${head}… +${names.length - shown}` : head
}

/** A progress ping is a whole-window render. Cap the run at `steps` pings,
 *  with the caller still sending the final one so the bar ends at the true
 *  total. The same ceiling the cloud batches use. */
export function progressEvery(total: number, steps: number): number {
  const safeSteps = Math.max(1, Math.floor(steps) || 1)
  return Math.max(1, Math.floor(Math.max(0, Math.floor(total)) / safeSteps))
}
