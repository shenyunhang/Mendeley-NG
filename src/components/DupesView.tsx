import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { FAILURE, ignoreFailure } from '../../shared/failures'
import ResultCapHint from './ResultCapHint'
import CopyValueButton from './CopyValueButton'
import type { Doc } from '../../shared/types'
import { pickKeeper, type DupeGroup } from '../lib/dupes'
import { describeActionFailure, failureDetail } from '../lib/actionFailure'
import { createPressClaim } from '../lib/pressClaim'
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
import {
  createDupeRowLabelCache,
  dupeCountLines,
  dupeStaticLabels
} from '../lib/dupeRowLabels'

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
  /** Where a failed copy of the merge fault says so. The clipboard channel
   *  has its own ceiling; a refusal used to be a console line only. */
  onErr: (message: string) => void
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
export default memo(function DupesView({
  groups,
  ignored,
  onIgnore,
  onRestore,
  onClose,
  onMerge,
  onErr,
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
  const [mergeError, setMergeError] = useState<{
    text: string
    detail: string
    /** The same merge, without asking the reader to find the group again. */
    retry?: () => void
  } | null>(null)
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

  /** A merge is a cloud batch, and the pane's own 返回 button unmounts it
   *  while that batch can still be in flight. A late answer would otherwise
   *  write a fault line -- and a retry closure holding the old group -- into
   *  a component nobody is looking at any more. React 18 StrictMode reuses
   *  the ref after its first cleanup, so the flag is revived on mount. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  /** One press path for the group button and for the failure banner's retry.
   *  A fault line above the groups used to offer only 「忽略」: the group it
   *  belonged to was often scrolled out of the window by then, so the only
   *  way to try again was to find it and press 合并 a second time. */
  const mergeClaim = useRef(createPressClaim())
  const attemptMerge = async (g: DupeGroup, keeper: Doc) => {
    if (busy !== null) return
    // The group button and the fault banner's retry share this one path.
    // `busy` is committed after the press, so two presses in the same frame
    // would both read the old null and start two cloud batches.
    if (!mergeClaim.current.claim()) return
    setBusy(g.key)
    setMergeError(null)
    try {
      await onMerge(g, keeper)
    } catch (e) {
      if (!alive.current) return
      console.warn('[mendeley-ng] merge:', failureDetail(e))
      setMergeError({
        text: describeActionFailure(e, t),
        detail: failureDetail(e),
        retry: () => { void attemptMerge(g, keeper).catch((err) => ignoreFailure(FAILURE.mergeAnswerTail, err)) }
      })
    } finally {
      // The claim is a ref, so it comes back even when the pane unmounted.
      mergeClaim.current.release()
      if (alive.current) setBusy(null)
    }
  }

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
  // Fixed phrases, count sentences and the per-row open hint each follow
  // their own input instead of being rebuilt for every group and entry on
  // every App render.
  const labels = useMemo(() => dupeStaticLabels(t), [t])
  const counts = useMemo(() => dupeCountLines(t), [t])
  const rowLabels = useMemo(() => createDupeRowLabelCache(labels, t), [labels, t])
  const headStat = counts.head(open.length)
  const titleOnlyWarn = labels.titleOnlyWarn

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{labels.paneTitle}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={headStat} role="status" aria-live="off">{headStat}</span>
        {put.length > 0 && (
          <button
            className={'pane-head-btn' + (showIgnored ? ' primary' : '')}
            title={labels.dismissedHint}
            aria-pressed={showIgnored}
            onClick={() => setShowIgnored((v) => !v)}
          >
            {counts.dismissed(put.length)}
          </button>
        )}
        <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={onClose}>
          {labels.back}
        </button>
      </div>
      {mergeError && (
        // A fault is a line above the groups, not a replacement for them:
        // the other decisions on screen are still worth making. The raw
        // exception is only a tooltip and a console line.
        <div className="refs-error" role="alert" title={mergeError.detail}>
          <span>{mergeError.text}</span>
          <span className="grow" />
          <CopyValueButton
            value={mergeError.detail || mergeError.text}
            failure="复制失败"
            label="复制这条提示"
            onErr={onErr}
          />
          {mergeError.retry && (
            <button
              className="mini-btn"
              disabled={busy !== null}
              aria-busy={busy !== null || undefined}
              onClick={mergeError.retry}
            >
              {t('重试')}
            </button>
          )}
          <button className="mini-btn" onClick={() => setMergeError(null)}>
            {labels.errorIgnore}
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
          // One answer for the visible count and its whole-value tooltip, the
          // same shape as the other panes' .pane-head-stat.
          const rowStat = counts.rows(g.docs.length)
          return (
            <div key={g.key} className={'dupe-group' + (gone ? ' dupe-gone' : '')}>
              <div className="dupe-head">
                <span className="badge">{labels.reasons[g.reason]}</span>
                <span className="pane-head-stat" title={rowStat}>{rowStat}</span>
                {g.reason === 'title' && (
                  <span className="pane-warn" title={titleOnlyWarn}>{titleOnlyWarn}</span>
                )}
                <span className="grow" />
                <button
                  className="pane-head-btn"
                  title={gone ? labels.undoIgnoreHint : labels.ignoreHint}
                  onClick={() => (gone ? onRestore(idsOf(g)) : onIgnore(idsOf(g)))}
                >
                  {gone ? labels.undoIgnoreLabel : labels.ignoreLabel}
                </button>
                <button
                  className="primary pane-head-btn"
                  // One busy slot for the whole pane: starting a second group
                  // used to overwrite the first key, and the first group's
                  // `finally` then cleared 「合并中…」 for a merge still in
                  // flight.
                  disabled={busy !== null}
                  aria-busy={busy === g.key || undefined}
                  onClick={() => { void attemptMerge(g, keeper).catch((e) => ignoreFailure(FAILURE.mergeAnswerTail, e)) }}
                >
                  {busy === g.key ? labels.mergeBusy : labels.merge}
                </button>
              </div>
              {g.docs.map((d) => {
                const row = rowLabels.row(d)
                // `aria-label` names the action, so the metadata under the
                // title is silent, and the clipped `.n` span is too deep for
                // the touch tooltip to reach from the focused open button.
                // One sentence outside the button describes both.
                const metaId = `dupe-meta-${d.id}`
                return (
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
                    title={row.hint}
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
                      aria-label={row.hint}
                      aria-describedby={metaId}
                      aria-current={d.id === openId ? 'true' : undefined}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpen(d)
                      }}
                    >
                      <span className="t">
                        {row.title}
                        {d.localPdf ? '' : ' ·'}
                      </span>
                      <span className="n" title={row.meta}>{row.meta}</span>
                    </button>
                    <span className="sr-only" id={metaId}>{row.whole}</span>
                    {d.id === keeper.id ? (
                      <span className="badge">{labels.keeper}</span>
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
                        {labels.setKeeper}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
        {!listedGroups.length && (
          <div className="empty" role="status">
            <p>{put.length && !showIgnored
              ? t('这些组都被标为「不是重复」了。')
              : labels.noDuplicates}</p>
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
              {counts.more(remainingCount(page, key, listedGroups.length))}
            </button>
          </div>
        )}
        <ResultCapHint total={listedGroups.length} shown={limit} t={t} advice="none" />
      </div>
    </div>
  )
})
