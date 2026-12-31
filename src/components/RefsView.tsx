import { memo, useCallback, useMemo, useState } from 'react'
import ResultCapHint from './ResultCapHint'
import CopyValueButton from './CopyValueButton'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { READ_ON_DOUBLE_CLICK_PROPS } from '../lib/doubleClickRead'
import {
  firstPage,
  nextPage,
  pagingKey,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'
import HitSnippet from './HitSnippet'
import { paperTitleLine } from '../lib/paperTitleLine'
import { NO_IDS } from '../lib/emptyIds'
import { HITS_PER_PAPER, annotateNearGroups, groupHitsByDocId, shownHitCount } from '../lib/hitGroups'
import { hitPercent, hitProgressCounts, hitRowLabels, type HitRowLabels } from '../lib/hitRowLabels'
import { isActivationKey } from '../lib/keyboardScope'
import type { RowMenuAnchor } from '../lib/contextMenuKey'
import { TITLE_ORDER } from '../lib/columns'
import type { Doc, RefHit } from '../../shared/types'
import { useI18n } from '../lib/i18nContext'

interface Props {
  query: string
  hits: RefHit[]
  /** The library's one id index, built in App and shared with the other
   *  result panes; a hit only needs one O(1) answer about its paper. */
  docById: Map<string, Doc>
  /** A build can read thousands of PDFs; it is started by entering this pane,
   *  so it has to be stoppable and resumable from the same bar. */
  building: boolean
  stopped: boolean
  stopping: boolean
  /** A lookup is in flight; the old hits are not an answer to the new word. */
  searching: boolean
  progress: { done: number; total: number } | null
  status: { indexed: number; total: number } | null
  error: string | null
  /** The technical text, one hover away. Never the visible sentence. */
  errorDetail?: string | null
  onRetry: () => void
  /** Where a failed copy of the fault line says so. The raw diagnostic is
   *  one hover away; this makes it one press away too. */
  onErr: (message: string) => void
  onCancel: () => void
  onBuild: () => void
  onClose: () => void
  /** The last exit from a miss over a finished index: clear the word in the
   *  main box and give the library table back, so a screen reader or a touch
   *  reader landing on the miss sentence has a press of their own. */
  onClearSearch: () => void
  /** The empty pane asks for a local PDF directory; open the sheet on the
   *  section that holds it instead of making the reader find "设置" first. */
  onOpenSettings: () => void
  /** The first screen names a box that lives in the toolbar. Give the reader
   *  the caret there instead of an empty pane with no press. */
  onFocusSearch: () => void
  onOpen: (d: Doc, page: number) => void
  /** The same row menu as the table and the search cards, for a hit whose
   *  paper is still in the library. */
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
}

interface RefsRowProps {
  id: string
  hs: RefHit[]
  d: Doc | undefined
  near: boolean
  query: string
  labels: HitRowLabels
  /** Keep the other memoised rows stable when a paper is expanded. */
  shownHits: number
  onOpen: (d: Doc, page: number) => void
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
  onBuild: () => void
  onExpand: (id: string) => void
}

/** The references row is the fourth windowed row with its own render
 *  boundary. A build pushes progress into this pane while up to forty papers
 *  and their snippets are on screen; the two hit panels deliberately share
 *  their CSS and their paging rule, so they share this cost rule too. */
const RefsRow = memo(function RefsRow({
  id, hs, d, near, query, labels, shownHits, onOpen, onContextMenu, onBuild, onExpand
}: RefsRowProps) {
  const isOpen = shownHits > HITS_PER_PAPER
  return (
    // Double clicking a hit reads the paper it belongs to, at the
    // page the single click already opened.
    <div
      data-id={id}
      className="ft-row"
      {...READ_ON_DOUBLE_CLICK_PROPS}
      onContextMenu={d && onContextMenu ? (e) => onContextMenu(d, e) : undefined}
    >
      <div
        className={'ft-title' + (d ? '' : ' is-gone')}
        role={d ? 'button' : undefined}
        tabIndex={d ? 0 : undefined}
        aria-keyshortcuts={d ? SHORTCUT_ACCESSIBLE_KEYS.activation : undefined}
        onClick={d ? () => onOpen(d, hs[0]!.page) : undefined}
        onKeyDown={d ? (e) => {
          if (!isActivationKey(e)) return
          e.preventDefault()
          onOpen(d, hs[0]!.page)
        } : undefined}
        title={paperTitleLine(d)}
        aria-disabled={d ? undefined : true}
      >
        <span className="ft-name">{d?.title || labels.untitled}</span>
        <span className="ft-meta">
          {d?.year ? ` ${d.year}` : ''}
          {d?.source ? ` · ${d.source}` : ''}
        </span>
        {near ? (
          <span className="ft-near" title={labels.nearTitle}>
            {labels.near}
          </span>
        ) : null}
        {!d ? (
          <>
            <span className="ft-gone" title={labels.goneTitle}>
              {labels.gone}
            </span>
            <button className="mini-btn" onClick={onBuild}>
              {labels.rebuild}
            </button>
          </>
        ) : null}
      </div>
      {hs.slice(0, shownHits).map((h, i) => (
        <div
          key={i}
          className={'ft-hit' + (d ? '' : ' is-gone')}
          role={d ? 'button' : undefined}
          tabIndex={d ? 0 : undefined}
          aria-keyshortcuts={d ? SHORTCUT_ACCESSIBLE_KEYS.activation : undefined}
          onClick={d ? () => onOpen(d, h.page) : undefined}
          onKeyDown={d ? (e) => {
            if (!isActivationKey(e)) return
            e.preventDefault()
            onOpen(d, h.page)
          } : undefined}
          title={d ? labels.openPage : labels.gone}
          aria-disabled={d ? undefined : true}
        >
          <span className="pg">p{h.page}</span>
          <span className="ft-snip" title={h.snippet}>
            <HitSnippet
              text={h.snippet}
              query={query}
              near={h.near}
              terms={h.terms}
              matchOffset={h.matchOffset}
              matchLength={h.matchLength}
            />
          </span>
        </div>
      ))}
      {hs.length > HITS_PER_PAPER && (
        // Hover styling on a plain div promised a press that never
        // came. This is the same one-press expander as the full-text
        // panel, so the rest of a paper's hits are reachable here
        // too. Keeping the press mounted after the fold opens is the
        // NotesView rule: the caret stays on the control that changed
        // the list, and aria-expanded can finally answer true.
        <button
          className="ft-more"
          aria-expanded={isOpen}
          onClick={() => onExpand(id)}
        >
          {isOpen ? labels.foldHits : labels.moreHits(hs.length - shownHits)}
        </button>
      )}
    </div>
  )
})

/**
 * References results. Like the full-text panel this replaces the document
 * list, because a hit is a place at the end of a PDF, not a row in the
 * catalogue. The two panels deliberately share their CSS so the reader does
 * not have to learn a second list.
 */
export default memo(function RefsView({
  query,
  hits,
  docById,
  building,
  stopped,
  stopping,
  searching,
  progress,
  status,
  error,
  errorDetail,
  onRetry,
  onErr,
  onCancel,
  onBuild,
  onClose,
  onClearSearch,
  onOpenSettings,
  onFocusSearch,
  onOpen,
  onContextMenu
}: Props) {
  const t = useI18n()
  const groups = useMemo(() =>
    annotateNearGroups(groupHitsByDocId(hits, docById))
      // The library's one shared collator: `localeCompare` constructs a new
      // Intl.Collator on every comparison, which is the cost already removed
      // from the main table's title column.
      .sort((a, b) => TITLE_ORDER.compare(a.d?.title ?? a.id, b.d?.title ?? b.id)),
  [hits, docById])

  // A surname shared by hundreds of papers puts hundreds of groups here, each
  // with four snippet rows. Drawing all of them in one commit is the stall the
  // full-text panel already answers with a window; reuse the same rule so the
  // two panels that share their CSS also share their cost. The window resets
  // during render when the answer changes, so no stale full-size list is
  // painted once before an effect can clear it. `hits` and `docById` also
  // rebuild `groups` at a constant query, so the identity has to name them.
  const key = pagingKey(query, hits.length, docById.size)
  const [page, setPage] = useState<ResultPage>(() => firstPage(key))
  const limit = shownLimit(page, key, groups.length)
  const more = nextPage(page, key, groups.length)
  const [expanded, setExpanded] = useState<{ key: string; ids: Set<string> }>(() => ({
    key, ids: new Set()
  }))
  const openIds = expanded.key === key ? expanded.ids : NO_IDS
  // Same stable delegate as the full-text pane; the row boundary is worth
  // nothing if an inline arrow in the map hands out a new function on every
  // progress push.
  const onExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const ids = new Set(prev.key === key ? prev.ids : [])
      if (ids.has(id)) ids.delete(id)
      else ids.add(id)
      return { key, ids }
    })
  }, [key])

  const pct = hitPercent(progress?.done, progress?.total)
  const bar = hitProgressCounts(progress?.done, progress?.total)
  // The two result panels share these sentences and the key gesture. Up to
  // forty papers and four snippets each are painted per page, so answering
  // them once per language keeps a query keystroke out of the dictionary.
  const labels = useMemo(() => hitRowLabels(t), [t])
  // The head stat is the only `.pane-head-stat` here that carries a whole
  // sentence, and the head has two buttons competing for width. One answer
  // feeds both the visible (ellipsising) text and its full-string tooltip,
  // so a narrow pane never swallows the reason the index is unavailable.
  const headStat = status
    ? t('已索引 {indexed} / {total} 篇', {
        indexed: status.indexed,
        total: status.total
      })
    : error
      ? t('参考文献索引状态暂时读不到')
      : t('正在读取索引状态…')
  // The progress bar's short explanation is capped at 40% and ellipsised,
  // while FullTextView's equivalent already carries a tooltip. One answer
  // feeds both so a narrow pane keeps the whole reason on hover.
  const currentHint = t('只读取每篇 PDF 末尾的参考文献段')

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('参考文献')}</span>
        <span className="grow" />
        {/* The index count changes on every progress tick. The whole sentence
            stays in the title and in the visible text; the sibling panes
            already took their head stats out of the polite live region. */}
        <span className="pane-head-stat" title={headStat} role="status" aria-live="off">
          {headStat}
        </span>
        <button
          className="pane-head-btn"
          disabled={building}
          aria-busy={building || undefined}
          title={t('读取每篇本地 PDF 末尾的参考文献段；已索引且文件未变的会跳过')}
          onClick={onBuild}
        >
          {building ? t('索引中 {pct}%', { pct }) : t('建索引')}
        </button>
        <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={onClose}>
          {t('返回列表')}
        </button>
      </div>

      {building && (
        <>
          {/* The counted line, the file name and the 停止 button change on
              every push. A polite region over the whole bar replayed all of
              them dozens of times in one build, so one stable stage sentence
              does the announcing and the visible row stays out of the live
              region. The native progress bar keeps its own numbers. */}
          <span className="sr-only" role="status" aria-live="polite">
            {t('正在建立参考文献索引…')}
          </span>
          <div className="batch-bar" aria-live="off">
            <span>
              {t('正在读取参考文献 {done} / {total}（{pct}%）', {
                done: progress?.done ?? 0,
                total: progress?.total ?? 0,
                pct
              })}
            </span>
            <span className="ft-current" title={currentHint}>{currentHint}</span>
            {/* The at-a-glance answer to "how far along is it". A native
                determinate bar also gives assistive tech the numbers without
                turning the whole bar into a progressbar. */}
            <progress
              className="refs-progress"
              value={bar.value}
              max={bar.max}
              aria-label={t('建索引进度')}
            />
            <span className="grow" />
            <button
              className="danger mini-btn"
              disabled={stopping}
              aria-busy={stopping || undefined}
              title={t('停下这次索引，已经读过的会留着')}
              onClick={onCancel}
            >
              {t(stopping ? '正在停止…' : '停止')}
            </button>
          </div>
        </>
      )}

      {stopped && !building && (
        // A stop is a decision the reader made, not a fault. Keep the way back
        // on the same pane so continuing is one press, not a hunt for a
        // disabled button that only says how far it got.
        <div className="refs-stopped" role="status">
          <span>{t('已停止，读过的都留着；下次建索引会接着读。')}</span>
          <span className="grow" />
          <button className="pane-head-btn" onClick={onBuild}>
            {t('继续建索引')}
          </button>
        </div>
      )}

      {error ? (
        // A fault is a line across the top, not a replacement for the whole
        // panel: the hits already on screen are still worth reading, and an
        // empty pane with one English exception in it gives the reader
        // nothing to do next.
        <div className="refs-error" role="alert" title={errorDetail || undefined}>
          <span>{error}</span>
          <span className="grow" />
          <CopyValueButton
            value={errorDetail || error}
            failure="复制失败"
            label="复制这条提示"
            onErr={onErr}
          />
          <button
            className="primary pane-head-btn"
            onClick={onRetry}
          >
            {t('重试')}
          </button>
        </div>
      ) : null}

      {!building && !status && error ? (
        // The IPC read is given a deadline now. A fault is not a loading
        // state and its old advice -- close the panel and reopen it -- only
        // sent the same call into the same stall. The banner above owns the
        // button; this line says what did not change. The list disappears
        // when this arrives, so the replacement has to be announced.
        <div className="empty" role="alert">
          <p>{t('索引状态没读出来。')}</p>
          <p className="sub">{t('文献和索引都没有改动，点上面的「重试」再读一次即可。')}</p>
        </div>
      ) : !building && !status ? (
        // The count comes over IPC. Until it answers, "还没有索引" is a
        // conclusion about something that has not been looked at yet.
        <div className="empty" role="status">
          <p>{t('正在读取索引状态…')}</p>
          <p className="sub">{t('读取需要一点时间，长时间没有结果会给出重试按钮。')}</p>
        </div>
      ) : !building && status && !status.total ? (
        <div className="empty" role="status">
          <p>{t('没有可索引的 PDF。')}</p>
          <p className="sub">
            {t('库里还没有带本地 PDF 的文献。参考文献是从 PDF 末尾现读的，先同步或下载 PDF。')}
          </p>
          <button className="ft-empty-action" onClick={onOpenSettings}>
            {t('打开设置')}
          </button>
        </div>
      ) : !building && !status?.indexed ? (
        <div className="empty">
          <p>{t('还没有参考文献索引。')}</p>
          <p className="sub">
            {t('建索引会读一遍每篇本地 PDF 的末尾几页，找「References / 参考文献」那一段。')}{' '}
            {t('参考文献索引是单独建的，从每篇 PDF 末尾现读，和正文索引互不影响。')}
          </p>
          {status?.total ? (
            <button className="ft-empty-action" onClick={onBuild}>
              {t('建索引（{n} 篇）', { n: status.total })}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="ft-list">
          {!query.trim() ? (
            <div className="empty">
              {t('输入要找的词')}
              <button className="ft-empty-action" onClick={onFocusSearch}>
                {t('聚焦搜索框')}
              </button>
            </div>
          ) : building ? (
            // `query` is the live value of the toolbar search box. A polite
            // region here replayed the whole sentence (and the word) on every
            // key while the index was being built; the sr-only stage sentence
            // above and the native progress bar own the announcement.
            <div className="empty" role="status" aria-live="off">{t('正在建立索引，稍后就能搜「{query}」…', { query })}</div>
          ) : searching ? (
            <div className="empty" role="status">{t('正在查找…')}</div>
          ) : !groups.length ? (
            // Same reason as the building line: a query-driven "not found"
            // sentence with two buttons is not a stage announcement. The
            // terminal state is announced once by the sr-only line above.
            <div className="empty" role="status" aria-live="off">
              <p>{t('参考文献里没找到「{query}」。', { query })}</p>
              <p className="sub">
                {t('只搜每篇 PDF 末尾识别出的参考文献段；找不到该段的文献不在这次范围内。')}
              </p>
              {/* An explanation of the search range is not an exit. When the
                  index has not covered the whole library, the same button the
                  full-text pane offers is the one action that can widen it.
                  Once every paper has been read, widening is no longer
                  possible and the reader still needs a press: clear the word
                  in the main box and give the library table back. The two
                  other panes already end every terminal state in a button. */}
              {status && status.indexed < status.total ? (
                <button className="ft-empty-action" onClick={onBuild}>
                  {t('继续索引')}
                </button>
              ) : (
                <button className="ft-empty-action" onClick={onClearSearch}>
                  {t('清空搜索')}
                </button>
              )}
            </div>
          ) : (
            <>
              {groups.slice(0, limit).map(({ id, hs, d, near }) => (
                <RefsRow
                  key={id}
                  id={id}
                  hs={hs}
                  d={d}
                  near={near}
                  query={query}
                  labels={labels}
                  shownHits={shownHitCount(openIds, id, hs)}
                  onOpen={onOpen}
                  onContextMenu={onContextMenu}
                  onBuild={onBuild}
                  onExpand={onExpand}
                />
              ))}
              {more && (
                <div className="ft-more-pager">
                  <button className="ft-empty-action" onClick={() => setPage(more)}>
                    {labels.morePapers(remainingCount(page, key, groups.length))}
                  </button>
                </div>
              )}
              <ResultCapHint total={groups.length} shown={limit} t={t} />
            </>
          )}
        </div>
      )}
    </div>
  )
})
