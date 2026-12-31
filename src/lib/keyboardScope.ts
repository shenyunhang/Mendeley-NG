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
type FocusElement = {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

export function isTreeRowFocus(target: unknown): boolean {
  const element = target as FocusElement | null
  return typeof element?.closest === 'function' && !!element.closest('[role="treeitem"]')
}

/**
 * Whether the focus itself owns the key that was pressed.
 *
 * The library's global shortcuts used to ask only for `tagName`, which is
 * why a real button claimed Enter but a div with `role="button"` did not:
 * the row answered Enter, then the window answered it again with a stale
 * `selected`. A sortable `role="columnheader"` sorted the table and opened
 * a paper; a candidate-metadata row lost its "saving" feedback when the
 * window switched the right pane away from under the async write.
 *
 * These roles are kept out of the tree rule on purpose: F2 rename is still
 * answered by the global handler while a folder row has focus, and adding
 * `treeitem` here would silently take that shortcut away.
 *
 * `dialog` is here for the three toolbar cards. `usePopoverFocus` puts the
 * caret on the card container itself (`role="dialog"` without `aria-modal`,
 * `tabIndex={-1}`), so `modalOwnsKeys` correctly says the window is still
 * available, but the container is neither a claiming tag nor a claiming role,
 * and the card only handles Escape. ArrowDown, Enter and Delete then reached
 * the table behind the card; Delete could move an invisible paper to the
 * trash. Claiming the role is the non-modal answer to the same boundary:
 * Tab still walks out of the card because no focus trap is installed.
 */
const CLAIMING_TAGS = ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A']
const CLAIMING_ROLES =
  '[role="button"], [role="columnheader"], [role="menuitem"], [role="option"], ' +
  // A resize handle owns list navigation and Delete, not just its own arrows.
  // Menu dividers have the same role but no tab stop.
  '[role="tab"], [role="dialog"], [role="separator"][tabindex]'

export function isClaimedFocus(target: unknown): boolean {
  const element = target as FocusElement | null
  if (!element) return false
  if (typeof element.tagName === 'string' && CLAIMING_TAGS.includes(element.tagName.toUpperCase())) {
    return true
  }
  if (element.isContentEditable) return true
  return typeof element.closest === 'function' && !!element.closest(CLAIMING_ROLES)
}

/**
 * Whether a text field owns the key the browser answers for it.
 *
 * `isClaimedFocus` is deliberately wider: a real button or a `menuitem`
 * answers Enter and Space itself, so the table must not also open or delete a
 * paper from that focus. Undo and formatted citation copy are different: the
 * window answers them, and the menu items that offer them now say so with
 * `aria-keyshortcuts`. Guarding those two with `isClaimedFocus` made a
 * focused menu item or toolbar button swallow the very key it advertises,
 * while the original intent was only to leave a search box, a note box or a
 * rename field its own undo and copy.
 *
 * Structural, so this pure rule typechecks in the node project without a DOM lib.
 */
export function isTypingFocus(target: unknown): boolean {
  const element = target as FocusElement | null
  if (!element) return false
  if (typeof element.tagName === 'string' &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName.toUpperCase())) return true
  return !!element.isContentEditable
}

/**
 * Whether a modal dialog is open. `aria-modal="true"` already tells assistive
 * technology that the rest of the window is unavailable, so the window's own
 * shortcut handler has to honour the same boundary: Ctrl+F used to move the
 * caret out of a rename / confirm / batch box and into the library search
 * behind the veil, where the next words typed were silently lost to the
 * dialog. Non-modal cards do not close the window off this way; their own
 * focus claims the list keys through `CLAIMING_ROLES` instead.
 *
 * Structural, so this pure rule typechecks in the node project without a DOM
 * lib and can be checked with a fake document.
 */
export function modalOwnsKeys(doc: { querySelector?: (selector: string) => unknown } | null): boolean {
  return typeof doc?.querySelector === 'function' &&
    !!doc.querySelector('[role="dialog"][aria-modal="true"]')
}

/** Structural, so this pure rule works for React keyboard events without
 *  the node project having to know about React or the DOM. */
export interface ActivationKeyEvent {
  key: string
  repeat: boolean
  target: unknown
  currentTarget: unknown
}

/**
 * A single Enter/Space press on the row itself, not on a child control.
 *
 * The window's global handler guards its own navigation keys against key
 * repeat, but a focused row has to do that for itself: these are divs with
 * `role="button"` / `role="option"`, so a held key used to keep opening the
 * same paper or switching the same pane. Children answer their own keys,
 * hence the target check. The caller still owns preventDefault.
 */
export function isActivationKey(e: ActivationKeyEvent): boolean {
  return e.target === e.currentTarget &&
    !e.repeat &&
    (e.key === 'Enter' || e.key === ' ')
}
