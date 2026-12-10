import { useEffect, useRef, type RefObject } from 'react'
import { shouldRestorePromptFocus, shouldTakePromptFocus } from '../updatePromptFocus'

/**
 * A named place to start, and the place back when the card goes.
 *
 * The card is `role="dialog"` with `aria-modal="false"`, which does not
 * require a focus trap and must not take Tab away from the library. It still
 * owes keyboard readers an entry point and a way back: without it the card's
 * three buttons were reachable only with a pointer, and pressing one dropped
 * focus on `document.body` so the next Tab restarted at the top of the app.
 *
 * The anchor is the control that held focus when the download finished. That
 * is not a toggle that opened the card, so focus moves into the card only
 * when the reader was not in a control (see `shouldTakePromptFocus`), and is
 * handed back only if it is still in the card or with nobody.
 */
export function useUpdatePromptFocus(card: RefObject<HTMLElement>): void {
  const anchor = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const box = card.current
    if (!box) return
    const active = document.activeElement as HTMLElement | null
    anchor.current = active?.isConnected && active.tagName !== 'BODY' ? active : null
    if (shouldTakePromptFocus(active)) box.focus()
    return () => {
      const now = document.activeElement as HTMLElement | null
      const holds = !!now && (now === box || box.contains(now))
      if (!shouldRestorePromptFocus(now, holds)) return
      if (anchor.current?.isConnected) anchor.current.focus()
    }
  }, [card])
}
