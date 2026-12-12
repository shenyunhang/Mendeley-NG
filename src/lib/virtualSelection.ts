/** Where a selected paper sits inside a virtualised answer.
 *
 *  Both the table and the search-result cards mount only a window of the
 *  answer. Arrow keys move the selection through rows that are not in the
 *  DOM, so the virtualiser has to be told to follow it: without that, pressing
 *  down past the fold looks exactly like nothing happened.
 *
 *  A map per answer change is one pass; a `findIndex` on every arrow key would
 *  be a linear scan for each press. The map also covers re-sorts and sync
 *  answers, where the same paper now sits at a different index.
 */
export function buildSelectionIndex(docs: readonly { id: string }[]): Map<string, number> {
  const index = new Map<string, number>()
  docs.forEach((d, i) => index.set(d.id, i))
  return index
}

/** The index to scroll to, or null when there is nothing to follow. */
export function selectionScrollTarget(
  index: Map<string, number>,
  selectedId: string | null
): number | null {
  if (!selectedId) return null
  const i = index.get(selectedId)
  return i === undefined ? null : i
}

/**
 * Follow a *change of selection*, not a change of answer.
 *
 * A table wants to follow a re-sort too, so it can ask `selectionScrollTarget`
 * directly. A search-result pane rebuilds its answer on every keystroke: if the
 * pane scrolled on `indexById` alone, typing a new word would yank the list to
 * the paper that happened to be selected under the previous word, hiding the
 * top of the new answer. Remembering the last followed id makes the arrow keys
 * work while a new query keeps the reader at the top.
 */
export interface SelectionFollower {
  (index: Map<string, number>, selectedId: string | null): number | null
}

export function createSelectionFollower(initial: string | null = null): SelectionFollower {
  // Seeding with the id at mount is what keeps a newly opened answer at its
  // top: the pane had a selection before it was mounted, and that is not a
  // navigation the reader asked for inside this list.
  let last: string | null = initial
  return (index, selectedId) => {
    if (last === selectedId) return null
    last = selectedId
    return selectionScrollTarget(index, selectedId)
  }
}
