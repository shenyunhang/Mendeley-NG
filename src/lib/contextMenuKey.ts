/**
 * The row menu promised by `aria-haspopup="menu"` used to be reachable only
 * with a mouse. Chromium does not turn the context-menu key or Shift+F10
 * into React's `onContextMenu`, so a keyboard reader was told a menu existed
 * and then given no key that could open it.
 *
 * These two rules keep the answer in one place: the two row components both
 * need the same key test and the same screen point, and the menu's existing
 * focus-return logic expects an anchor that looks like the mouse event it
 * already receives.
 */

export interface ContextMenuKeyLike {
  key: string
  shiftKey?: boolean
}

/** The two key combinations every desktop platform maps to "show context menu". */
export function isContextMenuKey(e: ContextMenuKeyLike): boolean {
  return e.key === 'ContextMenu' || (e.shiftKey === true && e.key === 'F10')
}

/** The shape `openRowMenu` needs. A React mouse event satisfies it as-is. */
export interface RowMenuAnchor {
  clientX: number
  clientY: number
  preventDefault: () => void
}

/** Where the card should appear when the keyboard asked for it. A mouse gets
 *  the press point; a key has no point, so take the top-left of the focused
 *  row, inset just enough that the card's first item is over that row. */
export function rowMenuAnchorFor(
  target: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } } | null
): RowMenuAnchor {
  const rect = target?.getBoundingClientRect()
  return {
    clientX: rect ? Math.round(rect.left + Math.min(24, rect.width / 2)) : 0,
    clientY: rect ? Math.round(rect.top + Math.min(20, rect.height / 2)) : 0,
    preventDefault: () => {}
  }
}
