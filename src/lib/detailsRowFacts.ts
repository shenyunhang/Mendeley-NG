import type { Doc } from '../../shared/types'
import type { Translator } from './i18n'

/**
 * The answers behind one row of the details pane.
 *
 * 「全部字段」 draws dozens of rows on every keystroke of an edit, and the
 * candidate list draws a handful more while a metadata lookup is being
 * applied. Three of those answers had two owners: the value a field starts
 * from was written once in the dirty check and once in the input's `value`,
 * the year/source line was two JSX expressions, and a candidate's name was
 * the same conditional sentence in the wrapper. If one of them drifts, the
 * save button lights up for an edit the reader cannot see, or an English
 * reader gets a Chinese button name. Pure strings in, pure strings out: no
 * React, no Electron, no DOM.
 */

/** The two members of an expanded document field these rules need. */
export interface FieldRowSource {
  raw: unknown
  value: string
}

/** An absent or blank raw value is an empty input, not the '—' placeholder
 *  that the read-only column shows. */
export function fieldInitialValue(field: FieldRowSource): string {
  return field.raw == null || field.raw === '' ? '' : field.value
}

/** An edit in flight wins; otherwise the row shows what was saved. */
export function fieldRowValue(
  field: FieldRowSource,
  edits: Record<string, string>,
  name: string
): string {
  const typed = edits[name]
  return typed === undefined ? fieldInitialValue(field) : typed
}

/** The year, and the source when the candidate knows it. */
export function candidateRowMeta(patch: Partial<Doc>): string {
  const year = patch.year ?? '—'
  return patch.source ? `${year} · ${patch.source}` : String(year)
}

/** One name for the whole row, in the interface language. */
export function candidateRowLabel(
  saving: boolean,
  t: Translator,
  title: string
): string {
  return saving ? t('保存中…') : t('用候选元数据补全：{title}', { title })
}

/** A row with an unsaved edit explains its marker instead of repeating the
 *  internal field name the input already shows. */
export function fieldRowTitle(
  edited: boolean,
  name: string,
  unsavedLabel: string
): string {
  return edited ? unsavedLabel : name
}
