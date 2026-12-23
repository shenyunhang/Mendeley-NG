/**
 * The search scope a saved search was made in.
 *
 * A saved search used to remember its term, folder, star and every list
 * filter, but not the scope. Reopening a search that was saved under "PDF
 * 正文" or "仅摘要" quietly reset it to "全部字段": the highlighted name and
 * its sidebar badge described a different question from the one on screen.
 * The scope is part of the question, so it belongs in the config row too.
 *
 * Config files written before this field existed simply have no `scope`;
 * those must load exactly as they always did, which is the "all" answer.
 * A hand-edited config can claim any string, so the same whitelist that
 * guards the config boundary is used when restoring one.
 *
 * Pure: no Electron, no React, no clock, no filesystem.
 */

export const SAVED_SEARCH_SCOPES = [
  'all',
  'title',
  'abstract',
  'body',
  'references'
] as const

export type SavedSearchScope = (typeof SAVED_SEARCH_SCOPES)[number]

export const DEFAULT_SAVED_SEARCH_SCOPE: SavedSearchScope = 'all'

export function isSavedSearchScope(value: unknown): value is SavedSearchScope {
  return typeof value === 'string' &&
    (SAVED_SEARCH_SCOPES as readonly string[]).includes(value)
}

/** Restore a scope from untrusted config text, falling back to "all". */
export function savedSearchScopeOr(value: unknown): SavedSearchScope {
  return isSavedSearchScope(value) ? value : DEFAULT_SAVED_SEARCH_SCOPE
}

/** The scope and the middle pane are one decision: restoring a body-scoped
 *  search over the catalogue table would leave the selector claiming "PDF
 *  正文" in front of a list that was never asked about PDF text. */
export function savedSearchScopeOwnsFullText(scope: SavedSearchScope): boolean {
  return scope === 'body'
}
