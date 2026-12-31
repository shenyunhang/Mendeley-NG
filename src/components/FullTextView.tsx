import { memo, useCallback, useMemo, useState } from 'react'
import ResultCapHint from './ResultCapHint'
import CopyValueButton from './CopyValueButton'
import { type Doc, type FtHit, type FtStatus } from '../../shared/types'
import { shownSkipCount } from '../../shared/skipSample'
import { budgetWords, fullTextStatusLines } from '../lib/fullTextStatusLines'
import { compareDocs, type SortKey } from '../lib/columns'
import HitSnippet from './HitSnippet'
import { describeLookupFailure } from '../lib/localLookupTimeout'
import { failureDetail } from '../lib/actionFailure'
import { readerFailureLine } from '../lib/readerFailureLine'
import { paperTitleLine } from '../lib/paperTitleLine'
import { NO_IDS } from '../lib/emptyIds'
import { HITS_PER_PAPER, annotateNearGroups, groupHitsByDocId, shownHitCount } from '../lib/hitGroups'
import { hitPercent, hitProgressCounts, hitRowLabels, type HitRowLabels } from '../lib/hitRowLabels'
import { isActivationKey } from '../lib/keyboardScope'
import type { RowMenuAnchor } from '../lib/contextMenuKey'
import { skipNamesTitle, skipReasonLine } from '../lib/skipNames'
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

/** How many of the bounded skip sample become chips. The tooltip keeps the
 *  whole sample, but the count on the last chip must name this same prefix. */
const SKIP_CHIPS_SHOWN = 6

interface Props {
  query: string
  hits: FtHit[]
  /** A lookup for this word is still out. Old hits must not stand in for it:
   *  they belong to a word the reader has already replaced, and an empty
   *  list must not be read as "not found" before anybody has looked. */
  searching: boolean
  /** The library's one id index, built in App. A result panel only ever asks
   *  "which paper is this hit about?"; rebuilding that index here on every
   *  library write made three copies of a several-thousand-row Map. */
  docById: Map<string, Doc>
  /** How the reader has asked for papers to be ordered.  The same answer
   *  governs this list as the catalogue's: a hit is a place inside a paper,
   *  but what is being listed is still papers, and a control that says 排序
   *  has to mean the same thing whichever list it is looking at. */
  sort: { key: SortKey; dir: 1 | -1 }
  status: FtStatus | null
  /** A lookup that rejected. It is not an empty answer: offering a rebuild
   *  for a read fault would throw away a working index. */
  error: unknown
  onRetry: () => void
  /** The status read has its own ceiling and can fail on its own. Leaving the
   *  pane and coming back is not the answer; the head carries this retry. */
  onRetryStatus: () => void
  onClose: () => void
  onOpen: (d: Doc, page: number) => void
  onBuild: (rebuild: boolean) => void
  /** A refused stopping command needs a visible answer. The references pane
   *  already owns this state; without it every press advances the command
   *  epoch and only the last one is allowed to publish status. */
  stopping: boolean
  onCancel: () => void
  onClear: () => void
  /** Open the settings sheet on the section that holds the page budget.
   *  Saying "去设置里改" is half an answer when the number is four screens
   *  down a scrolling box: the reader has been told which knob and still has
   *  to find it, which is the part they were already failing at. */
  onOpenSettings: () => void
  /** Where a failed copy of the fault line says so. The clipboard has its
   *  own ceiling; without this the reader sees nothing when it refuses. */
  onErr: (message: string) => void
  /** The first screen says 输入要找的词 but the box it means lives in the
   *  toolbar. One press puts the caret there instead of leaving an empty pane
   *  with no next step. */
  onFocusSearch: () => void
  /** The table's row menu, on a hit whose paper is still in the library. */
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
}

interface FullTextRowProps {
  id: string
  list: FtHit[]
  d: Doc | undefined
  near: boolean
  query: string
  labels: HitRowLabels
  /** The set of papers whose extra snippets are unfolded. Its identity is
   *  stable until one is actually unfolded, so a status push does not reach
   *  a row through this prop. */
  openIds: ReadonlySet<string>
  onOpen: (d: Doc, page: number) => void
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
  onBuild: (rebuild: boolean) => void
  /** Stable for one query; the row does not need its own state updater. */
  onExpand: (id: string) => void
}

/**
 * One paper's title and its visible snippets have their own render boundary.
 *
 * The index publishes a fresh status every 300ms while it is building, and
 * `FullTextView` is memoised but still owns that status: each push used to
 * redraw up to forty papers with four snippet rows each, re-running the
 * marking rule inside every `HitSnippet` element even though `HitSnippet`
 * itself is memoised. With a boundary that receives the group's own array,
 * the fixed labels and a stable delegate, a progress tick now only paints
 * the head and the batch bar.
 */
const FullTextRow = memo(function FullTextRow({
  id, list, d, near, query, labels, openIds, onOpen, onContextMenu, onBuild, onExpand
}: FullTextRowProps) {
  const shownHits = shownHitCount(openIds, id, list)
  return (
    <div
      data-id={id}
      className="ft-row"
      onContextMenu={d && onContextMenu ? (e) => onContextMenu(d, e) : undefined}
    >
      <div
        className={'ft-title' + (d ? '' : ' is-gone')}
        role={d ? 'button' : undefined}
        tabIndex={d ? 0 : undefined}
        aria-keyshortcuts={d ? SHORTCUT_ACCESSIBLE_KEYS.activation : undefined}
        onClick={d ? () => onOpen(d, list[0].page) : undefined}
        onKeyDown={d ? (e) => {
          if (!isActivationKey(e)) return
          e.preventDefault()
          onOpen(d, list[0].page)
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
            <button className="mini-btn" onClick={() => onBuild(true)}>
              {labels.rebuild}
            </button>
          </>
        ) : null}
      </div>
      {list.slice(0, shownHits).map((h, i) => (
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
      {/* The press stays mounted after the fold opens, as it does in NotesView.
          Unmounting it dropped the caret on document.body, and aria-expanded
          could never be true. `list.length > HITS_PER_PAPER` is the same fold
          rule shownHitCount uses, so the button exists only where it does
          something. */}
      {list.length > HITS_PER_PAPER && (
        <button
          className="ft-more"
          aria-expanded={openIds.has(id)}
          onClick={() => onExpand(id)}
        >
          {openIds.has(id) ? labels.foldHits : labels.moreHits(list.length - shownHits)}
        </button>
      )}
    </div>
  )
})

/**
 * Full-text results.  It replaces the document list rather than filtering it,
 * because a hit is a place inside a paper, not a paper: the row that matters
 * is the snippet, and the list would only get in the way of it.
 */
export default memo(function FullTextView({
  query,
  hits,
  searching,
  docById,
  sort,
  status,
  error,
  onRetry,
  onRetryStatus,
  onClose,
  onOpen,
  onBuild,
  stopping,
  onCancel,
  onClear,
  onOpenSettings,
  onErr,
  onFocusSearch,
  onContextMenu
}: Props) {
  const t = useI18n()
  const failureText = error === null
    ? null
    : describeLookupFailure(error, t('正文检索失败'), t)
  // The translated sentence is the actionable line; the raw pdf.js / Node
  // text is the diagnostic. The references pane keeps the raw detail one
  // hover and one copy press away, and the index reader has exactly the same
  // need when an install-dependent 「PDF 打不开」 failure arrives.
  const failureDetailText = error === null ? null : failureDetail(error)
  // A status that has not arrived yet is not a limited index: until it does,
  // the panel must not claim a three-page budget it has no evidence for. The
  // three long sentences answer to `status` and the language only, so a
  // paging press or a query keystroke does not translate them again.
  const statusLines = useMemo(() => fullTextStatusLines(status, t), [status, t])
  const { everyPage, indexReason, indexStat, budgetReason } = statusLines
  // The raw pdf.js message is a diagnostic, not interface copy. Classify it
  // once per status answer; `detail` stays in the tooltip for bug reports.
  const readerLine = useMemo(() => readerFailureLine(status?.reader), [status?.reader])
  // One row per document, with every page it matched on, in the order the
  // reader asked for.  Without this a hit comes out in the order it happens
  // to sit in the index file, which is the order the papers were read in and
  // means nothing to anybody looking at the list.
  const groups = useMemo(() => {
    const withDoc = annotateNearGroups(groupHitsByDocId(hits, docById))
    withDoc.sort((a, b) => {
      if (!a.d || !b.d) return a.d ? -1 : b.d ? 1 : 0
      return compareDocs(a.d, b.d, sort.key, sort.dir)
    })
    return withDoc
  }, [hits, docById, sort])

  // A broad word can match thousands of papers, each with four snippet rows.
  // Drawing all of them in one commit stalled the main thread; the catalogue
  // is virtualised for exactly this reason. The window resets during render
  // as soon as the answer changes, so no stale full-size list is ever painted.
  // The sort control is part of that answer too: it reorders `groups` without
  // touching `query`, and an expanded window over a newly sorted answer both
  // promises the wrong remainder and paints up to RESULT_MAX_SHOWN groups.
  const key = pagingKey(query, sort.key, sort.dir, hits.length, docById.size)
  const [page, setPage] = useState<ResultPage>(() => firstPage(key))
  const limit = shownLimit(page, key, groups.length)
  const more = nextPage(page, key, groups.length)

  // Four hits per paper keep the first paint cheap, but the rest used to be
  // announced as a dead-end line of text. The ids are tied to the same answer
  // identity as the page, in the same render-phase way, so a new word or a
  // new answer starts folded.
  const [expanded, setExpanded] = useState<{ key: string; ids: Set<string> }>(() => ({
    key, ids: new Set()
  }))
  const openIds = expanded.key === key ? expanded.ids : NO_IDS
  // One stable delegate for the whole window. An inline arrow in the map
  // would hand every row a new function on every status push and undo the
  // row boundary; the answer identity is the only thing it needs to know.
  const onExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const ids = new Set(prev.key === key ? prev.ids : [])
      if (ids.has(id)) ids.delete(id)
      else ids.add(id)
      return { key, ids }
    })
  }, [key])

  const building = status?.building
  const pct = hitPercent(status?.done, status?.total)
  const bar = hitProgressCounts(status?.done, status?.total)
  // The two result panels share these sentences and the key gesture. Up to
  // forty papers and four snippets each are painted per page, so answering
  // them once per language keeps a query keystroke out of the dictionary.
  const labels = useMemo(() => hitRowLabels(t), [t])

  /**
   * Which papers did not make it, and why.  "5237 / 5245" on its own cannot
   * answer the question a reader actually has when a search comes back
   * empty: is the word not in the library, or is it in this one paper that
   * has no text layer?  Only the second one is something they can do
   * anything about.
   */
  const skipTotal = shownSkipCount(status?.skippedTotal, status?.skipped.length ?? 0)
  // The index pushes a fresh status every 300ms while it is building. The
  // sample of names is bounded, but joining it in the JSX attribute rebuilt
  // the tooltip on every one of those messages; the value only changes with
  // the sample, the real total and the language. The tooltip also has to say
  // how many papers the sample left out, or it reads as a complete list.
  const skipTitle = useMemo(
    () => skipNamesTitle(status?.skipped.map((s) => s.name) ?? [], skipTotal, t),
    [status?.skipped, skipTotal, t]
  )
  const skipNote = useMemo(() => (status?.skipped.length ? (
    <div className="ft-skipped">
      <span>
        {t('{n} 篇没能进索引，搜不到的词可能就在其中：', { n: skipTotal })}
      </span>
      {status.skipped.slice(0, SKIP_CHIPS_SHOWN).map((s, i) => {
        // The reason is a fixed phrase written by the indexer, not reader
        // data: interface words belong in the dictionary, the file name does
        // not. Without this the one row that explains why a paper is missing
        // stayed Chinese in an English interface. The tooltip and the text
        // are one string, answered once per chip by the shared rule.
        const line = skipReasonLine(s, t)
        // Two skipped papers can share a basename; position keeps the key
        // unique even when the quoted names are equal or clipped.
        return <span key={`${i}-${s.name}`} className="ft-skip" title={line}>{line}</span>
      })}
      {skipTotal > SKIP_CHIPS_SHOWN ? (
        <span
          className="ft-skip"
          title={skipTitle}
        >
          {t('等 {n} 篇', { n: skipTotal - SKIP_CHIPS_SHOWN })}
        </span>
      ) : null}
    </div>
  ) : null), [status?.skipped, skipTotal, skipTitle, t])

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('全文检索')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={indexStat} role="status" aria-live="off">
          {indexStat}
        </span>
        <button
          className="pane-head-btn"
          disabled={building}
          aria-busy={building || undefined}
          title={t('把还没索引的本地 PDF 补进索引')}
          onClick={() => onBuild(false)}
        >
          {building ? t('索引中 {pct}%', { pct }) : t('建索引')}
        </button>
        {!status && !building ? (
          <button className="pane-head-btn" title={t('再读一次索引状态')} onClick={onRetryStatus}>
            {t('重试读取状态')}
          </button>
        ) : null}
        <button
          className="danger pane-head-btn"
          disabled={building || !status}
          aria-busy={building || undefined}
          title={!status ? t('还没读到索引状态，先点「重试读取状态」') : t('清空并从头重建（已删文献留下的空洞只有重建能回收）')}
          onClick={() => onBuild(true)}
        >
          {t('重建')}
        </button>
        <button
          className="danger pane-head-btn"
          disabled={building || !status}
          aria-busy={building || undefined}
          title={!status ? t('还没读到索引状态，先点「重试读取状态」') : t('删除索引')}
          onClick={() => onClear()}
        >
          {t('清空')}
        </button>
        <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={onClose}>
          {t('返回列表')}
        </button>
      </div>

      {failureText ? (
        // The same retry line the references panel uses. It sits above the
        // list rather than replacing it, so any hits still on screen stay
        // readable while the reader decides whether to ask again.
        <div className="refs-error" role="alert" title={failureDetailText || undefined}>
          <span>{failureText}</span>
          <span className="grow" />
          <CopyValueButton
            value={failureDetailText || failureText}
            failure="复制失败"
            label="复制这条提示"
            onErr={onErr}
          />
          <button className="primary pane-head-btn" onClick={onRetry}>
            {t('重试')}
          </button>
        </div>
      ) : null}

      {building && (
        <>
          {/* One stable sentence for assistive technology. The visible bar
              changes on every progress push and holds a focusable 停止
              button, so making the whole row polite announced 停止 and the
              counted line dozens of times during one build. */}
          <span className="sr-only" role="status" aria-live="polite">
            {t('正在建立全文索引…')}
          </span>
            <div className="batch-bar" aria-live="off">
              <span>
                {t('正在读取 PDF 正文 {done} / {total}（{pct}%）', {
                  done: status?.done ?? 0,
                  total: status?.total ?? 0,
                  pct
                })}
              </span>
              {/* which file is the only honest answer to "is it stuck?": a bar
                  that has not moved for a minute looks exactly like a hang */}
              <span className="ft-current" title={status?.current}>
                {status?.current || ''}
              </span>
              {/* The References bar already answers "how far along" with a
                  native determinate control. The polite region here is one
                  stable sentence on purpose, so this is the way a screen
                  reader gets the numbers without replaying the whole row. */}
              <progress
                className="refs-progress"
                value={bar.value}
                max={bar.max}
                aria-label={t('建索引进度')}
              />
              <span className="grow" />
              <button
                className="danger pane-head-btn"
                disabled={stopping}
                aria-busy={stopping || undefined}
                title={t('停下。已经读进去的会留着，下次接着读')}
                onClick={onCancel}
              >
                {t(stopping ? '正在停止…' : '停止')}
              </button>
            </div>
        </>
      )}

      {/*
        Three different reasons a search over the text can come up empty, and
        they are not interchangeable: there may be nothing to read yet, the
        reading may not have been done, or it may have been done for only
        some of the library — which is the one that looks like "the search
        cannot find it" rather than "it was never indexed".
      */}
      {/*
        A run that finished having read nothing used to land on "还没有索引",
        the same words as a library that has never been indexed.  Those are
        not the same thing at all: one is a reader who has been told to wait
        six more minutes for a build they already did, and the other is a
        reader who has been told nothing about why every paper failed.  When
        the run is over and there is nothing to show, the reasons are the
        answer, however unflattering they are.
      */}
      {!building && status && !status.total ? (
        <div className="empty" role="status">
          <p>{t('没有可索引的 PDF。')}</p>
          <p className="sub">
            {t('库里还没有带本地 PDF 的文献。设好 PDF 目录、把文件同步或下载下来之后，正文才有东西可读。')}
          </p>
          {/* Every other terminal state here has a way out. This one used to
              tell the reader to set up a PDF directory and then leave the
              only press in the pane four screens away in a scrolling sheet. */}
          <button className="ft-empty-action" onClick={onOpenSettings}>
            {t('打开设置')}
          </button>
        </div>
      ) : !building && status?.reader ? (
        <div className="empty" role="status">
          {/* A reader that will not start is one fact about the install, not
              five thousand facts about five thousand PDFs.  Every document
              fails the same way, so the visible line says that in the
              interface language; the verbatim English exception belongs in a
              tooltip for whoever reports the broken install. The button is
              the one press that clears the reader flag and asks again: the
              head's 重建 would also delete a perfectly good index. */}
          <p>{t('读不出正文，不是这些 PDF 的问题。')}</p>
          <p className="sub" title={readerLine.detail ?? undefined}>{t(readerLine.key)}</p>
          <p className="sub">
            {t('通常是安装缺少读取 PDF 正文所需的组件，这种情况下每一篇都会以同一句话失败，跟文件本身无关。重装或升级到修复后的版本即可。')}
          </p>
          <button className="ft-empty-action" onClick={() => onBuild(false)}>
            {t('重试建索引')}
          </button>
        </div>
      ) : !building && status && !status.indexed && status.done > 0 && status.skipped.length ? (
        <div className="empty">
          <p>{t('读完了，但一篇正文都没读出来。')}</p>
          <p className="sub">
            {t('下面是最前面几篇失败的原因。如果条条都是「文件不在原处」，是 PDF 目录变了、或者文件被挪走了——去设置里重新指一次目录再同步；如果条条都是「PDF 打不开」或「读超时」，多半是安装本身的问题，重跑一遍通常没用。扫描件没有文本层是正常的，不是故障。')}
          </p>
          {skipNote}
          <button className="ft-empty-action" onClick={() => onBuild(true)}>
            {t('重建索引')}
          </button>
        </div>
      ) : !status && !building ? (
        // A status that never arrived is not an empty index. Claiming "还没
        // 有索引。" here used to send the reader to rebuild (or clear) an
        // index that was fine, on the strength of one slow IPC answer.
        <div className="empty">
          <p>{t('还没读到索引状态。')}</p>
          <p className="sub">
            {t('这不影响已经建好的索引，点一下重新读状态就行；如果一直读不到，可以重试一次或稍后再来。')}
          </p>
          <button className="ft-empty-action" onClick={onRetryStatus}>
            {t('重试读取状态')}
          </button>
        </div>
      ) : !status?.indexed && !building ? (
        <div className="empty">
          {/* Two different things leave an index that cannot be read, and only
              one of them is something the reader did.  Both used to come out
              as "this update changed how the index is stored", which is a
              lie in the one case they could have undone and a puzzle in the
              one they could not: told an update ate their build, a reader
              goes looking for a version to roll back instead of a number to
              put back. */}
          <p>{t(status?.legacy ? '索引要重建一次。' : '还没有索引。')}</p>
          <p className="sub">
            {indexReason}{' '}{budgetReason}
          </p>
          {status?.total ? (
            <button className="ft-empty-action" onClick={() => onBuild(false)}>
              {t('建索引（{n} 篇）', { n: status.total })}
            </button>
          ) : null}
        </div>
      ) : !building && status?.skipped.length ? (
        skipNote
      ) : status && status.indexed < status.total && !building ? (
        <div className="setup-hint" role="status">
          <span>
            {t('还有 {n} 篇没有索引，它们不在这次的搜索范围内——找不到的词可能就在其中。', {
              n: status.total - status.indexed
            })}
          </span>
          <button onClick={() => onBuild(false)}>{t('继续索引')}</button>
        </div>
      ) : null}

      {status?.indexed ? (
        <div className="ft-list">
          {!query.trim() ? (
            <div className="empty">
              {t('输入要找的词')}
              {/* The word belongs to the toolbar box, not to this pane. The
                  other terminal states here all end in a press. */}
              <button className="ft-empty-action" onClick={onFocusSearch}>
                {t('聚焦搜索框')}
              </button>
            </div>
          ) : searching ? (
            // The query is the live value of the toolbar search box, so this
            // status would re-announce the whole sentence on every key. The
            // text and its i18n key stay for readers who navigate to it.
            <div className="empty" role="status" aria-live="off">{t('正在查找「{query}」…', { query })}</div>
          ) : !groups.length && failureText ? (
            // A broken lookup must not be explained as a limited index: the
            // advice to rebuild would destroy a perfectly good one. This
            // replaces a list that was there a moment ago, so announce it.
            <div className="empty" role="alert">
              <p>{t('这次正文检索没能完成。')}</p>
              <p className="sub">{t('文献和索引都没有改动，点「重试」再查一次即可。')}</p>
              <button className="ft-empty-action" onClick={onRetry}>{t('重试')}</button>
            </div>
          ) : !groups.length ? (
            /* An empty answer over an index is not an empty answer over the
               library, and the reader has no way to tell the two apart
               unless the difference is stated: read as "this is not in my
               library" it sends them off to import a paper they already
               have. So it names how far the index read, says what that does
               not prove, and offers the one press that widens it -- or, when
               every page was read, the one that rebuilds it. */
            <div className="empty" role="status">
              <p>{t('正文里没找到「{query}」。', { query })}</p>
              <p className="sub">
                {everyPage ? (
                  <>
                    {t('索引读的是每篇的全部页，所以「这里没找到」不是因为只读了开头。它仍然')}
                    <strong>{t('不等于')}</strong>
                    {t('「库里没有」：没有文本层的扫描件读不出正文，还没建进索引的文献也不在搜索范围内。')}
                  </>
                ) : (
                  <>
                    {t('只索引了每篇的{budget}——也就是标题、摘要和引言开头。所以「这里没找到」', {
                      budget: budgetWords(status.pages, t)
                    })}
                    <strong>{t('不等于')}</strong>
                    {t('「这篇里没有」：正文后面的部分还没读过。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」，改完重建一次（共 {total} 篇，需要几分钟）。', {
                      total: status.total
                    })}
                  </>
                )}
              </p>
              <button className="ft-empty-action" onClick={everyPage ? () => onBuild(true) : onOpenSettings}>
                {t(everyPage ? '重建索引' : '打开设置')}
              </button>
            </div>
          ) : (
            <>
              {groups.slice(0, limit).map(({ id, hs: list, d, near }) => (
                <FullTextRow
                  key={id}
                  id={id}
                  list={list}
                  d={d}
                  near={near}
                  query={query}
                  labels={labels}
                  openIds={openIds}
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
      ) : null}
    </div>
  )
})
