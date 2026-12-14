/**
 * One wording for the three bibliography formats, shared by the toolbar's
 * export card and the batch selection bar.
 *
 * These items used to be the only entries in the card without a `title`: a
 * keyboard or screen-reader reader got the name of a format and nothing about
 * what pressing it would write, and a disabled item gave no reason. The batch
 * bar's copy of the same three did not even know an export was in progress,
 * so a press there was a silent no-op while the save dialog was open.
 *
 * Pure: the translator is injected, and the busy sentence is a whole
 * dictionary key so an English interface never assembles a half-translated
 * line.
 */
import type { Translator } from './i18n'

export type ExportFormat = 'bib' | 'ris' | 'endnote'

export const EXPORT_FORMAT_LABEL: Record<ExportFormat, string> = {
  bib: 'BibTeX',
  ris: 'RIS',
  endnote: 'EndNote XML'
}

const FORMAT_TITLE: Record<ExportFormat, string> = {
  bib: '把当前列表写成 BibTeX 文件，Zotero / JabRef / LaTeX 都能读',
  ris: '把当前列表写成 RIS 文件，EndNote / Papers 一类可以导入',
  endnote: '把当前列表写成 EndNote XML 文件'
}

/** The same sentence the note and annotation items already use. */
export const EXPORT_BUSY_TITLE = '上一次导出还在选择保存位置，选好或取消后可以再导出。'

export function exportFormatTitle(
  format: ExportFormat,
  saving: boolean,
  t: Translator
): string {
  return t(saving ? EXPORT_BUSY_TITLE : FORMAT_TITLE[format])
}
