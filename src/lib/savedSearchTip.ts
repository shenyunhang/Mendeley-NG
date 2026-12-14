/**
 * The tooltip on one saved search.
 *
 * A saved search is a virtual folder: its name is what the reader chose, but
 * the conditions it restores are what actually decide which papers appear.
 * The tooltip names those conditions in the interface language, then the
 * reader's own query word exactly as it was typed.
 *
 * The rule used to live inside `FolderTree`'s `shownSaved.map`, so every
 * visible row rebuilt a `keys` array, translated every filter and joined the
 * parts again on each App-level render — including the 300ms index progress
 * ticks and every keystroke in the library box. It is pure, so the answer
 * belongs with the saved list and the language, not with the render.
 */
import type { SavedSearch } from '../../shared/types'
import { FILTER_LABEL, type ListFilter } from './filters'
import type { Translator } from './i18n'

/** Byte-for-byte the string the old inline `searchTip` built. */
export function savedSearchTip(s: SavedSearch, t: Translator): string {
  const keys = s.filters?.length ? s.filters : s.starred ? ['star'] : []
  return [s.query, ...keys.map((k) => t(FILTER_LABEL[k as ListFilter]))]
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
