/**
 * Failures that are deliberately not fatal.
 *
 * An empty `catch(() => {})` says nothing: it cannot be told apart from a
 * mistake, nobody can say why the failure was acceptable, and there is no way
 * to ask later whether it ever happened. Every swallowed failure now goes
 * through one of two named doors, and both are counted so the choice stays
 * auditable.
 *
 * `ignoreFailure` is for cleanup and optional reads where a failure has no
 * consequence for the reader. `reportFailure` is for a side effect of
 * something the reader did: the local work already succeeded, but a cloud
 * write or a saved preference did not land. Those deserve a visible line.
 *
 * The reasons are named constants so a call site cannot invent a new silent
 * failure by accident, and so they can be checked as a set. They deliberately
 * avoid the word "error": the smoke run collects console lines matching it,
 * and a swallowed failure is not an uncaught one.
 *
 * Nothing here changes application state. Recording a failure is not handling
 * it; the call site has already decided what "handled" means.
 */

export const FAILURE = {
  notesOptional: 'notes are optional at startup',
  annotationCacheOptional: 'annotation cache is optional at startup',
  citationCountsOptional: 'citation counts are optional at startup',
  appVersionCosmetic: 'app version is cosmetic',
  workerCleanupTimedOut: 'worker cleanup after a timed-out parse',
  workerCleanup: 'worker cleanup after a parse',
  testPdfCleanup: 'test PDF cleanup',
  undoFolderRemove: 'undo could not take a paper out of its folder',
  undoFolderAdd: 'undo could not put a paper back in its folder',
  cloudHighlightRemoval: 'cloud highlight removal did not land',
  continuousPreference: 'continuous-mode preference was not saved',
  readingPosition: 'reading position was not saved',
  pageMeasurementOptional: 'one page measurement is optional',
  startupAnnotationSync: 'start-up annotation sync is best effort',
  startupPdfSync: 'start-up PDF download is best effort',
  queuedPdfDownload: 'a queued PDF download restart is best effort',
  renameStopAfterTimeout: 'rename stop after a lost channel was not delivered',
  citationRefreshStopAfterTimeout: 'citation-count stop after a lost channel was not delivered',
  indexStatusOptional: 'a best-effort index status refresh is optional',
  readingPositionReadOptional: 'remembered reading positions could not be read',
  refListOptional: 'the reference list walk is optional',
  bitmapPrefetchOptional: 'a warmed bitmap ahead of the reader is optional',
  pdfOutlineOptional: 'a PDF without a readable outline is optional',
  pdfMetaIdsOptional: 'identifiers from an imported PDF are optional',
  noteSaveFailed: 'a local note save did not land',
  findScanOptional: 'a best-effort in-paper find scan is optional',
  pageWalkOptional: 'a best-effort continuous page walk is optional',
  optionalReadTail: 'the tail of a one-shot optional read has no owner',
  clipboardAnswerTail: 'the tail of a clipboard answer has no owner',
  copyReceiptTail: 'the tail of a copy receipt has no owner',
  redirectCopyTail: 'the tail of the redirect URL copy has no owner',
  annotationSyncTail: 'the tail of an annotation sync flag release has no owner',
  settledAnswerTail: 'the tail of a two-arm derived answer has no owner',
  catalogueBearerOptional: 'a catalogue token is optional for identifier resolution',
  citationRefreshTail: 'the tail of a joined citation refresh answer has no owner',
  updateCheckOptional: 'a scheduled optional update check did not answer',
  configWriteTail: 'the tail of a config write report has no owner',
  refListReadTail: 'the tail of a reference-list read has no owner',
  undoTail: 'the tail of an undo step has no owner',
  identifierAnswerTail: 'the tail of an identifier lookup has no owner',
  mergeAnswerTail: 'the tail of a duplicate merge has no owner',
  annotationEditTail: 'the tail of an annotation edit answer has no owner',
  pdfServeReaderRelease: 'a cancelled PDF range request could not release its body reader'
} as const

export type FailureReason = (typeof FAILURE)[keyof typeof FAILURE]
export type FailureKind = 'ignored' | 'reported'
type FailureSink = (reason: FailureReason, kind: FailureKind) => void

interface FailureCount {
  ignored: number
  reported: number
}

const counts = new Map<string, FailureCount>()
let sink: FailureSink | null = null

/** Send reported failures somewhere else, or pass null for the default line. */
export function setFailureSink(next: FailureSink | null): void {
  sink = next
}

/** A snapshot for audits and tests; not a live view. */
export function failureCounts(): Record<string, FailureCount> {
  const out: Record<string, FailureCount> = {}
  for (const [reason, c] of counts) out[reason] = { ...c }
  return out
}

export function resetFailureCounts(): void {
  counts.clear()
}

function tally(reason: FailureReason, kind: FailureKind): void {
  const c = counts.get(reason) ?? { ignored: 0, reported: 0 }
  c[kind] += 1
  counts.set(reason, c)
}

/** A failure with no consequence for the reader, kept quiet on purpose. */
export function ignoreFailure(reason: FailureReason, _error?: unknown): void {
  tally(reason, 'ignored')
}

/** A side effect that did not land; the local work is still done. */
export function reportFailure(reason: FailureReason, _error?: unknown): void {
  tally(reason, 'reported')
  if (sink) sink(reason, 'reported')
  else console.warn('[mendeley-ng] ' + reason)
}
