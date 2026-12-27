import type { Translator } from './i18n'
import { FAILURE, ignoreFailure } from '../../shared/failures'

/**
 * A receipt for the short clipboard presses that close their own menu.
 *
 * Copying a citation already flashed 「已复制 N 条引文」, but the three row
 * menu entries and the two buttons in 详情 ▸ 文献编号与本地文件 answered
 * with nothing at all: the menu closes, the screen does not change, and the
 * only way to find out whether the clipboard holds the new value is to go
 * somewhere else and paste. A failure does reach the global error banner, so
 * the missing half is specifically the success side.
 *
 * The whole sentence is a dictionary key, not a base string with a number
 * glued on, so English mode says the same thing as Chinese mode. The count
 * is the number of values actually written, not the size of a selection:
 * the path press already knows that only some rows have a local PDF.
 */

export type CopyReceiptKind = 'titles' | 'dois' | 'paths' | 'documentId'

const ONE: Record<CopyReceiptKind, string> = {
  titles: '已复制标题',
  dois: '已复制 DOI',
  paths: '已复制路径',
  documentId: '已复制'
}

const MANY: Record<CopyReceiptKind, string> = {
  titles: '已复制 {n} 个标题',
  dois: '已复制 {n} 个 DOI',
  paths: '已复制 {n} 条路径',
  documentId: '已复制 {n} 个文献编号'
}

/** Empty when there was nothing to write; otherwise one whole translated sentence. */
export function copyReceiptLine(kind: CopyReceiptKind, count: number, t: Translator): string {
  if (!Number.isFinite(count) || count <= 0) return ''
  return count === 1 ? t(ONE[kind]) : t(MANY[kind], { n: count })
}

/**
 * Show a receipt only for a successful answer. `runBoundAcknowledgedAction`
 * resolves to a boolean and already reports both failure shapes, so this
 * adds one `.then` and one named tail, keeping every ceiling, error line and
 * busy door as it was. The late answer still has a handler, so nothing
 * becomes an unhandled rejection when the channel answers after the window
 * closed the menu or when the flash line itself throws.
 */
export function copyReceiptAfter(
  work: Promise<boolean>,
  kind: CopyReceiptKind,
  count: number,
  t: Translator,
  show: (line: string) => void
): Promise<boolean> {
  return work.then((ok) => {
    if (ok) {
      const line = copyReceiptLine(kind, count, t)
      if (line) show(line)
    }
    return ok
  }).catch((e: unknown) => {
    // All five presses call this with `void`; a throwing `show` or a late
    // answer after the menu closed would otherwise be an unhandled rejection.
    // `runBoundAcknowledgedAction` already reported the failure itself.
    ignoreFailure(FAILURE.copyReceiptTail, e)
    return false
  })
}
