import { ignoreFailure, FAILURE } from '../../shared/failures'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { destroyLoadingTask } from './pdfTaskCleanup'
import { PDF_META_SCAN_TIMEOUT_MS } from './timing'
import { pdfTextRunsAllowed } from '../../shared/readBudget'
import { FIND_TEXT_CACHE_CHARS } from './pageTextCache'

/**
 * The identifier scan of one imported PDF, as a rule rather than an inline
 * chain of awaits.
 *
 * A dropped batch runs on three lanes. Each lane reads the file once, asks
 * pdf.js for the first two pages of text and harvests a DOI or an arXiv id.
 * The old inline version had three problems on exactly the files an import
 * batch is full of: it threw away the loading task, so a damaged or encrypted
 * PDF left its worker and document behind; it awaited the two pages one after
 * the other, paying a second worker round trip per file; and it had no
 * ceiling, so a worker that never came up kept the lane, the progress line
 * and the stop button alive for the rest of the session.
 *
 * Now the task has one owner: `finally` releases it for every outcome,
 * including a timed-out parse whose `task.promise` has not settled yet.
 * pdf.js's `PDFDocumentLoadingTask.destroy()` destroys the transport and the
 * worker, which is the same single exit `PdfViewer` uses on a row switch, so
 * `pdf.destroy()` is not called a second time. Cleanup is deliberately
 * fire-and-forget: `destroy()` talks to a worker that may itself be hung, and
 * awaiting it would give back the unbounded wait the ceiling just removed.
 *
 * Pure: no React, no DOM, no pdf.js import. The opener and the clock are
 * injected, so the event grid is checked without a worker or fifteen seconds
 * of real time.
 */

export const PDF_META_PAGE_LIMIT = 2

export interface PdfMetaIds {
  doi?: string
  arxiv?: string
  title?: string
}

/** Minimal shape of the pdf.js objects this scan actually touches. */
export interface PdfMetaTask {
  promise: Promise<PdfMetaDocument>
  destroy: () => Promise<void>
}
export interface PdfMetaDocument {
  numPages: number
  getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }>
  destroy: () => Promise<void>
}
export type PdfMetaOpener = (data: ArrayBuffer) => PdfMetaTask

/** Only the first two pages are worth a worker round trip. A malformed
 *  `numPages` is not a reason to ask for page NaN or page -1. */
export function pdfMetaPages(numPages: number): number[] {
  if (!Number.isFinite(numPages)) return []
  const last = Math.max(0, Math.min(PDF_META_PAGE_LIMIT, Math.floor(numPages)))
  return Array.from({ length: last }, (_, i) => i + 1)
}

/** One line of text from a pdf.js `TextContent`, in the order it arrived. */
export function pdfTextLine(items: readonly unknown[]): string {
  // The run count has its own door, but joining the runs is a synchronous
  // loop the fifteen-second scan clock cannot interrupt: one malformed run
  // with a multi-megabyte `str` would still be joined and handed to two
  // regexes. Use the same character budget the neighbouring find cache uses
  // to decide whether a page's text is worth keeping. An empty line is the
  // same answer as a page with no DOI on it.
  const parts: string[] = []
  let chars = 0
  for (const it of items) {
    if (!it || typeof it !== 'object' || !('str' in it)) {
      parts.push('')
      continue
    }
    const str = (it as { str?: unknown }).str
    if (typeof str !== 'string') {
      parts.push('')
      continue
    }
    chars += str.length
    if (chars > FIND_TEXT_CACHE_CHARS) return ''
    parts.push(str)
  }
  return parts.join(' ') + '\n'
}

/** A DOI often runs into a following period or bracket; trim the tail. */
export function pdfIdsFromText(text: string): PdfMetaIds {
  const doi = text
    .match(/\b10\.\d{4,9}\/[^\s"'<>]+\.[^\s"'<>]*\b|\b10\.\d{4,9}\/[^\s"'<>]+/)?.[0]
    ?.replace(/[.,;)\]]+$/, '')
  const arxiv = text.match(/arXiv:\s?(\d{4}\.\d{4,5})(v\d+)?/i)?.[1]
  return { doi: doi || undefined, arxiv: arxiv || undefined }
}

async function scan(task: PdfMetaTask): Promise<PdfMetaIds> {
  const pdf = await task.promise
  // Both pages are independent worker calls. Promise.all keeps their order
  // in the text that follows, so the DOI regex sees the same bytes as before.
  const pages = await Promise.all(pdfMetaPages(pdf.numPages).map((n) => pdf.getPage(n)))
  const contents = await Promise.all(pages.map((p) => p.getTextContent()))
  // `pdfTextLine` joins every run synchronously. A refused text layer answers
  // an empty line for that page, which is the same as a page with no DOI.
  return pdfIdsFromText(contents.map((c) =>
    pdfTextRunsAllowed(c.items?.length) ? pdfTextLine(c.items) : '').join(''))
}

export async function readPdfIds(
  data: ArrayBuffer,
  open: PdfMetaOpener,
  clock?: TimeoutClock
): Promise<PdfMetaIds> {
  const task = open(data)
  try {
    return await raceWithTimeout(
      scan(task),
      PDF_META_SCAN_TIMEOUT_MS,
      () => unresponsiveIpcError(PDF_META_SCAN_TIMEOUT_MS),
      clock
    )
  } catch (e) {
    // A damaged, encrypted or unresponsive PDF is not a failed import: the
    // upload still has the bytes, and a record without an identifier is
    // strictly better than dropping the file from the batch. Name the
    // swallowed read anyway, so a lane stalled on a 15s ceiling is countable
    // instead of looking the same as a paper with no DOI on its first pages.
    ignoreFailure(FAILURE.pdfMetaIdsOptional, e)
    return {}
  } finally {
    void destroyLoadingTask(task)
  }
}
