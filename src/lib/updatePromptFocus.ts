/**
 * Focus rules for the card that appears when an update has been downloaded.
 *
 * Unlike the three toolbar cards, this one is not opened by a press. The
 * download finishes in the background, so taking focus unconditionally would
 * pull the caret out of a note being typed and turn a quiet arrival into an
 * interruption — the same reason the card is not a modal veil. A keyboard
 * reader with nothing focused still needs somewhere to land: focusing the
 * card announces its name, and Tab then walks into its three answers.
 *
 * These are structural rules rather than DOM nodes so the behaviour can be
 * checked in the Node-only unit suite.
 */
export interface FocusOwner {
  isConnected?: boolean
  tagName?: string
}

/** Only take focus when nobody useful owns it. */
export function shouldTakePromptFocus(active: FocusOwner | null | undefined): boolean {
  if (!active) return true
  if (active.tagName === 'BODY') return true
  return active.isConnected === false
}

/** Give focus back when the card took it or still holds it, never when a
 *  control outside the card has since been given focus by the reader. */
export function shouldRestorePromptFocus(
  active: FocusOwner | null | undefined,
  cardHoldsFocus: boolean
): boolean {
  if (cardHoldsFocus) return true
  if (!active) return true
  if (active.tagName === 'BODY') return true
  return active.isConnected === false
}
