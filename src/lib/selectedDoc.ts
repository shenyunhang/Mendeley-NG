import { clampToRange } from '../../shared/clamp'

/**
 * Answering "which paper is selected" and "where does an arrow key land"
 * used to walk the visible list and then the whole library on every render.
 * The visible list changes identity on every keystroke, so a single character
 * in the search box cost two O(N) scans over 5,700 rows, and holding an arrow
 * key cost another one per repeat.
 *
 * App already builds `docsById` for the menus; passing that map here keeps one
 * id lookup for the render and one for the key handler. The rules are pure so
 * the old expressions can stay as the reference implementation in tests.
 */

/** Same answer as `filtered.find(...) ?? docs.find(...) ?? pinned`, because
 *  `filterSortedLibrary` only reorders cached rows and never copies them. */
export function resolveSelected<D extends { id: string }>(
  selId: string | null,
  docsById: Map<string, D>,
  pinned: D | null
): D | null {
  if (!selId) return null
  return docsById.get(selId) ?? (pinned?.id === selId ? pinned : null) ?? null
}

/** Ctrl/Cmd 切换后，只有从多选退到单选时改为预览剩下的一篇。
 *  清空多选或仍有多篇时，保留原来的点击预览语义。 */
export function toggleRowSelection<D extends { id: string }>(
  multi: readonly string[],
  clicked: D,
  docsById: ReadonlyMap<string, D>
) {
  if (!multi.includes(clicked.id)) return { ids: [...multi, clicked.id], active: clicked }
  const ids = multi.filter((id) => id !== clicked.id)
  return { ids, active: ids.length === 1 ? docsById.get(ids[0]!) : clicked }
}

/** The index `selectOnly` should receive, or null when nothing should move.
 *  `cur` is -1 when the selected row is not in the visible list; the first
 *  press then lands on row 0 rather than row 1, exactly as before. */
export function stepIndex(cur: number, delta: number, length: number): number | null {
  if (!length) return null
  const from = cur < 0 ? (delta > 0 ? -1 : 0) : cur
  const next = clampToRange(from + delta, 0, length - 1)
  return next === cur ? null : next
}
