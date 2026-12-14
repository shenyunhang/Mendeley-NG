import type { Doc } from '../../shared/types'

/**
 * The saved side of the metadata form, separated from the editable side.
 *
 * `DetailsPanel` owns nine pieces of local state, so a keystroke in one of
 * its fields re-renders the whole subtree. The "unsaved edits" check used to
 * rebuild every saved value in that render — authors joined from a list,
 * keywords joined from another, the DOI picked out of two places — for a
 * `doc` that had not changed. Those values only change when the open paper
 * changes, so they are now one memoised baseline and the check is a plain
 * field-by-field comparison against it.
 *
 * `type` is deliberately absent: its `<select>` patches immediately and is
 * not part of the save form's dirty answer.
 *
 * Pure: no React, no Electron, no filesystem, no clock.
 */

export const DETAILS_AUTHOR_SEP = '; '

export function detailsAuthorsText(d: Doc): string {
  return (d.authors ?? [])
    .map((a) => [a.last_name, a.first_name].filter(Boolean).join(', '))
    .filter(Boolean)
    .join(DETAILS_AUTHOR_SEP)
}

export function detailsDoi(d: Doc): string {
  return d.identifiers?.doi ?? d.doi ?? ''
}

/** The exact set of fields the save form edits, read off one document. */
export interface DetailsFormBaseline {
  title: string
  authors: string
  year: string
  source: string
  citation_key: string
  doi: string
  abstract: string
  volume: string
  issue: string
  pages: string
  publisher: string
  url: string
  keywords: string
}

export function detailsFormBaseline(doc: Doc): DetailsFormBaseline {
  return {
    title: doc.title ?? '',
    authors: detailsAuthorsText(doc),
    year: doc.year != null ? String(doc.year) : '',
    source: doc.source ?? '',
    citation_key: doc.citation_key ?? '',
    doi: detailsDoi(doc),
    abstract: doc.abstract ?? '',
    volume: doc.volume ?? '',
    issue: doc.issue ?? '',
    pages: doc.pages ?? '',
    publisher: doc.publisher ?? '',
    url: doc.url ?? '',
    keywords: (doc.keywords ?? []).join(', ')
  }
}

/** `fieldDirty` is the "all fields" editor's own answer; it is part of the
 *  same unsaved-edits sentence and must not be lost by the split. */
export function detailsFormDirty(
  form: DetailsFormBaseline,
  baseline: DetailsFormBaseline,
  fieldDirty: boolean
): boolean {
  return (
    form.title !== baseline.title ||
    form.authors !== baseline.authors ||
    form.year !== baseline.year ||
    form.source !== baseline.source ||
    form.citation_key !== baseline.citation_key ||
    form.doi !== baseline.doi ||
    form.abstract !== baseline.abstract ||
    form.volume !== baseline.volume ||
    form.issue !== baseline.issue ||
    form.pages !== baseline.pages ||
    form.publisher !== baseline.publisher ||
    form.url !== baseline.url ||
    form.keywords !== baseline.keywords ||
    fieldDirty
  )
}
