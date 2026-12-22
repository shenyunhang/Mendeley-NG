/**
 * Which menu item a key press means.
 *
 * A dropdown that has `role="menu"` on it is a promise to keyboard readers
 * that the arrow keys work. Ours rendered buttons with no key handling at
 * all, so Tab was the only way through and Escape was the only key that did
 * anything. A reader who had opened 导出 from the keyboard had to leave the
 * keyboard to choose an item — or press Enter on the first one by accident.
 *
 * Separators, disabled choices and the count note are not stops: a disabled
 * button cannot be focused, and landing on one would make the arrow key look
 * broken. Movement wraps, which is what a short menu wants, and `null` means
 * the key belongs to whatever is under the menu (typing, shortcuts, Tab).
 *
 * The rule is a pure function of the items and the key, so the navigation is
 * checkable without a DOM and cannot disagree between two dropdowns.
 */

export interface NavigableMenuItem {
  disabled?: boolean
  sep?: boolean
  /** A line of information, not a choice. */
  note?: boolean
}

/** Why a menu is going away. A press on another control has already decided
 *  where focus belongs; every other close removes the focused menuitem from
 *  the DOM and owes the keyboard reader their place back. */
export type MenuCloseReason =
  | 'escape'
  | 'choice'
  | 'tab'
  | 'scroll'
  | 'resize'
  | 'outside'

export function menuCloseReturnsFocus(reason: MenuCloseReason): boolean {
  return reason !== 'outside'
}

export type MenuKeyAction =
  | 'close'
  | 'activate'
  | 'next'
  | 'previous'
  | 'first'
  | 'last'

/** The keys `menuKeyAction` answers, in `aria-keyshortcuts` notation, so the
 *  open menu announces the same set its handler owns. */
export const MENU_ACCESSIBLE_KEYS = 'ArrowUp ArrowDown Home End Enter Escape'

export function menuKeyAction(key: string): MenuKeyAction | null {
  switch (key) {
    case 'Escape': return 'close'
    case 'Enter':
    case ' ': return 'activate'
    case 'ArrowDown': return 'next'
    case 'ArrowUp': return 'previous'
    case 'Home': return 'first'
    case 'End': return 'last'
    default: return null
  }
}

/** Indices a keyboard reader can actually land on, in visual order. */
export function selectableMenuIndices<T extends NavigableMenuItem>(items: T[]): number[] {
  const out: number[] = []
  items.forEach((it, i) => {
    if (!it.sep && !it.note && !it.disabled) out.push(i)
  })
  return out
}

/**
 * The index to focus next. `-1` from `current` means no item owns the key
 * yet, so `next` and `first` agree on the first choice and `previous` and
 * `last` agree on the last one, the way a desktop menu opens.
 */
export function nextMenuIndex<T extends NavigableMenuItem>(
  items: T[],
  current: number,
  action: Exclude<MenuKeyAction, 'close' | 'activate'>
): number {
  const stops = selectableMenuIndices(items)
  if (!stops.length) return -1
  if (action === 'first') return stops[0]
  if (action === 'last') return stops[stops.length - 1]
  const at = stops.indexOf(current)
  if (at < 0) return action === 'next' ? stops[0] : stops[stops.length - 1]
  const step = action === 'next' ? 1 : -1
  return stops[(at + step + stops.length) % stops.length]
}
