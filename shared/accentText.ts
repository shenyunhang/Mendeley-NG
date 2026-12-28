/**
 * A system accent is an inline `--accent` override, and every accent-derived
 * token is a `color-mix()` of it. `--accent-text` is not: both palettes pin it
 * to a solid ink calibrated against one wash each (`#7cc7f5` on the dark
 * `--accent-soft`, `#175f9e` on the light pressed-button wash). An OS accent
 * recolours those washes but leaves the ink alone, so a cool-but-dark accent
 * such as `#0078d4` put its own colour on its own 16% wash at 2.96:1, and a
 * saturated light-theme accent dropped the fixed ink to 4.07:1 on the 26%
 * pressed wash. Both are below WCAG 1.4.3 for the 13px badge and button text
 * that uses this token.
 *
 * This rule answers the ink that goes with an accent instead of guessing a
 * second palette: lighten toward white on dark wells, darken toward the paper
 * ink on light wells, and take the first candidate that clears the same 4.5:1
 * floor the static tokens were chosen for. `null` means no candidate can, in
 * which case the caller keeps the palette's own accent rather than shipping a
 * colour that cannot be read.
 *
 * Pure: no Electron, no DOM, no CSS imports. The wells are the exact tokens
 * in `src/styles/base.css`, written here so a change to either is a change to
 * a checked rule rather than a silent drift between the theme and the hook.
 */

export const DARK_ACCENT_WELL = '#182430'
export const LIGHT_PRESSED_WELL = '#ffffff'
export const DARK_ACCENT_TEXT_BASE = '#7cc7f5'
export const LIGHT_ACCENT_TEXT_BASE = '#175f9e'
export const PAPER_INK = '#08131f'
export const WHITE = '#ffffff'
/** WCAG 1.4.3 for normal-size text; the static tokens hold the same floor. */
export const ACCENT_TEXT_MIN_CONTRAST = 4.5

type Rgb = readonly [number, number, number]

function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(rgb: Rgb): string {
  return '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v)))
    .toString(16).padStart(2, '0')).join('')
}

/** `amount` of `front` composited over `back`, in sRGB bytes. */
function mix(front: Rgb, back: Rgb, amount: number): Rgb {
  const a = Math.max(0, Math.min(1, amount))
  return [
    front[0] * a + back[0] * (1 - a),
    front[1] * a + back[1] * (1 - a),
    front[2] * a + back[2] * (1 - a)
  ]
}

function luminance(rgb: Rgb): number {
  const channel = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

/** WCAG contrast of two opaque hex colours; 1 for identical, 21 for black/white. */
export function accentContrast(a: string, b: string): number {
  const x = parseHex(a)
  const y = parseHex(b)
  if (!x || !y) return 1
  const hi = Math.max(luminance(x), luminance(y))
  const lo = Math.min(luminance(x), luminance(y))
  return (hi + 0.05) / (lo + 0.05)
}

/** The darkest wash this ink has to sit on for the resolved palette. */
export function accentWash(accent: string, dark: boolean): string {
  const front = parseHex(accent)
  const back = parseHex(dark ? DARK_ACCENT_WELL : LIGHT_PRESSED_WELL)
  if (!front || !back) return dark ? DARK_ACCENT_WELL : LIGHT_PRESSED_WELL
  return toHex(mix(front, back, dark ? 0.16 : 0.26))
}

/**
 * The ink to write as an inline `--accent-text` next to an inline `--accent`.
 * Returns null when the accent cannot carry readable text at all; the caller
 * then drops the override and keeps the palette accent.
 */
export function accentTextFor(accent: string, dark: boolean): string | null {
  const front = parseHex(accent)
  if (!front) return null
  const wash = accentWash(accent, dark)
  const base = parseHex(dark ? DARK_ACCENT_TEXT_BASE : LIGHT_ACCENT_TEXT_BASE)!
  const other = parseHex(dark ? WHITE : PAPER_INK)!
  // `amount` is how much of the calibrated base ink survives; lowering it
  // moves toward white on a dark well and toward the paper ink on a light one.
  const amounts = dark ? [1, 0.55, 0.3, 0.12, 0] : [1, 0.8, 0.55, 0.25, 0]
  const candidates = dark
    ? amounts.map((t) => mix(base, other, t))
    : amounts.map((t) => mix(base, other, 1 - t))
  // On a dark well the override should still look like the OS accent, so the
  // accent itself joins the ladder before the neutral fallbacks.
  const ordered = dark ? [front, ...candidates] : candidates
  for (const c of ordered) {
    const hex = toHex(c)
    if (accentContrast(hex, wash) >= ACCENT_TEXT_MIN_CONTRAST) return hex
  }
  return null
}
