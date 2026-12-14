/**
 * The `<option>` list of the document-type select.
 *
 * The vocabulary is fixed, so the only thing that changes the labels is the
 * interface language. Translating all thirteen of them inside the render of
 * a panel that owns nine pieces of local state meant thirteen dictionary
 * lookups for every keystroke in any metadata field.
 */
import { DOC_TYPES, DOC_TYPE_LABELS } from './doctypes'
import type { Translator } from './i18n'

export interface DocTypeOption {
  value: string
  label: string
}

export function docTypeOptions(t: Translator): DocTypeOption[] {
  return DOC_TYPES.map((value) => ({ value, label: t(DOC_TYPE_LABELS[value] ?? value) }))
}
