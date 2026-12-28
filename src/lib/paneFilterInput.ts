import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { isComposingKey } from './compositionKey'
import { atInputCap, clipInputText } from './inputCeiling'

/**
 * The three local filter boxes share one shape of input.
 *
 * Folder tree, trash and all-annotations each filter a local table with
 * `normaliseQuery(value)` and `queryMatches`, and each had a `×` button as
 * the only way to clear. On a keyboard, clearing meant holding Backspace for
 * as long as the phrase or moving focus to that button; the global Escape
 * chain either left the pane or dropped a selection, which is not what a
 * reader with focus inside a filter box asked for.
 *
 * MAX_SEARCH_QUERY is the same cap the two corpus search channels use. These
 * boxes never cross IPC, but their phrase still walks every folder name or
 * every annotation row, and enters `pagingKey`/cache keys on the way; an
 * unbounded paste is an unbounded needle for a synchronous local scan.
 *
 * Pure: no React, no Electron, no clock, no DOM event side effects. The
 * caller decides whether to preventDefault or stopPropagation.
 */

export const PANE_FILTER_CAP = MAX_SEARCH_QUERY

/** The shape of a keyboard event this rule needs, so fixed-input tests do
 *  not have to construct a browser KeyboardEvent. */
export interface PaneFilterKey {
  key: string
  repeat?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  /** An IME composition owns Escape until it is finished. React's synthetic
   *  event does not put `isComposing` on the top level: see below. */
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}

/** One Escape press clears one local filter. A repeat is the same press held
 *  down, a shortcut with a modifier belongs to the window, and an active IME
 *  composition uses Escape to cancel itself. */
export function shouldClearPaneFilter(e: PaneFilterKey): boolean {
  // All four call sites pass React's synthetic KeyboardEvent, which copies
  // key/repeat/modifiers but not isComposing or keyCode: those live on
  // nativeEvent, and older Chromium answers with keyCode 229. Reading only
  // `e.isComposing` let a CJK reader's "cancel candidate" Escape clear the
  // whole filter and stopPropagation before the global composition guard
  // ever saw the key. isComposingKey accepts both shapes.
  return e.key === 'Escape' && !e.repeat && !e.altKey && !e.ctrlKey &&
    !e.metaKey && !e.shiftKey && !isComposingKey(e)
}

/**
 * The main search box owns the same Escape while it holds a word. Its `×`
 * was the only way out for a keyboard reader: Ctrl+A then Delete, or a tab
 * to a 26px button. The rule is deliberately the same as the three local
 * filters, including the repeat and IME guards, and the caller still has to
 * stop propagation so one press never also closes a sheet or leaves a view.
 * An empty box lets Escape belong to the overlay stack as before.
 */
export function shouldClearSearchBox(e: PaneFilterKey, hasText: boolean): boolean {
  return hasText && shouldClearPaneFilter(e)
}

/** `maxLength` on the DOM node is the first line; this is the second for a
 *  restored value or an input method that delivers the value whole. */
export function clipPaneFilterText(value: unknown): string {
  return clipInputText(value, PANE_FILTER_CAP).text
}

export function paneFilterAtCap(value: unknown): boolean {
  return atInputCap(value, PANE_FILTER_CAP)
}
