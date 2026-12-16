/**
 * One rule for a citation hotspot that has no hover.
 *
 * The card was built for a mouse: `mouseenter` opens it, `mouseleave`
 * arranges a 260ms hide long enough to reach the "打开" button, and a click
 * turns to the reference list. A finger has none of those. Chromium turns a
 * tap into compatibility mouse events, so the card flickers up on the press
 * and is gone 260ms later; on the way the synthesised click has already thrown
 * the reader to the list, where the card is closed for belonging to a page
 * that was left. The net effect on a tablet is that tapping "[3]" does
 * something the reader did not ask for and never shows the entry.
 *
 * A touch press therefore pins the card to its marker: it stays until the
 * close button, a tap outside, a page change or a second press on the same
 * marker. That second press dismisses it and lets the click through, so
 * "jump to the list" is still reachable with a finger. A different marker
 * replaces the pinned card, and a real mouse taking over clears the pin.
 *
 * Anchors are strings, not elements: the page layers are memoised, and an
 * element identity would keep a torn-down hotspot alive across a page turn.
 * Nothing here touches React, the DOM or Electron.
 */

/** A pen can hover; only a finger needs the tap rule. */
export function isTouchPointer(pointerType: string | undefined): boolean {
  return pointerType === 'touch'
}

/** Stable identity for one rectangle of one marker on one page. */
export function citeHotspotKey(pageNumber: number, markIndex: number, rectIndex: number): string {
  return `${pageNumber}:${markIndex}:${rectIndex}`
}

export type CiteTapDecision = 'mouse' | 'pin' | 'replace' | 'dismiss'

/** What a press on `anchor` should do while `pinned` owns the card. */
export function citeTapDecision(
  pointerType: string | undefined,
  pinned: string | null,
  anchor: string
): CiteTapDecision {
  if (!isTouchPointer(pointerType)) return 'mouse'
  if (pinned === anchor) return 'dismiss'
  return pinned === null ? 'pin' : 'replace'
}

/** A hover from a real pointer on a different marker ends a pinned card. */
export function citeHoverTakesOver(
  pointerType: string | undefined,
  pinned: string | null,
  anchor: string
): boolean {
  return pinned !== null && !isTouchPointer(pointerType) && pinned !== anchor
}

/** The click a touch press synthesises must not also turn to the list. */
export function citeTapBlocksJump(pinned: string | null, anchor: string): boolean {
  return pinned === anchor
}

export interface CiteTapController {
  /** The marker whose card a finger left on screen, or null. */
  pinned(): string | null
  /** Apply a press and answer what the caller should do. */
  tap(pointerType: string | undefined, anchor: string): CiteTapDecision
  /** A hover arrived; a real pointer may take over from a pinned card. */
  hover(pointerType: string | undefined, anchor: string): void
  /** The card was closed by a button, an outside tap or a page change. */
  clear(): void
  /** Whether the click following a press is the press's own echo. */
  blocksJump(anchor: string): boolean
}

export function createCiteTapController(): CiteTapController {
  let pinned: string | null = null
  return {
    pinned: () => pinned,
    tap(pointerType, anchor) {
      const decision = citeTapDecision(pointerType, pinned, anchor)
      if (decision === 'pin' || decision === 'replace') pinned = anchor
      else if (decision === 'dismiss') pinned = null
      return decision
    },
    hover(pointerType, anchor) {
      if (citeHoverTakesOver(pointerType, pinned, anchor)) pinned = null
    },
    clear() {
      pinned = null
    },
    blocksJump(anchor) {
      return citeTapBlocksJump(pinned, anchor)
    }
  }
}
