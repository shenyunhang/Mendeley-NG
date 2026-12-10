import type { View } from './view'
import type { SearchScope } from './searchScope'

export type ViewKind = View['kind']

/**
 * The shortcut sheet is a promise about what the window answers, and two of
 * its rows used to be kept only in the library view.
 *
 * Escape said "关闭当前面板或回到列表", but the handler only knew about the
 * reading view and the reauthorisation sheet. The other six middle-pane views
 * (full text, import, add, duplicates, trash, annotations) each had a mouse
 * close button and no key to press, so the advertised way out needed a
 * pointer exactly where a keyboard reader was most likely to reach for it.
 *
 * The list shortcuts were worse than merely missing: they stayed live while
 * the table was not mounted. A Delete in the trash view moved a paper the
 * reader could not see into that very trash, and Ctrl+A selected every row of
 * an invisible table. `filteredRef` and `navRef` are global handles, so the
 * handler has to say which view owns them rather than trusting that they
 * happen to point at something on screen.
 *
 * These are pure facts about a view, so the wiring in App.tsx and the promise
 * in shortcutHelp.ts can be checked against the same rule.
 */
export function viewOwnsEscape(kind: ViewKind): boolean {
  return kind !== 'library'
}

export function libraryKeysActive(kind: ViewKind): boolean {
  return kind === 'library'
}

/**
 * The library view still owns the window when the middle pane is the
 * references panel, but the document table is not mounted there. `filteredRef`
 * and `navRef` are global handles, so a Delete in that panel moved a paper
 * the reader could not see into the trash, Ctrl+A selected invisible rows,
 * and Enter on a reference hit was answered a second time with the stale
 * `selected` — overwriting the pane the hit had just opened.
 *
 * Scope is a render value, not a view change, so the key handler reads it
 * from a ref instead of rebuilding the window listener on every selector
 * change. This rule is the single answer for both the handler and the
 * shortcut sheet's tests.
 */
export function listKeysHaveOwner(kind: ViewKind, scope: SearchScope): boolean {
  return libraryKeysActive(kind) && scope !== 'references'
}

/** What leaving a middle-pane view owes the rest of the window.
 *
 *  Every close button had its own copy of this. Sharing the rule is what lets
 *  Escape leave the body search without stranding the selector on 正文 over a
 *  table that is matching catalogue fields, and leave the trash without a
 *  selection pointing at a record that is no longer on screen.
 */
export interface LeaveViewEffects {
  closeSetup: boolean
  resetBodyScope: boolean
  clearTrashSelection: boolean
}

export function leaveViewEffects(kind: ViewKind): LeaveViewEffects {
  return {
    closeSetup: kind === 'reauthorize',
    resetBodyScope: kind === 'fulltext',
    clearTrashSelection: kind === 'trash'
  }
}
