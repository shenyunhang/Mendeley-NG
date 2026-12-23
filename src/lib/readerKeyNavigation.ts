/**
 * Which page a key on the reading pane asks for.
 *
 * The README promises that PageUp/PageDown/Space/←→/Home/End page through a
 * paper once the reading area has focus. The pane's own key handler answered
 * most of that, but `ArrowLeft` had no branch at all, so a keyboard reader
 * could move forward with `→` and had no key to come back with; `ArrowRight`
 * answered even in the continuous column, where the comment above the handler
 * says arrow keys belong to the browser's small scroll. Five keys shared one
 * `+1` expression and the one backward answer lived inside a ternary about
 * Space, so adding the missing direction meant writing a fourth copy of the
 * same condition.
 *
 * One pure rule owns the table. `null` means the pane must leave the key
 * alone; any other answer is passed to `goPage`, which clamps it to the paper
 * that is actually open. `repeat` is deliberately not consulted: holding
 * PageDown is a way of reading, and suppressing it would make the keyboard
 * slower than the scroll wheel.
 *
 * No React, no DOM, no pdf.js: the shape is a plain key descriptor so the
 * whole grid can be tested without synthesising keyboard events.
 */
export interface PaneKey {
  key: string
  shiftKey?: boolean
}

/** The keys the pane really answers, in `aria-keyshortcuts` notation.
 *
 *  The same pure table owns both halves: in the continuous column the four
 *  arrows are the browser's small scroll, so `panePageForKey` answers `null`
 *  for them. A static attribute kept announcing them to assistive technology
 *  as paging keys the focused pane would silently ignore. */
export function paneAccessibleKeys(continuous: boolean): string {
  const always = ['PageUp', 'PageDown', 'Space', 'Shift+Space', 'Home', 'End']
  return continuous
    ? always.join(' ')
    : [...always.slice(0, 4), 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].join(' ')
}

/** The page the key asks for, or null when the pane does not claim it. */
export function panePageForKey(
  e: PaneKey,
  current: number,
  numPages: number,
  continuous: boolean
): number | null {
  switch (e.key) {
    case 'Home': return 1
    case 'End': return numPages || 1
    case 'PageUp': return current - 1
    case 'ArrowLeft':
      return continuous ? null : current - 1
    case ' ':
      if (e.shiftKey) return current - 1
      return current + 1
    case 'PageDown': return current + 1
    case 'ArrowRight':
      // In the column all four arrows are small native scrolls, not jumps of
      // a whole page; the left arrow above and the up/down pair below agree.
      return continuous ? null : current + 1
    case 'ArrowDown':
      return continuous ? null : current + 1
    case 'ArrowUp':
      return continuous ? null : current - 1
    default: return null
  }
}
