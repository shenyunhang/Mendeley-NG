import { clampToRange } from './clamp'

/**
 * The interface font size is the root `--ui-fs`, so it scales every rem in
 * the window at once. An out-of-range value from a hand-edited or half
 * written config.json does not just make the text big: at 500px the fixed
 * 46px toolbar clips every button, and at a negative value the rem sizes
 * collapse to nothing, leaving no readable control to fix it from.
 *
 * The same bounds govern the stepper, the restored value and the config
 * write policy, so a value that cannot be shown cannot be persisted either.
 */
export const MIN_FONT_SIZE = 11
export const MAX_FONT_SIZE = 24
export const DEFAULT_FONT_SIZE = 15

/** A finite number inside the usable range, or the normal starting size. */
export function restoredFontSize(raw: unknown, fallback = DEFAULT_FONT_SIZE): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return clampToRange(raw, MIN_FONT_SIZE, MAX_FONT_SIZE)
}

export function isAllowedFontSize(value: unknown): boolean {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= MIN_FONT_SIZE
    && value <= MAX_FONT_SIZE
}
