/**
 * Which row of the folder column owns its single tab stop.
 *
 * The tree is one keyboard control with a roving tabindex: the selected
 * folder, or the saved search actually in use, is the row Tab lands on, and
 * the arrow keys move from there. Answering that used to scan the whole saved
 * list and the visible folder rows inline on every render of the column —
 * a filter keystroke, a collapse or a selection change each paid for both
 * walks even though neither answer depends on anything but two memberships.
 *
 * The sets are built once per input elsewhere; this pure rule is the only
 * place that decides what the answer means, so a test can compare it with
 * the old inline expression over the whole grid of selection states.
 *
 * Pure: no React, no DOM, no clock.
 */

/** 'all' is the top-level "whole library" row, the fallback for both sets. */
export const ALL_TREE_ROW = 'all'

export function rovingTreeId(
  activeSearch: string | null | undefined,
  selected: string | null,
  savedIds: ReadonlySet<string>,
  shownFolderIds: ReadonlySet<string>
): string {
  if (activeSearch && savedIds.has(activeSearch)) return `s:${activeSearch}`
  if (selected && shownFolderIds.has(selected)) return `f:${selected}`
  return ALL_TREE_ROW
}
