/**
 * Which part of the window owns the list navigation keys.
 *
 * A folder row has its own roving tab stop and handles arrows, Enter and
 * Space in the FolderTree component.  It is a div, not an input or a button,
 * so the library's global keydown handler would otherwise treat a focused
 * folder row as "nothing has claimed the key" and move, open or delete a
 * paper in the list underneath.  Delete is the dangerous one: from a folder
 * row it used to delete the selected document.
 *
 * F2 is deliberately not covered here.  Rename is a folder command that the
 * global handler still owns, and it asks for focus inside the sidebar itself.
 */
/** Structural, so this pure rule typechecks in the node project without a DOM lib. */
type ClosestElement = { closest?: (selector: string) => unknown }

export function isTreeRowFocus(target: unknown): boolean {
  const element = target as ClosestElement | null
  return typeof element?.closest === 'function' && !!element.closest('[role="treeitem"]')
}
