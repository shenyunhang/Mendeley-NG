import { useMemo, useState } from 'react'
import type { Doc } from '../../shared/types'
import { pickKeeper, type DupeGroup } from '../lib/dupes'
import { describeActionFailure, failureDetail } from '../lib/actionFailure'
import { useI18n } from '../lib/i18nContext'
import { ignoredGroupKey, ignoredGroupKeys } from '../lib/ignoredGroups'
import {
  firstPage,
  nextPage,
  pagingKey,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'

interface Props {
  groups: DupeGroup[]
  /** Groups the reader has said are not duplicates, as the ids in each.  The
   *  same shape as the saved list, so what is remembered is exactly what was
   *  decided and nothing derived from it. */
  ignored: string[][]
  onIgnore: (ids: string[]) => void
  onRestore: (ids: string[]) => void
  onClose: () => void
  onMerge: (g: DupeGroup, keeper: Doc) => Promise<void>
  /** Open one of the papers being compared.
   *
   *  Deciding which of two entries to keep is a decision about the papers,
   *  and a list that only describes them makes that decision by guessing.
   *  Without this the reader has to leave 查重, find the paper in five
   *  thousand, open it, and come back — twice, because there are two of
   *  them — and the usual outcome is that the merge is decided by which
   *  title looked more complete. */
  onOpen: (d: Doc) => void
  /** Which paper the right pane is showing.  Three rows under the same
   *  heading with the same title have nothing else to tell them apart, so
   *  the one being looked at has to say so. */
  openId?: string | null
}

/** Reasons are dictionary keys, not pretranslated labels: the translator is
 *  only available inside the component, and a language switch must not leave
 *  the badge from behind. */
const REASON_KEY: Record<DupeGroup['reason'], string> = {
  doi: '同一 DOI',
  arxiv: '同一 arXiv id',
  title: '标题相同'
}

/**
 * Duplicate browser.  Nothing is merged without an explicit click, and the
 * losers go to the trash rather than being deleted, because a wrong merge is
 * otherwise unrecoverable.
 *
 * A group can also be dismissed.  Two papers that share a title are often
 * genuinely two papers — a paper and its rebuttal, a paper and its extended
 * version — and a list that keeps reporting the same handful every time it
 * is opened teaches the reader to stop opening it.  Dismissed groups are not
 * dropped but put aside, and can be brought back: a way out that only goes
 * one way is how a small convenience turns into lost work.
 */
export default function DupesView({
  groups,
  ignored,
  onIgnore,
  onRestore,
  onClose,
  onMerge,
  onOpen,
  openId
}: Props) {
  const t = useI18n()
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  /** A merge is async. Declaring the prop as `void` and awaiting it in a
   *  `try/finally` let anything outside the handler's own catches escape as
   *  an unhandled rejection, with only the app-wide generic line to show
   *  for it. */
  const [mergeError, setMergeError] = useState<{ text: string; detail: string } | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)

  const idsOf = (g: DupeGroup) => g.docs.map((d) => d.id)
  /** One identity per saved decision instead of one sorted-array comparison
   *  per group per decision. Both the classification and the row's
   *  "dismissed" badge read the same index. */
  const { open, put, goneKeys } = useMemo(() => {
    const keys = ignoredGroupKeys(ignored)
    const open: DupeGroup[] = []
    const put: DupeGroup[] = []
    const goneKeys = new Set<string>()
    for (const g of groups) {
      if (keys.has(ignoredGroupKey(idsOf(g)))) { put.push(g); goneKeys.add(g.key) }
      else open.push(g)
    }
    return { open, put, goneKeys }
  }, [groups, ignored])
  const isIgnored = (g: DupeGroup) => goneKeys.has(g.key)

  const keeperOf = (g: DupeGroup) =>
    g.docs.find((d) => d.id === keep[g.key]) ?? pickKeeper(g.docs)

  /** The list actually on screen, as one array, so the window and its pager
   *  can agree on the count without duplicating the branch in JSX. */
  const listedGroups = useMemo(
    () => (showIgnored ? [...open, ...put] : open),
    [open, put, showIgnored]
  )
  // A library with thousands of same-title entries produces thousands of
  // group headings, each with two or more rows and three buttons. Drawing
  // them all in one commit is the same stall the other panes answer with a
  // window; the key changes when groups are dismissed or brought back, so
  // an expanded window never sits over a different answer.
  const key = pagingKey(showIgnored, open.length, put.length)
  const [page, setPage] = useState<ResultPage>(() => firstPage(key))
  const limit = shownLimit(page, key, listedGroups.length)
  const more = nextPage(page, key, listedGroups.length)
  // Both sentences clip to an ellipsis in a narrow pane. The tooltip carries
  // the whole sentence, including the part that says where the other copies
  // go and why a title-only match may be two different files.
  const headStat = t('{n} 组 · 合并会保留最完整的一条，其余移入回收站', { n: open.length })
  const titleOnlyWarn = t('仅标题相同，可能是不同文件（如多份 rebuttal）')

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('查重')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={headStat}>{headStat}</span>
        {put.length > 0 && (
          <button
            className={'pane-head-btn' + (showIgnored ? ' primary' : '')}
            title={t('被标为「不是重复」的那些组。列出来，就能改回去。')}
            aria-pressed={showIgnored}
            onClick={() => setShowIgnored((v) => !v)}
          >
            {t('不是重复 {n} 组', { n: put.length })}
          </button>
        )}
        <button className="pane-head-btn" onClick={onClose}>
          {t('返回库')}
        </button>
      </div>
      {mergeError && (
        // A fault is a line above the groups, not a replacement for them:
        // the other decisions on screen are still worth making. The raw
        // exception is only a tooltip and a console line.
        <div className="refs-error" role="alert" title={mergeError.detail}>
          <span>{mergeError.text}</span>
          <span className="grow" />
          <button className="mini-btn" onClick={() => setMergeError(null)}>
            {t('忽略')}
          </button>
        </div>
      )}
      <div className="folders">
        {listedGroups.slice(0, limit).map((g) => {
          const keeper = keeperOf(g)
          // A group always holds at least two records, but pickKeeper is
          // honest about an empty array: do not render a group with no keeper.
          if (!keeper) return null
          const gone = isIgnored(g)
          return (
            <div key={g.key} className={'dupe-group' + (gone ? ' dupe-gone' : '')}>
              <div className="dupe-head">
                <span className="badge">{t(REASON_KEY[g.reason])}</span>
                <span className="pane-head-stat">{t('{n} 条', { n: g.docs.length })}</span>
                {g.reason === 'title' && (
                  <span className="pane-warn" title={titleOnlyWarn}>{titleOnlyWarn}</span>
                )}
                <span className="grow" />
                <button
                  className="pane-head-btn"
                  title={t(
                    gone
                      ? '撤销：这一组以后还会报'
                      : '这两条不是同一篇，以后别再报了（可以撤销）'
                  )}
                  onClick={() => (gone ? onRestore(idsOf(g)) : onIgnore(idsOf(g)))}
                >
                  {t(gone ? '撤销「不是重复」' : '不是重复')}
                </button>
                <button
                  className="primary pane-head-btn"
                  // One busy slot for the whole pane: starting a second group
                  // used to overwrite the first key, and the first group's
                  // `finally` then cleared 「合并中…」 for a merge still in
                  // flight.
                  disabled={busy !== null}
                  aria-busy={busy === g.key || undefined}
                  onClick={async () => {
                    setBusy(g.key)
                    setMergeError(null)
                    try {
                      await onMerge(g, keeper)
                    } catch (e) {
                      console.warn('[mendeley-ng] merge:', failureDetail(e))
                      setMergeError({
                        text: describeActionFailure(e, t),
                        detail: failureDetail(e)
                      })
                    } finally {
                      setBusy(null)
                    }
                  }}
                >
                  {t(busy === g.key ? '合并中…' : '合并')}
                </button>
              </div>
              {g.docs.map((d) => (
                <div
                  key={d.id}
                  // data-id for the same reason the catalogue rows carry it:
                  // which paper a row is cannot be asked by position, and a
                  // check that names one has to be able to name it
                  data-id={d.id}
                  className={
                    'trash-row'
                    + (d.id === keeper.id ? ' keeper' : '')
                    + (d.id === openId ? ' open' : '')
                  }
                  title={t(
                    d.localPdf
                      ? '{title}　点一下打开 PDF'
                      : '{title}　没有本地文件，点一下看详情',
                    { title: d.title ?? '' }
                  )}
                  // An ARIA button makes its children presentational: 设为保留
                  // could not be reached by a screen reader at all. Following
                  // the bin rows, the open press is a native button that owns
                  // Enter/Space and the focus ring, while the whole row still
                  // answers a mouse click.
                  onClick={() => onOpen(d)}
                >
                  <button
                    type="button"
                    className="trash-row-open"
                    aria-label={t(
                      d.localPdf
                        ? '{title}　点一下打开 PDF'
                        : '{title}　没有本地文件，点一下看详情',
                      { title: d.title ?? '' }
                    )}
                    aria-current={d.id === openId ? 'true' : undefined}
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpen(d)
                    }}
                  >
                    <span className="t">
                      {d.title || t('(无标题)')}
                      {d.localPdf ? '' : ' ·'}
                    </span>
                    <span className="n">
                      {d.authors?.[0]?.last_name ?? ''}
                      {d.year ? ` ${d.year}` : ''}
                      {d.source ? ` · ${d.source}` : ''}
                      {t(d.localPdf ? ' · 有PDF' : ' · 无PDF')}
                    </span>
                  </button>
                  {d.id === keeper.id ? (
                    <span className="badge">{t('保留')}</span>
                  ) : (
                    <button
                      className="pane-head-btn"
                      // the row opens the paper, so this one has to say it is
                      // not the row: pressing 设为保留 and having the pane
                      // jump to another paper is the sort of surprise that
                      // makes people stop pressing buttons in a list they
                      // are using to decide something
                      onClick={(e) => {
                        e.stopPropagation()
                        setKeep({ ...keep, [g.key]: d.id })
                      }}
                    >
                      {t('设为保留')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )
        })}
        {!listedGroups.length && (
          <div className="empty">
            <p>{put.length && !showIgnored
              ? t('这些组都被标为「不是重复」了。')
              : t('没有发现重复')}</p>
            {put.length > 0 && !showIgnored && (
              <button className="ft-empty-action" onClick={() => setShowIgnored(true)}>
                {t('看看被放下的 {n} 组', { n: put.length })}
              </button>
            )}
          </div>
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 组…', { n: remainingCount(page, key, listedGroups.length) })}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
