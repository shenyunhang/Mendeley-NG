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

/**
 * The select's own tooltip, with the label that was just clipped written
 * out in full.
 *
 * The box is 84px wide and the English labels are longer than the Chinese
 * ones; `Abstract only` is the first to be cut. The tooltip used to answer
 * that hover with the control's purpose instead of the value under the
 * cursor, so a reader could not recover the scope they had selected. This is
 * the same rule `citeStyleHint` uses for the citation styles: name, current
 * label, then the explanation. `aria-label` stays the short name.
 */
export function scopeSelectHint(t: Translator, scope: SearchScope): string {
  return t('搜索范围') + ': ' + t(SCOPE_LABEL[scope]) + ' · ' + t('选择这次搜索只查哪个范围')
}
