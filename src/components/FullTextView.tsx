import { memo, useMemo, useState } from 'react'
import { FULL_TEXT_ALL_PAGES, type Doc, type FtHit, type FtStatus } from '../../shared/types'
import { isFullTextAllPages } from '../../shared/fullTextPages'
import { shownSkipCount } from '../../shared/skipSample'
import { compareDocs, type SortKey } from '../lib/columns'
import HitSnippet from './HitSnippet'
import { describeLookupFailure } from '../lib/localLookupTimeout'
import { paperTitleLine } from '../lib/paperTitleLine'
import { NO_IDS } from '../lib/emptyIds'
import { groupHitsByDocId } from '../lib/hitGroups'
import { skipNamesTitle } from '../lib/skipNames'
import { useI18n } from '../lib/i18nContext'
import {
  firstPage,
  nextPage,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'

/** How far the index read, as a phrase that follows 每篇: the all-pages
 *  default has to read as an answer, not as a zero. Translated like any other
 *  label, so the head and the prose agree in either language. */
function budgetWords(budget: number, t: ReturnType<typeof useI18n>): string {
  return isFullTextAllPages(budget) ? t('全文') : t('前 {budget} 页', { budget })
}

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
  onCancel: () => void
  onClear: () => void
  /** Open the settings sheet on the section that holds the page budget.
   *  Saying "去设置里改" is half an answer when the number is four screens
   *  down a scrolling box: the reader has been told which knob and still has
   *  to find it, which is the part they were already failing at. */
  onOpenSettings: () => void
}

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
  onCancel,
  onClear,
  onOpenSettings
}: Props) {
  const t = useI18n()
  const failureText = error === null
    ? null
    : describeLookupFailure(error, t('正文检索失败'), t)
  // A status that has not arrived yet is not a limited index: until it does,
  // the panel must not claim a three-page budget it has no evidence for.
  const everyPage = isFullTextAllPages(status?.pages ?? FULL_TEXT_ALL_PAGES)
  // One row per document, with every page it matched on, in the order the
  // reader asked for.  Without this a hit comes out in the order it happens
  // to sit in the index file, which is the order the papers were read in and
  // means nothing to anybody looking at the list.
  const groups = useMemo(() => {
    const withDoc = groupHitsByDocId(hits, docById)
    withDoc.sort((a, b) => {
      if (!a.d || !b.d) return a.d ? -1 : b.d ? 1 : 0
      return compareDocs(a.d, b.d, sort.key, sort.dir)
    })
    return withDoc
  }, [hits, docById, sort])

  // A broad word can match thousands of papers, each with four snippet rows.
  // Drawing all of them in one commit stalled the main thread; the catalogue
  // is virtualised for exactly this reason. The window resets as soon as the
  // query changes, during render, so no stale full-size list is ever painted.
  const [page, setPage] = useState<ResultPage>(() => firstPage(query))
  const limit = shownLimit(page, query, groups.length)
  const more = nextPage(page, query, groups.length)

  // Four hits per paper keep the first paint cheap, but the rest used to be
  // announced as a dead-end line of text. The ids are tied to the query in
  // the same render-phase way as the page, so a new word starts folded.
  const [expanded, setExpanded] = useState<{ key: string; ids: Set<string> }>(() => ({
    key: query, ids: new Set()
  }))
  const openIds = expanded.key === query ? expanded.ids : NO_IDS

  const building = status?.building
  const pct =
    status && status.total
      ? Math.round((status.done / status.total) * 100)
      : 0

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
  const skipNote = status?.skipped.length ? (
    <div className="ft-skipped">
      <span>
        {t('{n} 篇没能进索引，搜不到的词可能就在其中：', { n: skipTotal })}
      </span>
      {status.skipped.slice(0, 6).map((s) => (
        // The reason is a fixed phrase written by the indexer, not reader
        // data: interface words belong in the dictionary, the file name does
        // not. Without this the one row that explains why a paper is missing
        // stayed Chinese in an English interface.
        <span key={s.name} className="ft-skip" title={`${s.name} · ${t(s.why)}`}>
          {s.name} · {t(s.why)}
        </span>
      ))}
      {skipTotal > 6 ? (
        <span
          className="ft-skip"
          title={skipTitle}
        >
          {t('等 {n} 篇', { n: skipTotal - 6 })}
        </span>
      ) : null}
    </div>
  ) : null

  /** The explanation for an index that is missing or cannot be read. One
   *  answer per cause, in the interface language. */
  const indexReason = status?.voided === 'budget'
    ? t('「每篇索引页数」从「{from}」改成了「{to}」：按旧范围读出来的索引对不上新的范围，所以作废了。不是更新弄丢的，是你刚改的——把设置改回去，或者重建一遍。', {
      from: budgetWords(status.voidedPages ?? FULL_TEXT_ALL_PAGES, t),
      to: budgetWords(status.pages, t)
    })
    : status?.legacy
      ? t('这次更新改进了索引的存放方式，中途停下半次还能接着建，不用从头再来。旧索引读不了，重建一遍就好。')
      : t('建索引会读一遍本地 PDF 的正文，几千篇要几分钟——中途可以停，下次会接着读。')

  // The head is the one line that can be clipped on a narrow pane. Its
  // tooltip is the whole string, not a shorter paraphrase.
  const indexStat = status
    ? t('已索引 {indexed} / {total} 篇 · 每篇{budget}', {
      indexed: status.indexed,
      total: status.total,
      budget: budgetWords(status.pages, t)
    })
    : t('索引状态还没读到')

  const budgetReason = everyPage
    ? t('默认读完整篇 PDF，正文、参考文献和附录都在搜索范围内。')
    : t('当前只取每篇的{budget}：标题、作者、摘要和引言开头，正文后面的部分还读不到。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」。', {
      budget: budgetWords(status?.pages ?? 3, t)
    })

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('全文检索')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={indexStat}>
          {indexStat}
        </span>
        <button
          className="pane-head-btn"
          disabled={building}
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
          className="pane-head-btn"
          disabled={building || !status}
          title={!status ? t('还没读到索引状态，先点「重试读取状态」') : t('清空并从头重建（已删文献留下的空洞只有重建能回收）')}
          onClick={() => onBuild(true)}
        >
          {t('重建')}
        </button>
        <button
          className="pane-head-btn"
          disabled={building || !status}
          title={!status ? t('还没读到索引状态，先点「重试读取状态」') : t('删除索引')}
          onClick={() => onClear()}
        >
          {t('清空')}
        </button>
        <button className="pane-head-btn" onClick={onClose}>
          {t('返回列表')}
        </button>
      </div>

      {failureText ? (
        // The same retry line the references panel uses. It sits above the
        // list rather than replacing it, so any hits still on screen stay
        // readable while the reader decides whether to ask again.
        <div className="refs-error" role="alert">
          <span>{failureText}</span>
          <span className="grow" />
          <button className="primary pane-head-btn" onClick={onRetry}>
            {t('重试')}
          </button>
        </div>
      ) : null}

      {building && (
        <div className="batch-bar" role="status" aria-live="polite">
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
          <span className="grow" />
          <button
            className="danger pane-head-btn"
            title={t('停下。已经读进去的会留着，下次接着读')}
            onClick={onCancel}
          >
            {t('停止')}
          </button>
        </div>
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
        <div className="empty">
          <p>{t('没有可索引的 PDF。')}</p>
          <p className="sub">
            {t('库里还没有带本地 PDF 的文献。设好 PDF 目录、把文件同步或下载下来之后，正文才有东西可读。')}
          </p>
        </div>
      ) : !building && status?.reader ? (
        <div className="empty">
          {/* A reader that will not start is one fact about the install, not
              five thousand facts about five thousand PDFs.  Every document
              fails the same way, so the only honest thing to show is what the
              reader said and that it is not the papers' fault — anything else
              sends somebody off to "fix" files that were never broken. */}
          <p>{t('读不出正文，不是这些 PDF 的问题。')}</p>
          <p className="sub">
            {t('阅读器报的是：')}<code className="ft-err" title={status.reader}>{status.reader}</code>
          </p>
          <p className="sub">
            {t('通常是安装缺少读取 PDF 正文所需的组件，这种情况下每一篇都会以同一句话失败，跟文件本身无关。重装或升级到修复后的版本即可。')}
          </p>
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
        <div className="setup-hint">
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
            <div className="empty">{t('输入要找的词')}</div>
          ) : searching ? (
            <div className="empty">{t('正在查找「{query}」…', { query })}</div>
          ) : !groups.length && failureText ? (
            // A broken lookup must not be explained as a limited index: the
            // advice to rebuild would destroy a perfectly good one.
            <div className="empty">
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
            <div className="empty">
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
              {groups.slice(0, limit).map(({ id, hs: list, d }) => {
                const shownHits = openIds.has(id) ? list.length : Math.min(4, list.length)
                return (
                  <div key={id} data-id={id} className="ft-row">
                    <div
                      className={'ft-title' + (d ? '' : ' is-gone')}
                      role={d ? 'button' : undefined}
                      tabIndex={d ? 0 : undefined}
                      onClick={d ? () => onOpen(d, list[0].page) : undefined}
                      onKeyDown={d ? (e) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onOpen(d, list[0].page)
                        }
                      } : undefined}
                      title={paperTitleLine(d)}
                      aria-disabled={d ? undefined : true}
                    >
                      <span className="ft-name">{d?.title || t('(无标题)')}</span>
                      <span className="ft-meta">
                        {d?.year ? ` ${d.year}` : ''}
                        {d?.source ? ` · ${d.source}` : ''}
                      </span>
                      {list.some((h) => h.near) ? (
                        <span className="ft-near" title={t('没有完全匹配的结果，这是按词形相近找到的')}>
                          {t('相近')}
                        </span>
                      ) : null}
                      {!d ? (
                        <>
                          <span className="ft-gone" title={t('索引里还有这篇，库里已经没有；重建索引能清掉这些旧结果')}>
                            {t('这篇已不在库中')}
                          </span>
                          <button className="mini-btn" onClick={() => onBuild(true)}>
                            {t('重建索引')}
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
                        onClick={d ? () => onOpen(d, h.page) : undefined}
                        onKeyDown={d ? (e) => {
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onOpen(d, h.page)
                          }
                        } : undefined}
                        title={d ? t('打开这一页') : t('这篇已不在库中')}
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
                    {list.length > shownHits && (
                      <button
                        className="ft-more"
                        aria-expanded={openIds.has(id)}
                        onClick={() =>
                          setExpanded((prev) => {
                            const ids = new Set(prev.key === query ? prev.ids : [])
                            ids.add(id)
                            return { key: query, ids }
                          })
                        }
                      >
                        {t('还有 {n} 处…', { n: list.length - shownHits })}
                      </button>
                    )}
                  </div>
                )
              })}
              {more && (
                <div className="ft-more-pager">
                  <button className="ft-empty-action" onClick={() => setPage(more)}>
                    {t('再显示 {n} 篇…', { n: remainingCount(page, query, groups.length) })}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
})
