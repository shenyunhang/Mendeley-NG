import { clampToRange } from './clamp'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, restoredFontSize } from './fontSize'

/**
 * One press of the font-size shortcut, with nowhere to go answering null.
 *
 * Ctrl / Cmd with = or - is a repeatable key. Holding it at the smallest or
 * largest size used to still set state and send `config:set` for every repeat,
 * even though `clampToRange` returned the size already on screen: a render of
 * the whole window and a synchronous settings write for each auto-repeat
 * event. The keyboard handler reads the live size from a ref, so it needs a
 * rule that says "nothing to do" instead of a value that happens to be equal.
 * A broken persisted size is restored first, exactly as the hook does on
 * hydration, so a hand-edited config cannot make a press jump to an absurd
 * size.
 *
 * Pure: no React, no Electron, no clock.
 */
export function nextFontSize(current: number, delta: number): number | null {
  const next = clampToRange(restoredFontSize(current) + delta, MIN_FONT_SIZE, MAX_FONT_SIZE)
  return next === restoredFontSize(current) ? null : next
}
