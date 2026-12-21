/**
 * The sentences the three toolbar cards need, answered once per language
 * or per count instead of once per row of every keystroke.
 *
 * `Toolbar` is memoised, but its `query` prop changes on every key. While a
 * card is open, React re-renders that card too: the column card translated
 * eleven labels and twice each of the up/down accessible names, the sort card
 * translated seven labels twice plus an interpolated direction tooltip per
 * row, and the filter card translated five titles, five labels and five
 * interpolated counts. That is close to ninety dictionary lookups and string
 * allocations for a keystroke that cannot change any of those words.
 *
 * Each answer depends only on its own inputs: the language for static labels,
 * the counts for the filter's accessible sentences, and the current sort for
 * the direction sentence. The render bodies read from these tables.
 *
 * Pure: no React, no DOM, no Electron, no clock.
 */
import { columnFallbackName } from './columnFallbackName'
import { COLUMNS, SORT_DIR_TEXT, SORT_KEYS, SORT_LABEL, type ColKey, type SortKey } from './columns'
import type { ListFilter } from './filters'
import type { Translator } from './i18n'

/** The rows of the filter card. The same order the card has always drawn. */
export const FILTER_ITEMS: readonly { key: ListFilter; label: string; title: string }[] = [
  { key: 'star', label: '星标', title: '只看打了星的' },
  { key: 'unread', label: '未读', title: '只看还没标为已读的' },
  { key: 'nopdf', label: '没有本地 PDF', title: '本地没有 PDF 的，无论云端有没有' },
  { key: 'cloud', label: '云端有本地没有', title: 'Mendeley 上有附件，本地还没下载' },
  { key: 'unfiled', label: '未归入文件夹', title: '不属于任何文件夹的' }
]

export interface ColumnPickerLabels {
  /** The visible word for each column, including the PDF fallback for the
   *  icon column whose definition deliberately has no label. */
  columns: Map<ColKey, string>
  lastOne: string
  up: string
  down: string
  close: string
  title: string
  saveView: string
  restoreDefault: string
  resetHint: string
  views: string
  /** The empty state tells the reader where a freshly saved view lands. */
  emptyViews: string
  deleteView: string
}

/** Byte-for-byte the strings the column card's old inline expressions made. */
export function columnPickerLabels(t: Translator): ColumnPickerLabels {
  const columns = new Map<ColKey, string>()
  for (const c of COLUMNS) columns.set(c.key, columnFallbackName(c.label, t))
  return {
    columns,
    lastOne: t('至少保留一列'),
    up: t('上移'),
    down: t('下移'),
    close: t('关闭'),
    title: t('列'),
    saveView: t('保存为视图…'),
    restoreDefault: t('恢复默认'),
    resetHint: t('回到默认那几列'),
    views: t('视图'),
    emptyViews: t('还没有保存的视图；点「保存为视图…」把当前列顺序存下来'),
    deleteView: t('删除这个视图')
  }
}

export interface FilterItemLabels {
  label: string
  title: string
  /** The count as a whole sentence for the checkbox's described-by span. */
  count: string
}

export interface FilterMenuLabels {
  items: Map<ListFilter, FilterItemLabels>
  close: string
  title: string
  clear: string
}

export function filterMenuLabels(counts: Record<ListFilter, number>, t: Translator): FilterMenuLabels {
  const items = new Map<ListFilter, FilterItemLabels>()
  for (const it of FILTER_ITEMS) {
    items.set(it.key, {
      label: t(it.label),
      title: t(it.title),
      count: t('{n} 篇', { n: counts[it.key] })
    })
  }
  return { items, close: t('关闭'), title: t('筛选'), clear: t('全部清除') }
}

export interface SortRowLabels {
  label: string
  /** The active row explains that a press reverses; the others say what
   *  pressing would sort by. */
  title: string
}

export interface SortMenuLabels {
  rows: Map<SortKey, SortRowLabels>
  /** The written direction, shown next to the active row only. */
  dirText: string
  close: string
  title: string
}

export function sortMenuLabels(sort: { key: SortKey; dir: 1 | -1 }, t: Translator): SortMenuLabels {
  const rows = new Map<SortKey, SortRowLabels>()
  for (const k of SORT_KEYS) {
    const [up, down] = SORT_DIR_TEXT[k]
    const dirText = t(sort.dir === 1 ? up : down)
    rows.set(k, {
      label: t(SORT_LABEL[k]),
      title: sort.key === k
        ? t('{dir}　·　点一下反过来', { dir: dirText })
        : t('按{label}排', { label: t(SORT_LABEL[k]) })
    })
  }
  const [up, down] = SORT_DIR_TEXT[sort.key]
  return { rows, dirText: t(sort.dir === 1 ? up : down), close: t('关闭'), title: t('排序') }
}
