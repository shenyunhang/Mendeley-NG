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
export function dragIdsForRow(id: string, picked: boolean, multi: string[]): string[] {
  return picked && multi.length > 1 ? multi : [id]
}

/** The three numbers the virtualiser owns, in the shape the result card's
 *  absolute positioning expects. Created inside the row component. */
export function resultCardStyle(size: number, start: number): CSSProperties {
  return {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: size,
    transform: `translateY(${start}px)`
  }
}
