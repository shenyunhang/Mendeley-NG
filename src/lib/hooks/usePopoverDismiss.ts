import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { createPopoverDismiss, type PopoverDismissRules } from '../popoverDismiss'

/**
 * Dismissal for a non-modal floating card. The decision itself lives in
 * `popoverDismiss.ts`; this hook only turns window events into its inputs.
 *
 * Capture on `pointerdown`, like `MenuButton`: pressing a second toolbar
 * button closes this card before that button opens its own, so two cards
 * cannot hang over the table at once. This listener is installed by the card's
 * own effect, so the press that opened it happened before it existed and
 * cannot dismiss it in the same click. `pointerover` lets a mouse on a hybrid
 * machine take back the "leave closes the card" rule after a finger used it.
 *
 * `onClose` from the toolbar is an inline arrow and changes on every render;
 * the live ref keeps this listener installed once for the card's lifetime
 * instead of removing and re-adding it on each keystroke in the search box.
 * `focusout` on the card covers the one departure a pointer cannot see: Tab
 * walking out of a non-modal dialog. Returns the `onMouseLeave` handler for
 * the card's root element.
 */
export function usePopoverDismiss(
  anchor: RefObject<HTMLElement>,
  card: RefObject<HTMLElement>,
  onClose: () => void
): () => void {
  // `useRef(x)` evaluates x on every render even though only the first value
  // is kept. The cards sit in the toolbar, which re-renders on each search
  // keystroke, so build the rules once like `useFlashMessage` does.
  const rules = useRef<PopoverDismissRules>(null!)
  if (!rules.current) rules.current = createPopoverDismiss()
  const closeLive = useRef(onClose)
  closeLive.current = onClose
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      const insideCard = !!t && !!card.current && card.current.contains(t)
      const insideAnchor = !!t && !!anchor.current && anchor.current.contains(t)
      if (rules.current.press(e.pointerType, insideCard, insideAnchor)) closeLive.current()
    }
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') rules.current.pointer('mouse')
    }
    // `focusout` bubbles from every control in the card. The cards stay in
    // the overlay stack until they close, so a card left by Tab would still
    // own the next Escape and eat a press meant for the control now focused.
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null
      const insideCard = !!next && !!card.current && card.current.contains(next)
      if (rules.current.focus(insideCard)) closeLive.current()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerover', onOver, true)
    card.current?.addEventListener('focusout', onFocusOut)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerover', onOver, true)
      card.current?.removeEventListener('focusout', onFocusOut)
    }
  }, [anchor, card])
  return useCallback(() => {
    if (rules.current.leave()) closeLive.current()
  }, [])
}
