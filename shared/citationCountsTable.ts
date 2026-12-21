import type { CitationCountEntry, CitationCountsTable } from './types'
import { sameCitationCountEntry } from './citationCountsRow'

/**
 * The renderer's half of "a repeated answer is not news".
 *
 * `recordCitationCounts` already answers `SKIP_JSON_WRITE` when the four
 * visible fields of an entry did not change, but it still returns the
 * accepted entries and the main process still pushes `citationCounts:changed`.
 * The window then spread the whole table into a new object and set state, so
 * a second lookup of the same DOI during a refresh redrew every pane, rebuilt
 * the derived number Map and broke `memo(DocTable)` -- while the disk answer
 * stayed byte for byte identical.
 *
 * Returning the incoming table itself lets React bail out with `Object.is`.
 * Pure: no React, no Electron, no clock. The main-process push shape and the
 * chosen-source rule are unchanged; this only decides whether the window has
 * something new to draw.
 */
export function mergeCitationCountTable(
  table: CitationCountsTable,
  docId: string,
  entries: readonly CitationCountEntry[]
): CitationCountsTable {
  if (entries.length === 0) return table
  const row = { ...(table[docId] ?? {}) }
  let changed = false
  for (const entry of entries) {
    if (sameCitationCountEntry(row[entry.source], entry)) continue
    row[entry.source] = entry
    changed = true
  }
  return changed ? { ...table, [docId]: row } : table
}
