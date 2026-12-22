/**
 * A legal-document type is not a piece of developer vocabulary.
 *
 * `safeType` accepts four values that `DOC_TYPES` deliberately leaves out of
 * the type dropdown: statute, case, bill and hearing. Those values come back
 * from the cloud on papers that were created in Mendeley Desktop or through
 * the API, and `candidateTypeLabel` used `DOC_TYPE_LABELS[type] ?? type`, so
 * the trash detail line and the badge printed `statute` verbatim. In an
 * English interface it stayed `statute` too, because that string is not a
 * dictionary key. `candidateSourceLabel` had already established the rule —
 * an unknown catalogue value gets a plain name — but the type branch did not
 * follow it.
 *
 * The dropdown and its thirteen options are left alone: adding a value there
 * would let a reader PATCH a legal type over an existing one by accident.
 * This module only names what is already on the record, and an unrecognised
 * future value gets the same plain name instead of an internal identifier.
 *
 * Pure: the translator is injected, no React and no IPC.
 */
import { DOC_TYPE_LABELS } from './doctypes'
import type { Translator } from './i18n'

/** The four accepted types the editing dropdown cannot offer. */
export const EXTRA_TYPE_LABELS: Record<string, string> = {
  statute: '法规',
  case: '判例',
  bill: '法案',
  hearing: '听证记录'
}

/** Any other type the cloud may start answering with. */
export const UNKNOWN_TYPE_LABEL = '其他类型'

/** One plain-language label for every type a record can carry. */
export function docTypeLabel(type: string | null | undefined, t: Translator): string {
  if (!type) return ''
  return t(DOC_TYPE_LABELS[type] ?? EXTRA_TYPE_LABELS[type] ?? UNKNOWN_TYPE_LABEL)
}
