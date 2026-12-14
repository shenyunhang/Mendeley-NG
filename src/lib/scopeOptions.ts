/**
 * The `<option>` list of the search-scope select.
 *
 * The same five scopes and five labels are used by the search hay, the field
 * filter and the two full-text views. Only the interface language changes the
 * words, so the toolbar builds this once per language instead of once per
 * keystroke in the search box it sits next to.
 */
import { SEARCH_SCOPES, SCOPE_LABEL, type SearchScope } from './searchScope'
import type { Translator } from './i18n'

export interface ScopeOption {
  value: SearchScope
  label: string
}

export function scopeOptions(t: Translator): ScopeOption[] {
  return SEARCH_SCOPES.map((value) => ({ value, label: t(SCOPE_LABEL[value]) }))
}
