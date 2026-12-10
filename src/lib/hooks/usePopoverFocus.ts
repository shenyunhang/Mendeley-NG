import { useEffect, type RefObject } from 'react'
import { shouldHandoffFocus } from '../focusTrap'

/**
 * Focus for a floating card that is not a modal.
 *
 * The three toolbar cards are `role="dialog"` without `aria-modal`: the
 * table underneath must stay visible and reachable while a switch is thrown,
 * so Tab is not trapped here the way `useDialogFocus` traps it for a modal.
 * What they still owe a keyboard reader is a named place to start and their
 * place back when they go. Opening one from the keyboard used to leave focus
 * on the toolbar button; the next Tab walked along the bar rather than into
 * the card, so the card's own controls were reachable only with a pointer.
 *
 * The card itself is the first stop (`tabIndex={-1}`), because focusing its
 * first button would announce a command rather than the dialog's name. Tab
 * then moves naturally into its controls and out again, which is the whole
 * difference between a popover and a modal.
 */
export function usePopoverFocus(
  anchor: RefObject<HTMLElement>,
  card: RefObject<HTMLElement>
): void {
  useEffect(() => {
    const box = card.current
    if (!box) return
    box.focus()
    return () => {
      const active = document.activeElement as HTMLElement | null
      if (shouldHandoffFocus(active)) anchor.current?.focus()
    }
  }, [anchor, card])
}
