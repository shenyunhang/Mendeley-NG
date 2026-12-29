/**
 * The tooltip on one saved search.
 *
 * A saved search is a virtual folder: its name is what the reader chose, but
 * the conditions it restores are what actually decide which papers appear.
 * The tooltip names those conditions in the interface language, then the
 * reader's own query word exactly as it was typed. The name comes first: the
 * row's own label is ellipsised in a narrow sidebar, so a title made only of
 * conditions left the one thing the reader had actually chosen unreachable
 * by hover, by the touch tooltip and by the keyboard.
 *
 * The rule used to live inside `FolderTree`'s `shownSaved.map`, so every
 * visible row rebuilt a `keys` array, translated every filter and joined the
 * parts again on each App-level render — including the 300ms index progress
 * ticks and every keystroke in the library box. It is pure, so the answer
 * belongs with the saved list and the language, not with the render.
 */
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { SavedSearch } from '../../shared/types'
import { FILTER_LABEL, type ListFilter } from './filters'
import type { Translator } from './i18n'

/** The old inline `searchTip`, plus the reader's own name for the row.
 *  Both pieces of reader data join one hover string, so the same one-line
 *  room the other attribute producers use applies to each of them; the
 *  translated filter names are fixed dictionary words. [推断] */
export function savedSearchTip(s: SavedSearch, t: Translator): string {
  const keys = s.filters?.length ? s.filters : s.starred ? ['star'] : []
  return [boundedSkipSampleName(s.name), boundedSkipSampleName(s.query),
    ...keys.map((k) => t(FILTER_LABEL[k as ListFilter]))]
    .filter(Boolean)
    .join(' · ')
}

/** One table for the whole visible saved list. The tooltip only changes when
 *  a saved search or the interface language does, not when the window paints. */
export function savedSearchTips(
  saved: readonly SavedSearch[],
  t: Translator
): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of saved) out.set(s.id, savedSearchTip(s, t))
  return out
}
