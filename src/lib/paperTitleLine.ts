/**
 * The full line behind a truncated result title.
 *
 * The result head shows the paper name and its year or journal side by side,
 * and both halves can be clipped in a narrow pane. A `title` that repeats only
 * the name means the part that was cut off is nowhere to be found, so the
 * hover answer is the same two halves in full. The separator follows the
 * visible row: a leading space for the year, a middle dot before the source.
 * Reader data is never sent through the translator.
 */
export interface PaperTitleParts {
  title?: string
  year?: number | null
  source?: string
}

export function paperTitleLine(doc: PaperTitleParts | undefined): string {
  if (!doc) return ''
  const name = (doc.title ?? '').trim()
  const meta = [doc.year ? String(doc.year) : '', (doc.source ?? '').trim()]
    .filter(Boolean)
    .join(' · ')
  return [name, meta].filter(Boolean).join(' ')
}
