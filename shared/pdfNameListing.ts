/**
 * The answer to "what is in the PDF folder" has two shapes, and they must not
 * be collapsed into one.
 *
 * A sync that cannot read the folder still has to finish with the metadata it
 * pulled, so an empty name list is the right tolerant answer there. Choosing
 * a new PDF folder is different: `pdf:reattach` clears `localPdf` on every
 * row and re-matches from the listing. If the readdir failed with EACCES or a
 * dropped network share, an empty list is indistinguishable from "the folder
 * really is empty", and one permissions hiccup rewrites the whole library to
 * say that thousands of papers have no file on disk. A destructive pass needs
 * a verdict, not a best-effort list.
 *
 * No IO here: the reader in `pdfindex.ts` builds one of these, the rule says
 * whether the caller may proceed, and the IPC shape stays a stable ASCII key
 * that the renderer turns into a sentence in its own language.
 */

export type PdfNameListing =
  | { ok: true; names: string[] }
  | { ok: false; names: string[]; error: unknown }

export function pdfNames(names: string[]): PdfNameListing {
  return { ok: true, names }
}

export function pdfNameFailure(error: unknown): PdfNameListing {
  return { ok: false, names: [], error }
}

/** Stable verdict crossing IPC. The technical detail never leaves main. */
export const REATTACH_LISTING_FAILED = 'pdf folder could not be listed'

/** Only a successful listing is allowed to clear every localPdf path. */
export function reattachListingError(listing: PdfNameListing): string | null {
  return listing.ok ? null : REATTACH_LISTING_FAILED
}
