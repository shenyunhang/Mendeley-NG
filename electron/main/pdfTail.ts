/**
 * The two independent tails of a library pull.
 *
 * A pull that changed anything ends with a paged cloud walk over `/files`
 * (which documents have a cloud attachment) and a directory listing of the
 * local PDF folder (which file belongs to which title). Awaiting one and
 * then the other paid the sum of both latencies on every full pull and
 * every incremental pull that carried a change, even though neither step
 * reads a field the other writes: `/files` only sets `file_attached`, and
 * the matcher only reads `title`/`year` and sets `localPdf`.
 *
 * The rule is deliberately injectable so the overlap, the answer and the
 * failure behaviour can be measured with hand-controlled promises instead
 * of a live account or a folder of thousands of PDFs.
 */
export interface PdfTailMatch {
  matched: number
  total: number
  unmatchedFiles?: string[]
}

export async function pullPdfTail<Row>(
  rows: Row[],
  fileIds: () => Promise<Set<string>>,
  attach: (rows: Row[]) => Promise<PdfTailMatch>,
  idOf: (row: Row) => string,
  mark: (row: Row, attached: boolean) => void
): Promise<PdfTailMatch> {
  // Start both before awaiting either. `Promise.all` keeps one rejection
  // from being masked by the other's late answer, and still waits for the
  // slower of the two before the caller commits the pull.
  const idsAnswer = fileIds()
  const matchAnswer = attach(rows)
  const [withFile, pdf] = await Promise.all([idsAnswer, matchAnswer])
  // An empty `/files` answer means "the cloud told us nothing", not "no
  // paper has an attachment": leave the cached flags alone. This is the
  // same guard the serial version used.
  if (withFile.size) for (const row of rows) mark(row, withFile.has(idOf(row)))
  return pdf
}
