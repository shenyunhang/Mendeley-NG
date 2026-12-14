/**
 * Merge one paper's fresh marks into the renderer's flat annotation table.
 *
 * `annotations:edit` answers only that paper's rows, so the notes pane does
 * not have to ask for the whole table again just to drop one line. The main
 * process puts surviving rows back at their file positions and appends new
 * ones at the end; doing the same here keeps the pane's list and the next
 * `annotations:load` in the same order.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation } from '../../shared/types'

export function replaceScopedRows(
  current: readonly Annotation[],
  docId: string,
  rows: readonly Annotation[]
): Annotation[] {
  let first = -1
  for (let i = 0; i < current.length; i++) {
    if (current[i]?.docId === docId) { first = i; break }
  }
  // Nothing of this paper on screen and nothing came back: hand the very
  // same array to React so a no-op cannot repaint the whole notes pane.
  if (first < 0 && !rows.length) return current as Annotation[]
  if (first < 0) return [...current, ...rows] as Annotation[]
  // The common shape is one row removed. Copying only the head and the tail
  // keeps the other papers' row objects identical for the memoised panes.
  const out: Annotation[] = current.slice(0, first)
  for (const row of rows) out.push(row)
  for (let i = first; i < current.length; i++) {
    if (current[i]?.docId !== docId) out.push(current[i]!)
  }
  return out
}
