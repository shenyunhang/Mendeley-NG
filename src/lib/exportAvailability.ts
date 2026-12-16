/**
 * Whether the export menu has anything to carry besides the bibliography.
 *
 * The two id Sets are built from `noteMap` and `anns`, which change only when
 * a note or a highlight is written. `target` is the filtered view, so it gets
 * a new identity on every keystroke in the search box: the two old `some`
 * calls walked several thousand rows twice per character, once for notes and
 * once again for highlights, to answer two booleans for one greyed-out menu.
 *
 * One pass answers both, and it stops as soon as both are true — most
 * libraries with notes also have highlights, so the walk usually ends near
 * the first rows rather than at the end of the view. An empty id Set still
 * answers without touching the list at all, which is the common case.
 *
 * Pure: no React, no IPC, no clock.
 */
export interface ExportAvailability {
  canExportNotes: boolean
  canExportAnnotations: boolean
}

export function exportAvailability(
  target: readonly { id: string }[],
  noteIds: ReadonlySet<string>,
  annDocIds: ReadonlySet<string>
): ExportAvailability {
  let notes = false
  let marks = false
  if (!noteIds.size && !annDocIds.size) return { canExportNotes: false, canExportAnnotations: false }
  for (const d of target) {
    if (!notes && noteIds.has(d.id)) notes = true
    if (!marks && annDocIds.has(d.id)) marks = true
    if (notes && marks) break
  }
  return { canExportNotes: notes, canExportAnnotations: marks }
}
