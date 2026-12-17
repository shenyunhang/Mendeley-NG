import { useCallback, useRef } from 'react'

/**
 * The veil of a modal dialog arms itself a moment after it opens.
 *
 * A press on a menu item unmounts the menu and mounts the veil in the same
 * React commit. On a double click, or a fast second press at the same spot,
 * the next `pointerdown` lands on that newly mounted veil and the dialog
 * closes before the reader has seen it. The click looked like it did nothing.
 * A pointer press is what the four veils read: a finger has no `mousedown`
 * until Chromium decides the tap completed, so the touch path needs the same
 * arm delay the mouse path has.
 *
 * The guard is on the dismissal press, not on the dialog's own controls:
 * once the veil has been on screen for one gesture it dismisses normally.
 * No timer and no listener to clean up; the mount time is read once.
 */
export const VEIL_ARM_MS = 300

export function useVeilArm(): () => boolean {
  const openedAt = useRef(performance.now())
  return useCallback(() => performance.now() - openedAt.current >= VEIL_ARM_MS, [])
}
