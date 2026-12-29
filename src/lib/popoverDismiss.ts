/**
 * When a floating card should close, without asking the DOM anything.
 *
 * Three toolbar cards used `onMouseLeave={onClose}` as their only dismissal.
 * That is a mouse-shaped answer to a question a touch screen asks differently:
 * Chromium turns a tap into compatibility mouse events, so `mouseleave` can
 * arrive just as the card opens, and a finger has no "leave" at all -- tapping
 * outside the card does nothing while a card pinned over the table stays there.
 * `first-run.css` already gives those same cards 44px touch rows, so touch is
 * a supported way of using them, not a device we can ignore.
 *
 * The rule is deliberately small: a press outside the card and outside the
 * button it hangs from always closes it, for every pointer kind; leaving the
 * card with a *mouse* still closes it, while a synthetic leave after a touch
 * does not. The latest pointer kind is the only state, so a hybrid machine can
 * go from a finger to a mouse in one press. No React, no DOM, no clock.
 */

export type PopoverPointer = 'mouse' | 'touch'

/** Pens have no hover either, and Chromium gives them the same synthetic
 *  compatibility mouse events as a finger. Everything else is a mouse. */
export function popoverPointer(pointerType: string | undefined | null): PopoverPointer {
  return pointerType === 'touch' || pointerType === 'pen' ? 'touch' : 'mouse'
}

/** The button that opened the card is inside the card's boundary in spirit:
 *  its own `onClick` toggles the card off, so dismissing here as well would be
 *  two answers to one press. */
export function popoverPressCloses(insideCard: boolean, insideAnchor: boolean): boolean {
  return !insideCard && !insideAnchor
}

/** Only a real mouse has a "leave" worth answering. */
export function popoverLeaveCloses(kind: PopoverPointer): boolean {
  return kind === 'mouse'
}

/** The cards are non-modal by design: Tab is not trapped, and `usePopoverFocus`
 *  starts on the card's root. A keyboard reader who Tabs past the last control
 *  has left the card even though no pointer was pressed and no mouse left it.
 *  Only focus that stays inside the card is a card-internal move. The anchor
 *  is outside the card's boundary here: its own press toggles the card, but
 *  focus reaching it by keyboard is a departure, not a dismissal press. */
export function popoverFocusCloses(insideCard: boolean): boolean {
  return !insideCard
}

export interface PopoverDismissRules {
  /** A pointer was seen: remember what kind of device owns the next leave. */
  pointer: (pointerType: string | undefined | null) => void
  /** A press landed in capture. True means the caller should close. */
  press: (pointerType: string | undefined | null, insideCard: boolean, insideAnchor: boolean) => boolean
  /** React's `onMouseLeave` fired. True means the caller should close. */
  leave: () => boolean
  /** Focus left a descendant of the card. True means the caller should close. */
  focus: (insideCard: boolean) => boolean
}

export function createPopoverDismiss(): PopoverDismissRules {
  let kind: PopoverPointer = 'mouse'
  return {
    pointer: (type) => {
      kind = popoverPointer(type)
    },
    press: (type, insideCard, insideAnchor) => {
      kind = popoverPointer(type)
      return popoverPressCloses(insideCard, insideAnchor)
    },
    leave: () => popoverLeaveCloses(kind),
    focus: (insideCard) => popoverFocusCloses(insideCard)
  }
}
