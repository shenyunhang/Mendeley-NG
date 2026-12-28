import type * as pdfjs from 'pdfjs-dist'
import { foldLinkPages, LINK_DEST_LANES, MAX_LINK_ANNOTATIONS, MAX_LINK_ANNOTATION_ENTRIES } from './linkDestLanes'
import { parallelInOrder } from './parallelInOrder'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { destinationPageOf } from '../../shared/readingPage'
import { isSafeExternalUrl } from '../../shared/externalUrl'
import { isWithinLength, MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'
import type { Size } from './pdfgeom'

/**
 * The links inside a paper.
 *
 * They are annotations of subtype `Link` that pdf.js hands back with the page,
 * and they are the reason a reference list is worth anything: a citation you
 * can click is a citation you can follow.  Two kinds, and they want opposite
 * things: a destination inside this paper turns the page, an address outside
 * it leaves the app.
 */

/** One link on one page, in that page's own 0..1 coordinates, y from the top. */
export interface LinkBox {
  x: number
  y: number
  w: number
  h: number
  /** Where it points inside the paper, one-based. */
  page?: number
  /** Where it points outside the app, already checked. */
  url?: string
}

/** What a link annotation looks like as pdf.js hands it back.  pdfjs-dist does
 *  not export the type, and casting through `any` would lose more than it
 *  saves — the four fields this needs are spelled out instead. */
interface RawLink {
  subtype?: string
  rect?: number[]
  url?: string
  unsafeUrl?: string
  dest?: unknown
}

/**
 * Only the addresses the main process will actually open are drawn.
 *
 * A PDF is a file somebody else wrote, and its links are data, not code. The
 * local `SAFE` set used to include `mailto:` while `isSafeExternalUrl` — the
 * `shell:openExternal` door — accepts only http/https, so an email link was
 * drawn as clickable and then always answered 「打开链接失败」. It also ran
 * `new URL()` on the raw annotation string with no length bound, while both
 * the shell door and the cloud redirect door bound theirs. The shared rule
 * answers the scheme and the raw length; the normalised `href` gets the same
 * ceiling again because percent-escapes can grow it.
 */
function safeUrl(raw?: string): string | undefined {
  if (!isSafeExternalUrl(raw)) return undefined
  try {
    const u = new URL(raw as string)
    return isWithinLength(u.href, MAX_EXTERNAL_URL_LENGTH) ? u.href : undefined
  } catch {
    return undefined
  }
}

/** pdf.js gives a rectangle as two corners in PDF points, origin bottom left;
 *  the page's own box has its origin at the top. */
function linkBox(rect: number[] | undefined, s: Size) {
  if (!rect || rect.length < 4 || !s.w || !s.h) return null
  // `!(w > 0)` catches NaN but not Infinity: two very large finite corners
  // can subtract to Infinity, and dividing by a finite size keeps it there.
  // `Infinity%` is dropped by layout yet the <a> stays in the DOM and in the
  // tab order, so the link layer must own the same finite rule as
  // `overlayHitBounds` and `runRect`.
  if (!Number.isFinite(s.w) || !Number.isFinite(s.h)) return null
  for (const corner of [rect[0], rect[1], rect[2], rect[3]]) {
    if (!Number.isFinite(corner)) return null
  }
  const x1 = Math.min(rect[0], rect[2])
  const x2 = Math.max(rect[0], rect[2])
  const y1 = Math.min(rect[1], rect[3])
  const y2 = Math.max(rect[1], rect[3])
  const w = (x2 - x1) / s.w
  const h = (y2 - y1) / s.h
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null
  if (!(w > 0) || !(h > 0)) return null
  const x = x1 / s.w
  const y = (s.h - y2) / s.h
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y, w, h }
}

/**
 * The page a destination points at, one-based.
 *
 * A destination is either an array whose first entry is a reference to the
 * page, or a name that has to be looked up first — which is why this is
 * async.  Papers point at destinations that do not exist often enough that a
 * failure is simply "no link" rather than something to report.
 */
async function destPage(
  pdf: pdfjs.PDFDocumentProxy,
  dest: unknown
): Promise<number | null> {
  try {
    const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
    const ref = Array.isArray(d) ? d[0] : null
    if (!ref) return null
    const idx = await pdf.getPageIndex(ref)
    return destinationPageOf(idx)
  } catch {
    return null
  }
}

/** Every link on page `n`, in reading order is not guaranteed but does not
 *  matter: they do not overlap in any paper that is not broken.
 *
 *  `getPage`, `getAnnotations` and one `destPage` per internal link are all
 *  worker round trips, so the whole chain sits behind the one page-read
 *  ceiling. The destination lookups now share a small pool of lanes so a
 *  dense page does not spend that ceiling on a serial queue of them.
 *  A stalled worker used to leave the page in `createLazyPages`'
 *  busy set forever: that page's links never appeared, its walk batch stayed
 *  claimed, and closing the paper did not retry it. The timeout now reaches
 *  the same empty fallback a refused annotation read reaches. */
export function linksOf(
  pdf: pdfjs.PDFDocumentProxy,
  n: number
): Promise<LinkBox[]> {
  return boundedPdfPageRead(() => readLinksOf(pdf, n))
}

async function readLinksOf(
  pdf: pdfjs.PDFDocumentProxy,
  n: number
): Promise<LinkBox[]> {
  const pg = await pdf.getPage(n)
  const vp = pg.getViewport({ scale: 1 })
  const s = { w: vp.width, h: vp.height }
  const raw = (await pg.getAnnotations({ intent: 'display' })) as unknown as RawLink[]
  if (!Array.isArray(raw)) return []
  const out: LinkBox[] = []
  const pending: { box: LinkBox; url?: string }[] = []
  const boxes: LinkBox[] = []
  const dests: unknown[] = []
  const slots: number[] = []
  let seenLinks = 0
  let seenRaw = 0
  for (const a of raw) {
    if (seenLinks >= MAX_LINK_ANNOTATIONS) break
    // Only Link entries consume the destination budget, but the walk itself
    // needs a separate ceiling: a prefix of non-Link annotations must not
    // make this synchronous scan proportional to the whole PDF answer.
    if (++seenRaw > MAX_LINK_ANNOTATION_ENTRIES) break
    if (a.subtype !== 'Link') continue
    seenLinks++
    const box = linkBox(a.rect, s)
    if (!box) continue
    const url = safeUrl(a.url ?? a.unsafeUrl)
    if (url) {
      pending.push({ box, url })
      continue
    }
    if (a.dest == null) continue
    slots.push(pending.length)
    boxes.push(box)
    dests.push(a.dest)
    pending.push({ box })
  }
  // One destination per internal link used to be a serial worker round trip
  // inside this page's single read ceiling. The bounded pool keeps the order
  // of the answers, so a reply that arrives early cannot move a link to a
  // different rectangle; `foldLinkPages` drops the unresolved ones by their
  // original slot. External addresses stay interleaved at their own slots.
  const pages = await parallelInOrder(dests, LINK_DEST_LANES, (dest) => destPage(pdf, dest))
  const destBySlot = new Map<number, number>()
  for (const pair of foldLinkPages(boxes, pages)) {
    const slot = slots[pair.index]
    if (slot !== undefined) destBySlot.set(slot, pair.page)
  }
  for (let i = 0; i < pending.length; i++) {
    const item = pending[i]!
    if (item.url) {
      out.push({ ...item.box, url: item.url })
      continue
    }
    const page = destBySlot.get(i)
    if (!page) continue
    const box = item.box
    // The tooltip is composed where the translator lives: a link inside the
    // paper says the page in the interface language, and a link out of it
    // shows its address. Building a Chinese label here used to be a dead
    // field and an untranslated string in the English interface.
    out.push({ ...box, page })
  }
  return out
}
