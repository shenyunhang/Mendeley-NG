import type { Doc } from '../../shared/types'
import type { Entry } from './importText'

/**
 * "Is this BibTeX entry already in the library?" as one library walk plus
 * one lookup per entry.
 *
 * `isDuplicate` used to call `docs.some` for every entry, and for an entry
 * without a DOI that `some` normalised the title of every paper in the
 * library again. A few hundred entries over a few thousand papers is
 * millions of lower-casing and regular-expression passes, all inside a
 * `useState` lazy initialiser on the main thread; opening the import
 * preview could look like a frozen window.
 *
 * The library is fixed for the lifetime of the preview, so the DOI and
 * folded-title answers are built once. The old `isDuplicate(e, docs)`
 * signature stays for callers that only have the array, but the view owns
 * the `useMemo` index and asks `isDuplicateIn` instead.
 */

export interface ImportDuplicateIndex {
  doi: Set<string>
  title: Set<string>
}

/** The exact folding the old comparison used, so the answer is unchanged. */
export function foldImportTitle(s: string): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

export function buildImportDuplicateIndex(docs: Doc[]): ImportDuplicateIndex {
  const doi = new Set<string>()
  const title = new Set<string>()
  for (const d of docs) {
    const id = (d.identifiers?.doi ?? d.doi ?? '').toLowerCase()
    if (id) doi.add(id)
    const name = foldImportTitle(d.title ?? '')
    if (name) title.add(name)
  }
  return { doi, title }
}

export function isDuplicateIn(e: Entry, index: ImportDuplicateIndex): boolean {
  const doi = e.doi?.trim().toLowerCase()
  if (doi) return index.doi.has(doi)
  const title = foldImportTitle(e.title ?? '')
  return !!title && index.title.has(title)
}

/** Convenience for a single question; the view should use the indexed form. */
export function isDuplicate(e: Entry, docs: Doc[]): boolean {
  return isDuplicateIn(e, buildImportDuplicateIndex(docs))
}
