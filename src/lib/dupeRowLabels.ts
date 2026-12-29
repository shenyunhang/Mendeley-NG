/**
 * One answer per duplicate group and per row on the 查重 pane.
 *
 * The browser draws a window of up to forty groups with two or more entries
 * each. Every sentence in that window used to be interpolated in the JSX on
 * every App render, so a full-text status tick or an unrelated selection
 * change paid hundreds of dictionary lookups to redraw text that could not
 * have changed. Three kinds of sentence are involved and they age at
 * different speeds: a fixed phrase only changes with the interface language,
 * a count sentence only changes with its number and the language, and the
 * open hint only changes with the document and the language.
 *
 * A `Doc` keeps its object identity across a rename in this pane, so the
 * hint belongs in a weak cache keyed by the row, exactly like the recycle
 * bin's hint. The two panes share `trashOpenHint`, so the hover text and the
 * accessible name of a row cannot describe different actions.
 *
 * Pure: no React, no DOM, no clock, no Electron.
 */
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { Doc } from '../../shared/types'
import type { DupeGroup } from './dupes'
import type { Translator } from './i18n'
import { createCountLabelCache } from './countLabelCache'
import { trashOpenHint } from './trashRowLabels'

/** Reasons are dictionary keys, not pretranslated labels: a language switch
 *  must not leave the badge from behind. */
export const DUPE_REASON_KEY: Record<DupeGroup['reason'], string> = {
  doi: '同一 DOI',
  arxiv: '同一 arXiv id',
  title: '标题相同'
}

export interface DupeStaticLabels {
  paneTitle: string
  back: string
  dismissedHint: string
  errorIgnore: string
  titleOnlyWarn: string
  reasons: Record<DupeGroup['reason'], string>
  ignoreHint: string
  undoIgnoreHint: string
  ignoreLabel: string
  undoIgnoreLabel: string
  mergeBusy: string
  merge: string
  untitled: string
  pdfTag: string
  noPdfTag: string
  keeper: string
  setKeeper: string
  noDuplicates: string
}

/** Every fixed sentence, once per interface language. */
export function dupeStaticLabels(t: Translator): DupeStaticLabels {
  return {
    paneTitle: t('查重'),
    back: t('返回库'),
    dismissedHint: t('被标为「不是重复」的那些组。列出来，就能改回去。'),
    errorIgnore: t('忽略'),
    titleOnlyWarn: t('仅标题相同，可能是不同文件（如多份 rebuttal）'),
    reasons: {
      doi: t(DUPE_REASON_KEY.doi),
      arxiv: t(DUPE_REASON_KEY.arxiv),
      title: t(DUPE_REASON_KEY.title)
    },
    ignoreHint: t('这两条不是同一篇，以后别再报了（可以撤销）'),
    undoIgnoreHint: t('撤销：这一组以后还会报'),
    ignoreLabel: t('不是重复'),
    undoIgnoreLabel: t('撤销「不是重复」'),
    mergeBusy: t('合并中…'),
    merge: t('合并'),
    untitled: t('(无标题)'),
    pdfTag: t(' · 有PDF'),
    noPdfTag: t(' · 无PDF'),
    keeper: t('保留'),
    setKeeper: t('设为保留'),
    noDuplicates: t('没有发现重复')
  }
}

export interface DupeCountLines {
  /** Heading sentence for the number of open groups. */
  head(n: number): string
  /** The toggle that shows the groups put aside. */
  dismissed(n: number): string
  /** How many records one group holds. */
  rows(n: number): string
  /** Empty-state way back to the dismissed groups. */
  putAside(n: number): string
  /** The pager's "show N more" press. */
  more(n: number): string
}

/** One interpolated sentence per distinct number, per language. A group
 *  almost always holds two or three records, so forty groups share a
 *  handful of answers instead of forty lookups. */
export function dupeCountLines(t: Translator): DupeCountLines {
  // Each sentence owns the same bounded LRU window. The factory is held by
  // `useMemo(..., [t])`, so an uncapped table would outlive the pane and
  // collect one entry for every group size the reader ever saw.
  const table = (key: string) => createCountLabelCache(t, key)
  return {
    head: table('{n} 组 · 合并会保留最完整的一条，其余移入回收站'),
    dismissed: table('不是重复 {n} 组'),
    rows: table('{n} 条'),
    putAside: table('看看被放下的 {n} 组'),
    more: table('再显示 {n} 组…')
  }
}

export interface DupeRowLabels {
  /** Whole sentence for the row's tooltip and the open button's name. */
  hint: string
  /** The title with a fallback, so the row never shows an empty label. */
  title: string
  /** Whether this copy has a local PDF, appended to the metadata line. */
  pdfTag: string
  /** The whole `.n` line, exactly the words it draws, for its tooltip and
   *  for the sentence that describes the clipped span to a screen reader. */
  meta: string
  /** Title and metadata in one sentence. `aria-label` names the press, so
   *  the year, journal and first author inside the row are otherwise
   *  silent — and they are the only facts that tell two same-title rows
   *  apart. */
  whole: string
}

/** Byte-for-byte the four fragments the `.n` span used to build inline.
 *  The recycle bin's line has the same author, year and PDF tag; this pane
 *  also shows the source between them, which is why it owns its own rule. */
export function dupeRowMeta(d: Doc, labels: DupeStaticLabels): string {
  return boundedSkipSampleName(d.authors?.[0]?.last_name)
    + (d.year ? ` ${d.year}` : '')
    + (d.source ? ` · ${boundedSkipSampleName(d.source)}` : '')
    + (d.localPdf ? labels.pdfTag : labels.noPdfTag)
}

export interface DupeRowLabelCache {
  row(d: Doc): DupeRowLabels
}

/** A row's answers depend on that row and the language alone, and only the
 *  hint asks the dictionary: the rest come from the language table and the
 *  reader's own fields. The weak cache lets a row that scrolls out and back
 *  in answer without a lookup, while a renamed document is a new object and
 *  gets a new answer. */
export function createDupeRowLabelCache(
  labels: DupeStaticLabels,
  t: Translator
): DupeRowLabelCache {
  const cache = new WeakMap<Doc, { translator: Translator; text: DupeRowLabels }>()
  return {
    row(d) {
      const hit = cache.get(d)
      if (hit && hit.translator === t) return hit.text
      const title = boundedSkipSampleName(d.title) || labels.untitled
      const meta = dupeRowMeta(d, labels)
      const text: DupeRowLabels = {
        hint: trashOpenHint(d, t),
        title,
        pdfTag: d.localPdf ? labels.pdfTag : labels.noPdfTag,
        meta,
        whole: `${title} · ${meta}`
      }
      cache.set(d, { translator: t, text })
      return text
    }
  }
}
