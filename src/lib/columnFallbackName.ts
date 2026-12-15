/**
 * The single word every surface uses for a column whose definition has no
 * visible label.
 *
 * `COLUMNS` gives the icon-only `pdf` column `label: ''` on purpose: its
 * header is a glyph, not a word. But the four header sentences, the column
 * card and saved-view tooltips still need a name to interpolate. The header
 * used to answer `此列` while the two picker cards answered `PDF`, so the
 * same column was called "this column" in one tooltip and "PDF" in the card
 * that names it. A vague pronoun is also worse guidance than the column's
 * own name when a reader is dragging a 26px-wide grip.
 *
 * `PDF` needs no dictionary entry: the English translator falls back to its
 * input, and the Chinese one has no Chinese spelling for the format name.
 *
 * Pure: no React, no DOM, no Electron, no clock.
 */
import type { Translator } from './i18n'

/** The name shared by the header, the column card and saved-view titles. */
export const COLUMN_FALLBACK_NAME = 'PDF'

/** Translate a definition's label, or fall back to the icon column's name. */
export function columnFallbackName(label: string | undefined, t: Translator): string {
  return t(label || COLUMN_FALLBACK_NAME)
}
