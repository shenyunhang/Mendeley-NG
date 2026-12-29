/**
 * The full line behind a truncated result title.
 *
 * The result head shows the paper name and its year or journal side by side,
 * and both halves can be clipped in a narrow pane. A `title` that repeats only
 * the name means the part that was cut off is nowhere to be found, so the
 * hover answer is the same two halves in full. The separator follows the
 * visible row: a leading space for the year, a middle dot before the source.
 * Reader data is never sent through the translator.
 *
 * The line lands in a `title` attribute, so its two string halves use the
 * same one-line room as the other DOM attribute producers, and the year uses
 * the four-digit integer domain the citation key already demands. Real
 * library fields are far below both, so an ordinary line is unchanged. [推断]
 */
import { boundedSkipSampleName } from '../../shared/skipSample'

export interface PaperTitleParts {
  title?: string
  year?: number | null
  source?: string
}

/** A year is a small whole number. `Number.isFinite` alone lets a damaged
 *  metadata field paste `1e+308` or `2.7` into a hover answer; the citation
 *  key stem already keeps four digits either side of zero. [推断] */
function yearText(year: PaperTitleParts['year']): string {
  return Number.isInteger(year) && Math.abs(year as number) <= 9999 ? String(year) : ''
}

export function paperTitleLine(doc: PaperTitleParts | undefined): string {
  if (!doc) return ''
  const name = boundedSkipSampleName(doc.title).trim()
  const meta = [doc.year ? yearText(doc.year) : '', boundedSkipSampleName(doc.source).trim()]
    .filter(Boolean)
    .join(' · ')
  return [name, meta].filter(Boolean).join(' ')
}
