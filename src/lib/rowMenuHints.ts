import type { Translator } from './i18n'

/**
 * Why a disabled row-menu entry is off.
 *
 * The menu can be opened over one paper or over the whole selection. Some
 * entries need a value the row may not have (a DOI, a local PDF); others
 * answer only one row at a time. The old tooltip used the singular sentence
 * in both cases, so a batch of three papers with three DOIs said 「这篇没有
 * DOI」 for 打开原文, and three papers with three PDFs said 「这篇没有本地
 * PDF」 for 在文件夹中显示: the reason was the exact opposite of the truth,
 * sending the reader off to look for a file that was never missing.
 *
 * `available` counts the values the command would actually use, in the same
 * terms as its `disabled` expression. Zero means a missing value; one or
 * more while the entry is still off means the selection is too wide.
 * `singleOnly` is for commands that refuse a whole selection even when every
 * row has the value, and takes precedence over the per-row fact. The
 * sentences are whole dictionary keys so the answer follows the interface
 * language, and the singular forms are the ones the menu already used.
 *
 * Pure: no React, no documents, no IPC.
 */
export type RowMenuHintKind = 'doi' | 'pdf'

export type RowMenuDisabledWhy =
  | 'noDoi'
  | 'noDoiMany'
  | 'noPdf'
  | 'noPdfMany'
  | 'selectOne'

export const ROW_MENU_DISABLED_HINT: Record<RowMenuDisabledWhy, string> = {
  noDoi: '这篇没有 DOI',
  noDoiMany: '这些都没有 DOI',
  noPdf: '这篇没有本地 PDF',
  noPdfMany: '这些没有本地 PDF',
  selectOne: '一次只处理一篇，先只选一条'
}

export function rowMenuDisabledWhy(
  kind: RowMenuHintKind,
  many: boolean,
  available: number,
  singleOnly: boolean
): RowMenuDisabledWhy {
  if (singleOnly && many) return 'selectOne'
  if (available > 0) return 'selectOne'
  if (kind === 'doi') return many ? 'noDoiMany' : 'noDoi'
  return many ? 'noPdfMany' : 'noPdf'
}

export function rowMenuDisabledHint(
  t: Translator,
  kind: RowMenuHintKind,
  many: boolean,
  available: number,
  singleOnly: boolean
): string {
  return t(ROW_MENU_DISABLED_HINT[rowMenuDisabledWhy(kind, many, available, singleOnly)])
}
