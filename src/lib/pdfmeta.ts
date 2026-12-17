import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfFontOptionsFromUrl } from '../../shared/pdfFontOptions'
import { readPdfIds, type PdfMetaOpener } from './pdfMetaIds'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/**
 * Identifiers worth harvesting from a PDF before it is imported.  Mendeley's
 * own create-from-file only reads the file name, so anything the PDF text can
 * tell us is a cheap win over an empty record.
 *
 * pdf.js takes ownership of the buffer it is handed and detaches it while
 * moving it into the worker. Handing over a copy keeps the caller's bytes
 * usable, which is what lets one read of a dropped file feed both this step
 * and the upload that follows it. The lifetime, the ceiling and the two-page
 * read order live in `pdfMetaIds.ts`, shared with its tests.
 */
const openPdf: PdfMetaOpener = (data) =>
  pdfjs.getDocument({ data: data.slice(0), ...pdfFontOptionsFromUrl(document.baseURI) })

export async function extractIds(
  data: ArrayBuffer
): Promise<{ doi?: string; arxiv?: string; title?: string }> {
  return readPdfIds(data, openPdf)
}
