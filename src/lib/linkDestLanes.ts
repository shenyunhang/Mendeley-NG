import { PAGE_WALK_LANES } from './pageWalk'
import { isDestinationPageAllowed } from '../../shared/readingPage'

/**
 * The destinations of the links on one page, read on small lanes.
 *
 * Every internal link needs `getDestination` plus `getPageIndex` from the
 * pdf.js worker. A table of contents or a dense reference page has dozens of
 * them, and `readLinksOf` used to await them one after another inside the
 * single `PDF_PAGE_READ_TIMEOUT_MS` ceiling for that page. A perfectly
 * healthy paper could therefore spend its whole fifteen seconds on the first
 * few links and answer `[]` for the rest; because the ceiling's fallback is
 * the same empty list a refused annotation read gets, those links stayed
 * missing for the whole session. `createPageWalk` and the reference-list scan
 * already read their pages on lanes, so this was the last serial chain.
 *
 * The lanes themselves live in `parallelInOrder`, which writes each answer
 * into a pre-sized slot: `foldLinkPages` sees the page numbers in the exact
 * order the annotations were handed over, so out-of-order worker replies
 * cannot move a link to another box. Nothing here imports pdf.js, Electron or
 * a clock; the geometry type is enough to make the fold testable in Node.
 */

/** Same room as a walk of whole pages; destination lookups are cheaper. */
export const LINK_DEST_LANES = PAGE_WALK_LANES

/** `getAnnotations()` answers one entry per annotation, straight out of the
 *  PDF. The lanes bound concurrency, not total work: a page with tens of
 *  thousands of Link annotations queued one `getPageIndex` round trip each
 *  inside the single page-read ceiling, so a healthy prefix of links was
 *  thrown away together with the expired tail. An ordered prefix keeps the
 *  links the reader reaches first, and `foldLinkPages` still sees the slots
 *  in the original annotation order. `[推断]` */
export const MAX_LINK_ANNOTATIONS = 1024

/** `getAnnotations()` answers *all* annotation subtypes, not just Link. The
 *  loop that picks the ordered Link prefix still has to walk every entry the
 *  PDF handed back, so a page of highlights/forms with one link at the end
 *  could make that synchronous walk unbounded. Eight times the Link room is
 *  enough for a dense reference page and keeps the cap on total work. `[推断]` */
export const MAX_LINK_ANNOTATION_ENTRIES = MAX_LINK_ANNOTATIONS * 8

export interface LinkDestPair<B> {
  /** The slot this box had in the page's annotation order. */
  index: number
  box: B
  page: number
}

/**
 * Zip the boxes with the page numbers the lanes produced.
 *
 * A destination that pdf.js could not resolve answers `null` and is simply a
 * link that does not appear, matching the old serial loop's `if (!page)
 * continue`. Non-finite and zero answers are treated the same way; page
 * numbers are one-based. Shorter answer arrays leave the tail out rather
 * than throwing, so a refused batch cannot turn into a broken page. An answer
 * outside the destination value domain is dropped with the unresolved ones.
 */
export function foldLinkPages<B>(
  boxes: readonly B[],
  pages: readonly (number | null | undefined)[]
): LinkDestPair<B>[] {
  const out: LinkDestPair<B>[] = []
  for (let i = 0; i < boxes.length; i++) {
    const page = pages[i]
    if (!isDestinationPageAllowed(page)) continue
    out.push({ index: i, box: boxes[i]!, page })
  }
  return out
}
