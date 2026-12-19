/**
 * A ceiling on the three pdf.js promises that actually draw or open a paper.
 *
 * `pdfPageCeiling` already bounds the reads around a render (`getPage`,
 * `getTextContent`, `getOutline`, `getDestination`). The render task's own
 * `promise` and the `getDocument` loading task's `promise` are worker round
 * trips too, and neither has a ceiling of its own. A damaged page, a worker
 * that never came up, or a document destroyed while it was being parsed can
 * leave one of them pending forever.
 *
 * That is worse than a slow page: the visible render's promise is the one the
 * `render().catch(...)` effect waits for before it can put「PDF 打开失败。」and
 * 「重试打开」on screen; the continuous column's `repaintVisible` waits for it
 * before it can raise「第 N 页没能显示」with「重试绘制」, and its `finally` is
 * the only thing that frees that page's slot in `contBusy` / `contPending`;
 * the loading task's promise is the only way past「正在打开 PDF…」. A render
 * that never answers therefore shows a blank canvas with no banner, no retry
 * and no way to dismiss it for the rest of the session.
 *
 * `pending.current?.cancel()` reaches the worker on the next page turn or
 * zoom, but that is a reader action, not a recovery: a reader who does not
 * know why the page is blank has no reason to zoom it. The ceiling turns
 * "never" into the neutral local error the existing catch paths already know
 * how to render. It cannot cancel the worker; `raceWithTimeout` keeps a
 * handler on the loser, so a late answer is not an unhandled rejection, and
 * the generation guards at each call site still decide who may commit ink.
 *
 * Pure: no React, no pdf.js, no Electron. The clock is injected so a stalled
 * task can be tested without waiting fifteen seconds.
 */
import { realTimeoutClock, type TimeoutClock } from '../../shared/clocks'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { PDF_PAGE_READ_TIMEOUT_MS } from './timing'

/** The shape both `RenderTask` and `PDFDocumentLoadingTask` already have. */
export interface RenderTaskLike<T> {
  promise: Promise<T>
}

/** pdf.js names the cancellation exception rather than exporting a subclass
 *  that the renderer could import. A cancelled render is a normal part of
 *  turning a page, so it is swallowed; the neutral ceiling error, a parse
 *  failure or anything else is a real failure and belongs on the banner. */
export const RENDER_CANCELLED_NAME = 'RenderingCancelledException'

export function isRenderCancelled(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === RENDER_CANCELLED_NAME
  )
}

/** One bounded render or document-open round trip. */
export function boundedRenderTask<T>(
  task: RenderTaskLike<T>,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<T> {
  return boundedPdfPageRead(() => task.promise, ms, clock)
}
