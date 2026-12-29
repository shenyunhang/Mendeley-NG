/**
 * What a recycle-bin row says when the reader hovers it.
 *
 * The hint answers the one question a row in the bin raises: is there still
 * a file to open, or will this press show the details instead. It is the
 * reader's own title plus one interface sentence, so it changes with the
 * title and with the interface language, and with nothing else.
 *
 * The list is windowed, but the hint used to be interpolated in the render
 * body for every visible row on every App render. A `Doc` keeps its identity
 * across a rename or a restore, so the sentence belongs with that row in a
 * weak cache, exactly like the row's search hay.
 *
 * Pure: no React, no DOM, no clock.
 */
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { Doc } from '../../shared/types'
import type { Translator } from './i18n'

/** Byte-for-byte the sentence the old inline `openHint` built. A title from
 *  `library.json` can be as long as MAX_CLOUD_BODY_STRING on the write side;
 *  the same one-line room the dialog names use keeps the tooltip and the
 *  accessible name of a bin row readable. [推断] */
export function trashOpenHint(d: Doc, t: Translator): string {
  return t(
    d.localPdf
      ? '{title}　点一下打开 PDF'
      : '{title}　没有本地文件，点一下看详情',
    { title: boundedSkipSampleName(d.title ?? '') }
  )
}

export interface TrashHintCache {
  /** One sentence per row object and per interface language. */
  hintFor(d: Doc, t: Translator): string
}

export function createTrashHintCache(): TrashHintCache {
  const cache = new WeakMap<Doc, { t: Translator; text: string }>()
  return {
    hintFor(d, t) {
      const hit = cache.get(d)
      if (hit && hit.t === t) return hit.text
      const text = trashOpenHint(d, t)
      cache.set(d, { t, text })
      return text
    }
  }
}

/** Fixed words a bin row repeats: the untitled fallback, its PDF tag, the
 *  two states of 恢复, and the destructive button's name and warning. A
 *  filtered window answers two renders per keystroke, so asking the
 *  dictionary for these on each row of each render was pure overhead. */
export interface TrashRowLabels {
  untitled: string
  pdfTag: string
  noPdfTag: string
  restoring: string
  restore: string
  purgeHint: string
  purge: string
  /** The global restore gate holds every other row while one cloud answer
   *  is out. Only the row being restored has a changed label, so the rest
   *  used to turn grey with no reason anywhere on the pane. */
  restoreHoldHint: string
}

export function trashRowStaticLabels(t: Translator): TrashRowLabels {
  return {
    untitled: t('(无标题)'),
    pdfTag: t(' · 有PDF'),
    noPdfTag: t(' · 无PDF'),
    restoring: t('恢复中…'),
    restore: t('恢复'),
    purgeHint: t('不可恢复，云端记录也会一并删除'),
    purge: t('彻底删除'),
    restoreHoldHint: t('正在恢复另一篇，等它完成就可以继续。')
  }
}

/** The hint belongs to the rows the gate is holding, never to the row whose
 *  own label already says 恢复中… and never to a free pane. */
export function trashRestoreHoldHint(
  restoringId: string | null | undefined,
  id: string,
  hint: string
): string | undefined {
  return restoringId != null && restoringId !== id ? hint : undefined
}

/** The `.n` line under a title, byte-for-byte the old three fragments:
 *  the first author's surname, a space and year, then the language's PDF
 *  tag. A rule in two places would let the tag drift from the badge that
 *  names the same file. */
export function trashRowMetaLine(d: Doc, labels: TrashRowLabels): string {
  return boundedSkipSampleName(d.authors?.[0]?.last_name)
    + (d.year ? ` ${d.year}` : '')
    + (d.localPdf ? labels.pdfTag : labels.noPdfTag)
}
