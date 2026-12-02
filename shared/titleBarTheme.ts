/**
 * The one copy of the custom chrome's geometry and colours.
 *
 * The native frame is hidden on Windows and the min/max/close buttons are
 * drawn in the page, so their glyph colour comes straight from --fg.  The
 * main process still needs the --bg-2 value for the pre-render window
 * background, and the 46px height keeps the button row level with the
 * toolbar.  tests/title-bar-theme.test.ts checks that the CSS still matches.
 */
import type { Theme } from './types'

/** The single chrome row is the toolbar itself.  Its height has to match
 *  .toolbar's fixed height so the OS-drawn min/max/close controls line up. */
export const TITLE_BAR_HEIGHT = 46

export interface TitleBarColors {
  /** Pre-render window background; mirrors --bg-2. */
  color: string
  /** Glyph colour of the in-page window buttons; mirrors --fg. */
  symbolColor: string
  /** Height of the one chrome row, shared by the toolbar and the buttons. */
  height: number
}

export function titleBarColorsFor(theme?: 'dark' | 'light'): TitleBarColors {
  return theme === 'light'
    ? { color: '#ffffff', symbolColor: '#1c1e21', height: TITLE_BAR_HEIGHT }
    : { color: '#212121', symbolColor: '#e8e8e8', height: TITLE_BAR_HEIGHT }
}

/** Resolve a stored preference against what the OS is using right now.
 *  'system' never reaches the stylesheet: it becomes one of the two existing
 *  palettes, so the CSS keeps exactly two --bg-2 / --fg definitions. */
export function resolveTheme(
  theme: Theme | undefined,
  systemDark: boolean
): 'dark' | 'light' {
  if (theme === 'light') return 'light'
  if (theme === 'dark') return 'dark'
  return systemDark ? 'dark' : 'light'
}
