/**
 * What one virtualised row answers about itself.
 *
 * The catalogue and the search-result cards are two different renderers over
 * the same selection state: one used to write its class string and drag
 * payload inline, the other wrote a verbatim copy. The two answers drifting
 * apart would be a silent bug, because a drag that carries the wrong ids is
 * only noticed after a folder has been changed. Both panes now ask here.
 *
 * A row boundary is only worth having if the props it receives are stable.
 * These functions take the primitives a parent can hand down without
 * allocating an object per render, and the style factory is called inside
 * the memoised row rather than in the parent's map, where a fresh object
 * would defeat the boundary on every keystroke.
 *
 * Pure: no React, no DOM, no Electron, no clock.
 */
import type { CSSProperties } from 'react'
import { MAX_CLOUD_ID_LENGTH, MAX_EXPORT_PLAN_FILES } from '../../shared/ipcInputCaps'

/** The selection classes the two list renderers drew inline. `sel` is the
 *  focused answer, `multi` is membership in the wider selection; a row can
 *  carry both. The base class belongs to the caller. */
export function selectionClassNames(
  base: string,
  selected: boolean,
  picked: boolean
): string {
  return base + (selected ? ' sel' : '') + (picked ? ' multi' : '')
}

/** A drag carries the whole selection when it starts on one of its rows,
 *  otherwise just that row. One selected paper is not a "selection" for this
 *  purpose: the multi array has to hold more than one id. */
/** The exact ceiling the drop target in `FolderTree` applies to this JSON. */
const MAX_DRAGGED_IDS_TEXT = MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3)

export function dragIdsForRow(id: string, picked: boolean, multi: string[]): string[] {
  if (!picked || multi.length <= 1) return [id]
  // The drop target refuses the whole payload when it is longer than the
  // ceiling above and falls back to `text/doc-id`, so producing a longer
  // one silently turns a whole-library drag into a one-paper drag after a
  // multi-megabyte synchronous JSON.stringify on dragstart. Count both the
  // row budget and the real text length here: cloud ids are shorter than
  // their ceiling, so a count alone is not the answer, and 20,000 ids of
  // the maximum length are one bracket over the consumer's constant.
  // Return the very same array whenever it fits, so the two list renderers
  // keep their row identity.
  let text = 2 // the two brackets of the JSON array
  let used = 0
  for (const value of multi) {
    if (used >= MAX_EXPORT_PLAN_FILES) break
    const next = text + (used ? 1 : 0) + value.length + 2
    if (next > MAX_DRAGGED_IDS_TEXT) break
    text = next
    used++
  }
  return used === multi.length ? multi : multi.slice(0, used)
}

/** A virtualiser offset comes from a DOM measurement, so it is an external
 *  number like any pdf.js or IPC answer. React writes this object straight
 *  into inline style; `Math.min`/`Math.max`/`Math.round` carry NaN into
 *  `NaNpx`, and two finite extremes still add up to Infinity. [推断] */
export const MAX_RESULT_CARD_CSS_PX = 1_000_000

/** One normalisation for every offset the virtualiser hands a row, in the
 *  catalogue as well as in the result cards. A bad value collapses to zero
 *  rather than inventing a row height: the virtualiser's own size table is
 *  the authority, and a zero-sized row is invisible while an invented one
 *  would silently shift every row below it. */
export function boundedVirtualCssPx(value: number, height: boolean): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_RESULT_CARD_CSS_PX) return 0
  return height && value <= 0 ? 0 : value
}

/** The container height is a *sum* of measured rows, not one row's offset,
 *  so it needs its own ceiling rather than the single-row one. Chromium stops
 *  laying out past roughly 33 million CSS px; clamping there keeps a legal
 *  long list scrollable while a hand-built NaN/Infinity answer collapses to
 *  zero instead of writing `NaNpx` into the rowgroup. [推断] */
export const MAX_VIRTUAL_TOTAL_CSS_PX = 33_000_000

export function virtualTotalCssPx(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(value, MAX_VIRTUAL_TOTAL_CSS_PX)
}

/** The three numbers the virtualiser owns, in the shape the result card's
 *  absolute positioning expects. Created inside the row component. */
export function resultCardStyle(size: number, start: number): CSSProperties {
  return {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: boundedVirtualCssPx(size, true),
    transform: `translateY(${boundedVirtualCssPx(start, false)}px)`
  }
}
