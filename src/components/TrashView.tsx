import { memo, useDeferredValue, useId, useMemo, useState } from 'react'
import ResultCapHint from './ResultCapHint'
import type { Doc } from '../../shared/types'
import { boundedSkipSampleName } from '../../shared/skipSample'
import { createTrashHayCache } from '../lib/trashHay'
import { PANE_FILTER_CAP, clipPaneFilterText, paneFilterAtCap, shouldClearPaneFilter } from '../lib/paneFilterInput'
import { inputCapMessage } from '../lib/inputCeiling'
import {
  createTrashHintCache,
  trashRestoreHoldHint,
  trashRowMetaLine,
  trashRowStaticLabels,
  type TrashRowLabels
} from '../lib/trashRowLabels'
import { useI18n } from '../lib/i18nContext'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import {
  firstPage,
  nextPage,
  pagingKey,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'

interface Props {
  docs: Doc[]
  onClose: () => void
  onRestore: (id: string) => void
  /** A restore is a cloud call. Name the row being restored so its button
   *  can say so, and hold the other rows while the answer is out. */
  restoringId?: string | null
  onPurge?: (id: string) => void
  /** Empty the whole bin in one press. Optional for the same reason as
   *  `onPurge`: a caller with no destructive path should not have to invent
   *  one, and the button simply does not appear. */
  onPurgeAll?: () => void
  /** Open one of the trashed papers.
   *
   *  The bin is a list of names, but "do I want this back" is a question
   *  about the paper, and a name is not enough to answer it.  Without this
   *  the reader has to restore a document they cannot see, go find it in
   *  five thousand, and come back — or more likely decide from the title
   *  alone, which is how a wrong restore happens. */
  onOpen: (d: Doc) => void
  /** Which paper the right pane is showing.  Several deleted entries can
   *  share a title, so the one being looked at has to say so. */
  openId?: string | null
}

interface TrashRowProps {
  d: Doc
  openId?: string | null
  openHint: string
  restoringId?: string | null
  labels: TrashRowLabels
  onOpen: (d: Doc) => void
  onRestore: (id: string) => void
  onPurge?: (id: string) => void
}

/** One row of the bin. The filter box answers a keystroke on this frame and
 *  the deferred value repaints the list on the next one; without a boundary
 *  that repaint re-interpolated the open hint, the untitled fallback, the PDF
 *  tag and three button sentences for every visible row. The parent now only
 *  answers which row is open and which is restoring. */
const TrashRow = memo(function TrashRow({
  d, openId, openHint, restoringId, labels, onOpen, onRestore, onPurge
}: TrashRowProps) {
  const meta = trashRowMetaLine(d, labels)
  // The open button's `aria-label` hides the author/year/PDF line from its
  // accessible name; the line is what decides whether to restore the paper.
  const metaHintId = useId()
  return (
    <div
      // which paper a row is cannot be asked by position: the same
      // class carries the duplicate group's rows too, and a check that
      // names one has to be able to name it
      data-id={d.id}
      className={'trash-row' + (d.id === openId ? ' open' : '')}
      title={openHint}
      // The row is a container, not a button. An ARIA button role makes
      // its children presentational to a screen reader, so 恢复 and
      // 彻底删除 inside it could not be reached at all. The open press
      // is a real button now: it owns Enter/Space and the focus ring,
      // while the whole row still answers a mouse click.
      onClick={() => onOpen(d)}
    >
      <button
        type="button"
        className="trash-row-open"
        aria-label={openHint}
        aria-describedby={metaHintId}
        aria-current={d.id === openId ? 'true' : undefined}
        onClick={(e) => {
          e.stopPropagation()
          onOpen(d)
        }}
      >
        <span className="t">{d.title || labels.untitled}</span>
        <span className="n" title={meta}>{meta}</span>
      </button>
      <span id={metaHintId} className="sr-only">{meta}</span>
      <button
        className="pane-head-btn"
        disabled={restoringId != null}
        aria-busy={restoringId === d.id || undefined}
        title={trashRestoreHoldHint(restoringId, d.id, labels.restoreHoldHint)}
        // the row opens the paper, so this one has to say it is not
        // the row: pressing 恢复 and having the right pane jump to a
        // different paper is the sort of surprise that makes people
        // stop pressing buttons in a list they are using to decide
        onClick={(e) => {
          e.stopPropagation()
          onRestore(d.id)
        }}
      >
        {restoringId === d.id ? labels.restoring : labels.restore}
        {/* A disabled button is not a focus stop, so the hold reason needs
            to be part of its accessible name as well as its tooltip. */}
        {trashRestoreHoldHint(restoringId, d.id, labels.restoreHoldHint) && (
          <span className="sr-only"> · {labels.restoreHoldHint}</span>
        )}
      </button>
      {onPurge && (
        <button
          className="danger pane-head-btn"
          title={labels.purgeHint}
          // The visible word is the prefix, so the name still matches what
          // is on the button (WCAG 2.5.3) while telling a screen-reader
          // user which paper a destructive press will remove forever.
          aria-label={`${labels.purge} ${boundedSkipSampleName(d.title || labels.untitled)}`}
          onClick={(e) => {
            e.stopPropagation()
            onPurge(d.id)
          }}
        >
          {labels.purge}
        </button>
      )}
    </div>
  )
})

/**
 * Trash browser.  Restoring puts the document back in the library but does not
 * reinstate its folder memberships — Mendeley drops those on trash, and saying
 * so beats letting the user wonder where their folders went.
 */
export default memo(function TrashView({
  docs,
  onClose,
  onRestore,
  restoringId,
  onPurge,
  onPurgeAll,
  onOpen,
  openId
}: Props) {
  const t = useI18n()
  const [q, setQ] = useState('')
  /** Reaching the ceiling is worth one sentence: a paste into the bin's
   *  filter used to lose its tail with no explanation at all. */
  const atCap = paneFilterAtCap(q)
  const capMessage = useMemo(() => inputCapMessage(t, t('筛选词'), PANE_FILTER_CAP), [t])
  // A bin can hold years of deletions. Drawing it is windowed to 40 rows,
  // so the folded hay is cached per row object instead of being rebuilt for
  // every row on every key. The box answers the key on this frame and the
  // list catches up through the deferred value.
  const deferredQuery = useDeferredValue(q)
  const hay = useMemo(() => createTrashHayCache(), [])
  // The hover sentence is another property of the row and the language, so
  // it is cached per row like the hay instead of interpolated on each paint.
  const hints = useMemo(() => createTrashHintCache(), [])
  /** The fixed words are a property of the language, not of a row. */
  const labels = useMemo(() => trashRowStaticLabels(t), [t])

  const rows = useMemo(
    () => hay.rows(docs, deferredQuery),
    [docs, deferredQuery, hay]
  )

  // One press for the next window, shared with the annotation, full-text and
  // references panes. The filter is part of the answer's identity, but a
  // restore or a purge changes `docs` at a constant filter: an expanded
  // window must not be carried onto that new answer.
  const key = pagingKey(deferredQuery, docs.length)
  const [page, setPage] = useState<ResultPage>(() => firstPage(key))
  const limit = shownLimit(page, key, rows.length)
  const more = nextPage(page, key, rows.length)

  // This is the longest sentence in the pane head and the first to be cut in
  // a narrow right column; the tooltip keeps its two instructions readable.
  const headStat = useMemo(() => t('{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹', {
    shown: rows.length,
    total: docs.length
  }), [rows.length, docs.length, t])

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('回收站')}</span>
        <span className="grow" />
        {/* This is the longest sentence in the pane head: announcing it once
            per filter keystroke repeats two fixed instructions for one number. */}
        <span className="pane-head-stat" title={headStat} role="status" aria-live="off">{headStat}</span>
        {onPurgeAll && (
          <button
            className="danger pane-head-btn"
            disabled={!docs.length}
            title={t('逐条彻底删除回收站里的全部文献，云端记录一并删除，不可恢复；筛选不影响范围')}
            onClick={onPurgeAll}
          >
            {t('清空回收站')}
          </button>
        )}
        <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={onClose}>
          {t('返回库')}
        </button>
      </div>
      <div className="pane-search">
        <input
          aria-label={t('在回收站里筛选')}
          placeholder={t('在回收站里筛选')}
          value={q}
          maxLength={PANE_FILTER_CAP}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.paneFilter}
          title={t('按 Esc 清空筛选')}
          aria-describedby={atCap ? 'trash-filter-cap-hint' : undefined}
          onChange={(e) => setQ(clipPaneFilterText(e.target.value))}
          onKeyDown={(e) => {
            if (q && shouldClearPaneFilter(e)) {
              e.preventDefault()
              e.stopPropagation()
              setQ('')
            }
          }}
        />
        {atCap && (
          <span
            id="trash-filter-cap-hint"
            className="cap-hint search-cap-hint"
            aria-live="off"
            title={capMessage}
          >
            {t('已达上限')}
            <span className="sr-only">{capMessage}</span>
          </span>
        )}
        {q && (
          <button
            className="search-clear"
            title={t('清空搜索')}
            aria-label={t('清空搜索')}
            onClick={() => setQ('')}
          >
            ×
          </button>
        )}
      </div>
      <div className="folders trash-list">
        {rows.slice(0, limit).map((d) => (
          <TrashRow
            key={d.id}
            d={d}
            openId={openId}
            openHint={hints.hintFor(d, t)}
            restoringId={restoringId}
            labels={labels}
            onOpen={onOpen}
            onRestore={onRestore}
            onPurge={onPurge}
          />
        ))}
        {!rows.length && (
          <div className="empty" role="status">
            {deferredQuery ? t('没有匹配的文献') : t('回收站是空的')}
            {/* An empty answer caused by the filter must not look like an
                empty bin. The pane's × is the mouse shortcut; touch and
                screen-reader users land on this sentence, so the way out
                has to be here too, with the same `setQ('')` path. */}
            {deferredQuery && (
              <button className="ft-empty-action" onClick={() => setQ('')}>
                {t('清空搜索')}
              </button>
            )}
          </div>
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 篇…', { n: remainingCount(page, key, rows.length) })}
            </button>
          </div>
        )}
        <ResultCapHint total={rows.length} shown={limit} t={t} />
      </div>
    </div>
  )
})
