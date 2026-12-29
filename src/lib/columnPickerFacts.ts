import type { SavedView } from '../../shared/types'
import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../../shared/skipSample'
import { columnFallbackName } from './columnFallbackName'
import { COL_BY_KEY, type ColKey } from './columns'
import type { Translator } from './i18n'

/**
 * The two derived answers the column card needs, kept out of its render body.
 *
 * The card hangs from a button in the toolbar, so every keystroke in the
 * library search box re-renders it while it is open. The old body answered
 * "is this column on, and where" with `cols.includes` plus `cols.indexOf`
 * for each of the eleven rows, translated five labels per row, and built each
 * saved view's long tooltip from a `map` + `join` + a dictionary lookup per
 * column. None of that can change while `cols`, `views` or the language are
 * the same, so both answers now belong to `useMemo` over a pure rule.
 *
 * Pure: no React, no Electron, no filesystem, no clock.
 */

/** Column key -> its position in the visible order. An absent key is off. */
export function columnPickerIndex(cols: readonly ColKey[]): Map<ColKey, number> {
  const index = new Map<ColKey, number>()
  // First position wins, the same answer `cols.indexOf` gave. A config
  // written by hand can repeat a key; giving the last position to the map
  // would move that column's up/down arrows for no visible reason.
  for (let i = 0; i < cols.length; i++) {
    if (!index.has(cols[i]!)) index.set(cols[i]!, i)
  }
  return index
}

/** The word a saved view's column key is shown as, including the PDF
 *  fallback for a key a config written by hand might still carry. */
export function savedViewColumnLabel(key: string, t: Translator): string {
  return columnFallbackName(COL_BY_KEY.get(key as ColKey)?.label, t)
}

/** `${v.name} · 标题 · 作者 · …`, the same string for `title` and for tests.
 *  The name is the reader's own data and is never translated. */
export function savedViewTitle(v: SavedView, t: Translator): string {
  // The name and the column keys come from a config the reader may have
  // edited by hand. A saved view can only name the visible columns, so both
  // prefixes are above every real view while keeping one tooltip bounded.
  // [推断] A hand-built view with a megabyte-long name or thousands of keys
  // needs a hand-built config file to reach this rule.
  const name = boundedSkipSampleName(v.name)
  const cols = Array.isArray(v.cols) ? v.cols.slice(0, MAX_CLOUD_BODY_ARRAY) : []
  return `${name} · ${cols.map((k) => savedViewColumnLabel(k, t)).join(' · ')}`
}

/** One tooltip per view id, so the render body does no string work at all.
 *  Duplicate ids keep the last answer, matching React's last-key-wins. */
export function savedViewTitles(views: readonly SavedView[], t: Translator): Map<string, string> {
  const out = new Map<string, string>()
  for (const v of views) out.set(v.id, savedViewTitle(v, t))
  return out
}
