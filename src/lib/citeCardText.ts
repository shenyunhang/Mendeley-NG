/**
 * One answer for what the citation card's 复制 button puts on the clipboard.
 *
 * The card resolves a marker into entries, and a marker can name several of
 * them: `[27, 39, 25]` is one citation with three lines to copy. Flattening
 * the lines at the call site would have left the button, the status line and
 * any future "copy all" action with three different ideas of a citation.
 * The number goes with its text so a paste into a draft still says which
 * entry it was, and whitespace from pdf.js's text layer is collapsed so a
 * line broken across the width of the PDF does not paste as broken lines.
 *
 * Entries whose number cannot be read, whose text is empty, or whose fields
 * are missing are dropped rather than copied as `[]` or `undefined`: a parsed
 * reference list is data from a PDF, not a shape this app owns.
 */
export interface CiteCardCopyItem {
  n: number
  text: string
}

/** A citation marker names a handful of entries; a damaged pdf.js text layer
 *  can answer one marker with the whole page. The clipboard channel refuses
 *  an over-long string only *after* the renderer has built it, so the same
 *  copy press would fail visibly instead of copying a bounded answer. Cap
 *  the producer on three axes, all far above a real reference list. [推断] */
const MAX_CITE_CARD_ITEMS = 64
const MAX_CITE_CARD_ITEM_TEXT = 2_000
/** A citation number is a small integer in a reference list; a finite
 *  1e308 still passes `Number.isFinite` and would paste as `[1e308]`. */
const MAX_CITE_CARD_NUMBER = 1_000_000
const MAX_CITE_CARD_TEXT = 64 * 1024

export function citeCardCopyText(items: readonly CiteCardCopyItem[] | null | undefined): string {
  if (!Array.isArray(items)) return ''
  const lines: string[] = []
  let total = 0
  for (const item of items.slice(0, MAX_CITE_CARD_ITEMS)) {
    if (!item) continue
    const n = Number(item.n)
    if (!Number.isFinite(n) || n <= 0 || n > MAX_CITE_CARD_NUMBER || typeof item.text !== 'string') continue
    const text = item.text.slice(0, MAX_CITE_CARD_ITEM_TEXT).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const line = `[${Math.floor(n)}] ${text}`
    // Count the separator too, so `join('\n')` cannot put the answer over
    // the ceiling after every individual line already passed it.
    const next = total + line.length + (lines.length ? 1 : 0)
    if (next > MAX_CITE_CARD_TEXT) break
    lines.push(line)
    total = next
  }
  return lines.join('\n')
}
