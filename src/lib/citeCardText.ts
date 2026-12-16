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

export function citeCardCopyText(items: readonly CiteCardCopyItem[] | null | undefined): string {
  if (!Array.isArray(items)) return ''
  const lines: string[] = []
  for (const item of items) {
    if (!item) continue
    const n = Number(item.n)
    if (!Number.isFinite(n) || n <= 0 || typeof item.text !== 'string') continue
    const text = item.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    lines.push(`[${Math.floor(n)}] ${text}`)
  }
  return lines.join('\n')
}
