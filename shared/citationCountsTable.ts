import type { CitationCountEntry, CitationCountsTable } from './types'
import { sameCitationCountEntry } from './citationCountsRow'

/**
 * The renderer's half of "a repeated answer is not news".
 *
 * The main process now uses `changedCitationSlots` at the queue head, so a
 * repeated answer neither reaches the disk nor leaves the process: only the
 * slots that really changed come back through `citationCounts:changed`. This
 * function is the last value-level door for an answer that does arrive, as a
 * window can still be handed a message whose fields repeat what it already
 * drew. Without it the table would be spread into a new object, every pane
 * redrawn, the derived number Map rebuilt and `memo(DocTable)` broken while
 * the disk answer stayed byte for byte identical.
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
