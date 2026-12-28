import type { Annotation, Doc } from '../../shared/types'
import { normaliseQuery } from './searchScope'
import { queryMatches } from './searchMatch'
import { annotationPages } from './annotationPages'

/**
 * The cross-document annotation list, split into the two questions it answers.
 *
 * `NotesView` used to build and sort its rows inside one `useMemo` whose deps
 * included `deferredQuery`. The query only decides which rows survive; it has
 * no say in their order. Every character typed into the filter therefore
 * walked the whole annotation table again, built a `Row` for each surviving
 * mark and paid O(A log A) on a string comparator, even though the sort key
 * (`created`) had not changed. The label and the haystack are the only parts
 * that need the translator, and now only the filter needs the query.
 *
 * The order is newest first: "what did I just mark" is asked more often than
 * "what did I mark two years ago". `created` is an ISO timestamp, so its
 * codepoint order is its chronological order; `localeCompare` here built a
 * fresh collator for every one of the O(A log A) comparisons.
 *
 * Pure: no React, no DOM, no clock. The translator-shaped label is passed in
 * so the interface-language rule stays in the component that owns it.
 */

export interface NoteRow {
  a: Annotation
  doc: Doc | undefined
  page: number
}

/** Independent of the query: one pass and one sort per library change. */
export function sortedNoteRows(
  anns: readonly Annotation[],
  docById: Map<string, Doc>,
  onlyNotes: boolean
): NoteRow[] {
  const out: NoteRow[] = []
  for (const a of anns) {
    const doc = docById.get(a.docId)
    // The overlay index, the size memo and the sidebar all read the one
    // `annotationPages` rule; the cross-document notes list still answered
    // with `pos[0].page ?? a.page`, so an invalid page became a group heading
    // and a sort key nothing could reach.
    const page = annotationPages(a)[0] ?? 1
    if (onlyNotes && !(a.note || a.text)) continue
    out.push({ a, doc, page })
  }
  return out.sort((x, y) => {
    const a = String(y.a.created ?? '')
    const b = String(x.a.created ?? '')
    return a < b ? -1 : a > b ? 1 : 0
  })
}

/** The haystack belongs to the annotation, not to the keystroke. Sorting was
 *  already split out of the filter; rebuilding five normalised strings (and
 *  running the label's whitespace regex) for every deferred character still
 *  walked the whole annotation table each time. `haystacks.ts` uses the same
 *  object-identity rule for document haystacks: an edit hands over a new row
 *  object, so identity is the freshness rule and no clock or TTL is needed.
 *  The translator and the document are part of the key — an interface-language
 *  switch or a renamed paper changes the answer without replacing the mark. */
interface CachedNoteHay {
  label: (a: Annotation) => string
  doc: Doc | undefined
  hay: string
}
const noteHayCache = new WeakMap<Annotation, CachedNoteHay>()

function hayFor(a: Annotation, doc: Doc | undefined, label: (a: Annotation) => string): string {
  const hit = noteHayCache.get(a)
  if (hit && hit.label === label && hit.doc === doc) return hit.hay
  const hay = normaliseQuery(
    [label(a), a.note ?? '', a.text ?? '', doc?.title ?? '', doc?.source ?? ''].join(' ')
  )
  noteHayCache.set(a, { label, doc, hay })
  return hay
}

/** Independent of the order: one filter per deferred keystroke. An empty
 *  query hands back the very same array, so the grouping memo below it can
 *  keep its answer too. */
export function filterNoteRows(
  rows: readonly NoteRow[],
  query: string,
  label: (a: Annotation) => string
): readonly NoteRow[] {
  const s = normaliseQuery(query)
  if (!s) return rows
  return rows.filter(({ a, doc }) => queryMatches(hayFor(a, doc, label), s, true))
}
