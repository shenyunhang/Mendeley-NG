/**
 * Where Tab goes inside a dialog.
 *
 * `aria-modal="true"` tells assistive technology that the rest of the window
 * is unavailable, but by itself it keeps nothing in: Tab walked out of the
 * confirmation box and into the toolbar underneath, where a stray Enter
 * could start the action the box was asking about. A dialog that claims to
 * be modal has to keep the keyboard inside it.
 *
 * The selector covers the controls the app actually puts in a dialog, and
 * excludes disabled ones because a disabled button is not a tab stop. The
 * wrap rule is separate from the DOM so it can be tested on its own.
 */
export const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** `current` is -1 when focus is on the dialog box itself or has escaped. */
export function nextFocusIndex(count: number, current: number, backwards: boolean): number {
  if (count <= 0) return -1
  if (current < 0) return backwards ? count - 1 : 0
  return (current + (backwards ? -1 : 1) + count) % count
}

/**
 * Whether a floating card that just closed left focus with nobody.
 *
 * A non-modal popover takes focus when it opens but does not trap Tab: the
 * point of a card is that the table underneath stays visible and reachable.
 * Its close still has to hand focus back when the focused item was inside the
 * card and is gone with it, otherwise the next Tab starts again at the top of
 * the window and the reader loses their place. If another control or a modal
 * already owns focus, handing it back would steal that focus instead.
 *
 * The shape is structural rather than a DOM node so this rule stays testable
 * in the Node-only unit suite.
 */
export function shouldHandoffFocus(
  active: { isConnected?: boolean; tagName?: string } | null | undefined
): boolean {
  if (!active) return true
  if (active.tagName === 'BODY') return true
  return !active.isConnected
}
