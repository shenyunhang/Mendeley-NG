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
import { boundedSkipSampleName } from '../../shared/skipSample'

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

/** A PDF is read once, at its turn in the pool. `size` lets the caller skip
 *  an oversized file before that read; a dropped `File` reports it, and a
 *  picked PDF measures the bytes it already holds. */
export interface ImportPdfSource {
  name: string
  readBytes: () => Promise<ArrayBuffer>
  size?: number
}

export interface ImportPdfAnswer {
  name: string
  /** The document the cloud created, or nothing if this file failed. */
  doc?: Doc
  /** The original failure, kept for the console and the failure classifier. */
  error?: unknown
  /** Refused because the bytes were too large. Not a network or disk fault,
   *  and not a file the reader should be invited to retry as-is. */
  tooLarge?: boolean
}

export interface ImportPdfSummary {
  docs: Doc[]
  failed: string[]
  tooLarge: string[]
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
  const tooLarge: string[] = []
  let firstError: unknown = null
  for (const answer of answers) {
    if (answer.doc) {
      docs.push(answer.doc)
    } else if (answer.tooLarge) {
      tooLarge.push(answer.name)
    } else {
      failed.push(answer.name)
      firstError ??= answer.error ?? null
    }
  }
  return { docs, failed, tooLarge, firstError }
}

/**
 * The exact sources worth offering as one-click retry: files whose import
 * failed, plus the untouched suffix of a stopped run. A file refused for
 * size is deliberately left out — retrying it would read and refuse it
 * again — and the answers are a contiguous prefix, so index i still means
 * `files[i]`.
 */
export function retryableImportPdfFiles<T extends ImportPdfSource>(
  files: readonly T[],
  answers: readonly ImportPdfAnswer[],
  attempted: number
): T[] {
  const out: T[] = []
  for (let i = 0; i < Math.min(attempted, answers.length); i++) {
    const a = answers[i]!
    if (!a.doc && !a.tooLarge) out.push(files[i]!)
  }
  const tail = Math.max(0, Math.min(attempted, files.length))
  for (let i = tail; i < files.length; i++) out.push(files[i]!)
  return out
}

/** A banner that named every file in a hundred-PDF batch would be unreadable.
 *  Name the first few and count the rest, so the reader can still tell which
 *  papers to drag in again. The callers no longer only pass file names: eight
 *  `runBatch` reports use `d.title || d.id`, and a cloud title is bounded by
 *  MAX_CLOUD_BODY_STRING (256 KiB) on the write side. Cap each quoted name
 *  with the same diagnostic-sample rule the main process uses, so three long
 *  titles cannot turn the bounded sample into a 768 KiB banner. [推断] */
export function formatFileNames(
  names: readonly string[],
  limit: number = IMPORT_NAMES_SHOWN
): string {
  const shown = Math.max(1, Math.floor(limit) || 1)
  const head = names.slice(0, shown).map(boundedSkipSampleName).join('、')
  return names.length > shown ? `${head}… +${names.length - shown}` : head
}

/** A progress ping is a whole-window render. The step and the publication
 *  test live with the other bounded batches, so the PDF import, the download
 *  pool, the cloud batch and the rename pass cannot drift apart again. */
export { progressEvery } from '../../shared/progressSteps'
