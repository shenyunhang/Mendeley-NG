import { clampToRange } from '../../shared/clamp'
import { MAX_COL_WIDTH_PX, MIN_COL_WIDTH_PX } from '../../shared/colWidthCaps'
import { shortDate } from '../../shared/shortDate'
import type { Doc } from '../../shared/types'
import type { Translator } from './i18n'

/** The columns the document table can show, in the order they are offered. */
export type ColKey =
  | 'star'
  | 'pdf'
  | 'authors'
  | 'title'
  | 'year'
  | 'source'
  | 'citation_key'
  | 'citation_count'
  | 'tags'
  | 'read'
  | 'type'
  | 'created'

/** Keys the table can sort by; a column without one is display-only. */
export type SortKey =
  | 'title'
  | 'authors'
  | 'year'
  | 'source'
  | 'citation_key'
  | 'citation_count'
  | 'starred'
  | 'created'

/** Every key the comparison in App understands.  Sorting is remembered
 *  between runs, so a key read back out of the config has to be checked
 *  against this list: a name that stopped being a sort key would otherwise
 *  come back as an ordering no column can display the arrow for. */
export const SORT_KEYS: SortKey[] = [
  'title',
  'authors',
  'year',
  'source',
  'citation_key',
  'citation_count',
  'starred',
  'created'
]

/** A new library is sorted newest first, which is what "最近添加" implies. */
export const DEFAULT_SORT: { key: SortKey; dir: 1 | -1 } = { key: 'year', dir: -1 }

export function normaliseSort(c: unknown): { key: SortKey; dir: 1 | -1 } {
  if (!c || typeof c !== 'object') return DEFAULT_SORT
  const s = c as { key?: unknown; dir?: unknown }
  const key = SORT_KEYS.find((k) => k === s.key)
  if (!key) return DEFAULT_SORT
  return { key, dir: s.dir === -1 ? -1 : 1 }
}

/** How each key reads in a menu.  A menu cannot borrow the column's own
 *  label: two of these are not columns (`starred` rides on the star column),
 *  and the sort menu has to be usable when the column it belongs to is the
 *  one the reader chose not to show. */
export const SORT_LABEL: Record<SortKey, string> = {
  title: '标题',
  authors: '第一作者',
  year: '年份',
  source: '发表处',
  citation_key: '引用键',
  citation_count: '被引次数',
  starred: '星标',
  created: '添加时间'
}

/** What each direction means, said the way the reader would say it.  An
 *  arrow on its own is a convention; "新的在前" is an answer. */
export const SORT_DIR_TEXT: Record<SortKey, [string, string]> = {
  title: ['A → Z', 'Z → A'],
  authors: ['A → Z', 'Z → A'],
  year: ['旧的在前', '新的在前'],
  source: ['A → Z', 'Z → A'],
  citation_key: ['A → Z', 'Z → A'],
  citation_count: ['少的在前', '多的在前'],
  starred: ['没星的在前', '有星的在前'],
  created: ['最早添加的在前', '最近添加的在前']
}

/** The direction a key is picked at, before anybody has flipped it.
 *
 *  Everything used to start ascending, which is right for a word and wrong
 *  for a date: asking to sort by year and being given 1974 first is being
 *  given the answer to a question nobody asked.  Newest-first is what
 *  "最近添加" and a shelf of recent papers both imply.
 */
export const SORT_DEFAULT_DIR: Record<SortKey, 1 | -1> = {
  title: 1,
  authors: 1,
  year: -1,
  source: 1,
  citation_key: 1,
  citation_count: -1,
  starred: -1,
  created: -1
}

/**
 * One collator for the whole run.
 *
 * `String.prototype.localeCompare` builds one on every call, and the
 * tie-break below reaches it once per comparison — tens of thousands of
 * times over a library this size, on every keystroke.
 */
export const TITLE_ORDER = new Intl.Collator(undefined, {
  numeric: false,
  sensitivity: 'variant'
})

/** What one document sorts on under one key.  Numbers and strings never mix
 *  within a key, so the comparison below can stay a plain `<`. */
export function sortValue(
  d: Doc,
  key: SortKey,
  /** Only the citation-count column needs a value the cloud record does not
   *  carry. It is passed in so this module stays pure and testable. */
  citationCounts?: ReadonlyMap<string, number>
): string | number {
  if (key === 'authors') {
    const a = d.authors?.[0]
    return ((a?.last_name ?? '') + ' ' + (a?.first_name ?? '')).trim().toLowerCase()
  }
  if (key === 'title') return (d.title ?? '').toLowerCase()
  if (key === 'source') return (d.source ?? '').toLowerCase()
  if (key === 'citation_key') return (d.citation_key ?? '').toLowerCase()
  if (key === 'citation_count') return citationCounts?.get(d.id) ?? 0
  if (key === 'starred') return d.starred ? 1 : 0
  // ISO strings compare correctly as strings, and a paper with no date
  // sorting first is the least surprising place for it
  if (key === 'created') return d.created ?? ''
  return d.year ?? 0
}

/** A sort value plus whether it is a real value at all.  A missing year is
 *  not the year 0: it is no answer, and no answer belongs at the end of the
 *  list whichever way the reader turned it.  `created` keeps its old rule
 *  (an empty ISO string sorts first) because that is a different key with a
 *  different meaning. */
interface SortKeyForDoc {
  value: string | number
  missing: boolean
}

export function sortKeyFor(
  d: Doc,
  key: SortKey,
  citationCounts?: ReadonlyMap<string, number>
): SortKeyForDoc {
  return {
    value: sortValue(d, key, citationCounts),
    // "No answer" is not zero citations. A paper with no recorded count
    // belongs at the end whichever way the reader turned the column.
    missing: (key === 'year' && !d.year) ||
      (key === 'citation_count' && !citationCounts?.has(d.id))
  }
}

/**
 * The one comparison rule, shared by the pure module and by App's
 * precomputed sort.  Equal keys fall back to the title, so that the four
 * hundred papers from the same year come out in an order a reader can
 * predict instead of in whatever order the array happened to be in.
 */
export function compareSortKeys(
  a: SortKeyForDoc,
  b: SortKeyForDoc,
  dir: 1 | -1,
  titleA: string,
  titleB: string
): number {
  // missing values go last in BOTH directions, so `dir` must not reach here
  if (a.missing !== b.missing) return a.missing ? 1 : -1
  if (a.value === b.value) return TITLE_ORDER.compare(titleA, titleB)
  return (a.value < b.value ? -1 : 1) * dir
}

export function compareDocs(
  a: Doc,
  b: Doc,
  key: SortKey,
  dir: 1 | -1,
  citationCounts?: ReadonlyMap<string, number>
): number {
  return compareSortKeys(
    sortKeyFor(a, key, citationCounts),
    sortKeyFor(b, key, citationCounts),
    dir,
    a.title ?? '',
    b.title ?? ''
  )
}

export interface ColumnDef {
  key: ColKey
  label: string
  /** the grid track this column gets */
  track: string
  /** Narrowest the column can be dragged, in CSS px.  Absent means the
   *  generic floor, which is wider than the two icon columns need. */
  min?: number
  sort?: SortKey
  /** plain text, used for the tooltip and for anything that needs the value
   *  without its cell chrome. The translator is passed in because a few of
   *  these are interface words rather than reader data: "no PDF", "unread",
   *  "untitled" and "et al." have to change with the interface language
   *  while titles, authors and tags must never be looked up. */
  text: (d: Doc, t: Translator, citationCounts?: ReadonlyMap<string, number>) => string
  /** only these two are not plain text: one is a toggle, one is a dot */
  kind?: 'star' | 'pdf'
}

const firstAuthor = (d: Doc) => {
  const a = d.authors?.[0]
  if (!a) return ''
  return [a.last_name, a.first_name].filter(Boolean).join(' ')
}

export const COLUMNS: ColumnDef[] = [
  { key: 'star', label: '★', track: '24px', min: 24, sort: 'starred', text: (d) => (d.starred ? '★' : ''), kind: 'star' },
  {
    key: 'pdf',
    label: '',
    track: '26px',
    min: 26,
    text: (d, t) =>
      d.localPdf ? t('本地 PDF') : d.file_attached ? t('云端有 PDF，本地还没有') : t('无 PDF'),
    kind: 'pdf'
  },
  {
    key: 'authors',
    label: '作者',
    track: '1.5fr',
    sort: 'authors',
    text: (d, t) =>
      (d.authors?.length ?? 0) > 1
        ? t('{name} 等', { name: firstAuthor(d) })
        : firstAuthor(d)
  },
  { key: 'title', label: '标题', track: '3.2fr', sort: 'title', text: (d, t) => d.title || t('(无标题)') },
  { key: 'year', label: '年份', track: '56px', sort: 'year', text: (d) => (d.year == null ? '' : String(d.year)) },
  { key: 'source', label: '发表处', track: '1.3fr', sort: 'source', text: (d) => d.source ?? '' },
  { key: 'citation_key', label: 'Key', track: '1.1fr', sort: 'citation_key', text: (d) => d.citation_key ?? '' },
  {
    key: 'citation_count',
    label: '被引',
    track: '72px',
    min: 56,
    sort: 'citation_count',
    // '—' means no count has been recorded on this machine, not zero. The
    // details pane says where an answer came from and when it was read.
    text: (d, _t, counts) => {
      const n = counts?.get(d.id)
      return n === undefined ? '—' : String(n)
    }
  },
  { key: 'tags', label: '标签', track: '1.1fr', text: (d) => (d.tags ?? []).join(', ') },
  { key: 'read', label: '已读', track: '52px', text: (d, t) => (d.read === false ? t('未读') : t('已读')) },
  { key: 'type', label: '类型', track: '0.8fr', text: (d) => d.type ?? '' },
  { key: 'created', label: '添加时间', track: '96px', sort: 'created', text: (d) => shortDate(d.created) }
]

export const COL_BY_KEY = new Map(COLUMNS.map((c) => [c.key, c]))

/** What a fresh install shows; Mendeley's own default, roughly.  When is the
 *  one question the other seven cannot answer — a library is read in the order
 *  it was built, not in the order it was published. */
export const DEFAULT_COLS: ColKey[] = [
  'star',
  'pdf',
  'authors',
  'title',
  'year',
  'source',
  'citation_key',
  'created'
]

/** The default before `created` joined it.  Kept only so that a layout which
 *  still matches it can be told apart from one somebody arranged themselves. */
const PREV_DEFAULT_COLS: ColKey[] = [
  'star',
  'pdf',
  'authors',
  'title',
  'year',
  'source',
  'citation_key'
]

/** Drop unknown keys and enforce the registry order, so a view saved by an
 *  older build cannot produce a table with holes in it. */
export function normaliseCols(cols: string[] | undefined): ColKey[] {
  if (!cols?.length) return [...DEFAULT_COLS]
  const seen = new Set<ColKey>()
  for (const c of COLUMNS) {
    if (cols.includes(c.key)) seen.add(c.key)
  }
  return seen.size ? [...seen] : [...DEFAULT_COLS]
}

/**
 * Carry a layout that was never customised over to the current default.
 *
 * Adding a column to the default does nothing for anybody whose `cols` was
 * written the first time the app started: it still names the old seven, and
 * the new column never appears.  So a layout that is exactly the previous
 * default follows the new one, and anything else is left alone — quietly
 * adding back a column somebody took out is worse than not adding it.
 */
export function migrateCols(cols: string[] | undefined): ColKey[] {
  const cur = normaliseCols(cols)
  if (!cols?.length) return cur
  const prev = normaliseCols(PREV_DEFAULT_COLS)
  const same = cur.length === prev.length && cur.every((k, i) => k === prev[i])
  return same ? [...DEFAULT_COLS] : cur
}

/** The named aliases the rest of the renderer uses; the range itself lives in
 *  `shared/colWidthCaps.ts` so `safeConfigPatch` can refuse the same values
 *  `clampColWidth` would refuse to paint. */
export const MIN_PX = MIN_COL_WIDTH_PX
export const MAX_PX = MAX_COL_WIDTH_PX

/** Bring a dragged width into range.  Stored values go through this too, so a
 *  width from an older build cannot produce a column that cannot be seen. */
export function clampColWidth(def: ColumnDef, w: number): number {
  const min = def.min ?? MIN_PX
  return Math.round(Number.isFinite(w) ? clampToRange(w, min, MAX_PX) : min)
}

/**
 * The `grid-template-columns` value for a given set of columns.
 *
 * `widths` holds, per column, a pixel width the reader dragged to.  Only the
 * columns that were actually dragged are in it; the rest keep the track their
 * definition gives them, which is what lets one column take the slack.
 */
export function gridTemplate(cols: ColKey[], widths?: Record<string, number>): string {
  const tracks = cols.map((k) => {
    const def = COL_BY_KEY.get(k)
    if (!def) return '1fr'
    const w = widths?.[k]
    return w == null ? def.track : `${clampColWidth(def, w)}px`
  })
  // one flexible column has to exist or a narrow table leaves a gap at the
  // right; the title is the natural one to give the slack to
  if (!tracks.some((t) => t.endsWith('fr'))) tracks.push('1fr')
  return tracks.join(' ')
}
