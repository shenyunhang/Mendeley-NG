/**
 * A clipped label has to say that it was clipped.
 *
 * Several heads in the app cut a title, a citation key or a folder path with
 * a bare `slice()`. The tooltip still carries the full string, but the visible
 * text gives no hint that it is a prefix (or, for a path, a suffix), so a
 * long paper title looks like a genuinely short one and two papers whose
 * titles share a first 60 characters become indistinguishable. A one-character
 * ellipsis is the whole fix; keeping it in one pure rule stops the five call
 * sites from drifting into five different ideas of "truncated".
 *
 * The length is measured in UTF-16 code units, exactly like `slice()` was.
 * Clip at a code-unit boundary is what the old code did too; these are labels
 * with a CSS ellipsis behind them and a full-value tooltip on top, not text
 * the reader is expected to copy out of the head.
 *
 * Pure: no Electron, no filesystem, no clock, no React.
 */

export const CLAMP_ELLIPSIS = '…'

function bound(max: number): number {
  if (Number.isNaN(max)) return 0
  if (max === Infinity) return Number.MAX_SAFE_INTEGER
  return Math.max(0, Math.floor(max))
}

/** Keep the first `max` code units, appending an ellipsis only when something
 *  was actually removed. An empty bound keeps just the ellipsis for a
 *  non-empty string, so a degenerate call can never show a bare empty badge. */
export function clampText(text: string, max: number): string {
  const n = bound(max)
  if (text.length <= n) return text
  return text.slice(0, n) + CLAMP_ELLIPSIS
}

/** Keep the last `max` code units: the end of a folder path is the part that
 *  names the folder, and an ellipsis in front says the beginning is missing. */
export function clampTail(text: string, max: number): string {
  const n = bound(max)
  if (text.length <= n || n === 0) return text.length > 0 && n === 0 ? CLAMP_ELLIPSIS : text
  return CLAMP_ELLIPSIS + text.slice(-n)
}
