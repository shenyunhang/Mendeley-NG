import { useEffect, type RefObject } from 'react'
import { FOCUSABLE, nextFocusIndex, shouldHandoffFocus } from '../focusTrap'

/**
 * Keep the keyboard in one dialog and give it back when the dialog goes.
 *
 * A modal that does not take focus leaves the reader typing into the window
 * behind it; one that does not restore it drops the caret on `document.body`
 * when the box closes, so the next Tab starts again at the top of the app.
 * `initial` is for the box that must open on 取消 or on its text field rather
 * than on the first control in document order.
 *
 * The listener is on the dialog, not on window: other layers keep their own
 * Escape and shortcut rules, and a Tab that belongs to them is not ours to
 * take.
 */
export function useDialogFocus(
  dialog: RefObject<HTMLElement>,
  initial?: RefObject<HTMLElement>
): void {
  useEffect(() => {
    const box = dialog.current
    if (!box) return
    const previous = document.activeElement as HTMLElement | null
    const stops = () =>
      Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => !n.hasAttribute('disabled') && n.tabIndex >= 0
      )
    ;(initial?.current ?? stops()[0])?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const nodes = stops()
      if (!nodes.length) {
        e.preventDefault()
        box.focus()
        return
      }
      const at = nodes.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      const next = nextFocusIndex(nodes.length, at, e.shiftKey)
      nodes[next < 0 ? 0 : next]?.focus()
    }
    box.addEventListener('keydown', onKeyDown)
    return () => {
      box.removeEventListener('keydown', onKeyDown)
      // The node that opened the box may itself have been unmounted by the
      // action that closed it; focus() on a detached node is a harmless no-op.
      // Only take the focus back when closing left it with nobody: a veil press
      // or a layer opened on top may already have moved it to another control,
      // and restoring `previous` then would steal that control's focus.
      if (shouldHandoffFocus(document.activeElement as HTMLElement | null)) {
        if (previous?.isConnected) previous.focus()
      }
    }
  }, [dialog, initial])
}
