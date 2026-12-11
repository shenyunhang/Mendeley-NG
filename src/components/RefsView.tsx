import { useMemo, useState } from 'react'
import { READ_ON_DOUBLE_CLICK_PROPS } from '../lib/doubleClickRead'
import {
  firstPage,
  nextPage,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'
import { normaliseQuery } from '../lib/searchScope'
import { markAllTerms } from '../lib/match'
import { paperTitleLine } from '../lib/paperTitleLine'
import { TITLE_ORDER } from '../lib/columns'
import type { Doc, RefHit } from '../../shared/types'
import { useI18n } from '../lib/i18nContext'

interface Props {
  query: string
  hits: RefHit[]
  docs: Doc[]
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
  onCancel: () => void
  onBuild: () => void
  onClose: () => void
  onOpen: (d: Doc, page: number) => void
}

/** A hit reads better with the word that found it marked, and the snippet is
 *  already centred on that word by the index. Lower-casing does not move the
 *  offset on ordinary text, so the cut can be made on the original string. */
function Snippet({ text, query, terms }: { text: string; query: string; terms?: string[] }) {
  // A near hit has no verbatim query inside its snippet, so the index sends
  // the words that really occur and all of them get marked.
  if (terms?.length) {
    return (
      <>
        {markAllTerms(text, terms).map((p, i) =>
          p.hit ? <mark key={i}>{p.t}</mark> : <span key={i}>{p.t}</span>
        )}
      </>
    )
  }
  // The IPC and the index use the same normalisation; the snippet itself is
  // already normalised. Using the raw query here would silently lose the mark
  // on a term typed with two spaces.
  const q = normaliseQuery(query)
  const i = q.length ? text.toLowerCase().indexOf(q) : -1
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  )
}

/**
 * References results. Like the full-text panel this replaces the document
 * list, because a hit is a place at the end of a PDF, not a row in the
 * catalogue. The two panels deliberately share their CSS so the reader does
 * not have to learn a second list.
 */
export default function RefsView({
  query,
  hits,
  docs,
  building,
  stopped,
  stopping,
  searching,
  progress,
  status,
  error,
  errorDetail,
  onRetry,
  onCancel,
  onBuild,
  onClose,
  onOpen
}: Props) {
  const t = useI18n()
  const byId = useMemo(() => {
    const m = new Map<string, Doc>()
    for (const d of docs) m.set(d.id, d)
    return m
  }, [docs])

  const groups = useMemo(() => {
    const m = new Map<string, RefHit[]>()
    for (const h of hits) {
      const list = m.get(h.docId)
      if (list) list.push(h)
      else m.set(h.docId, [h])
    }
    return [...m.entries()]
      .map(([id, hs]) => ({ id, hs, d: byId.get(id) }))
      // The library's one shared collator: `localeCompare` constructs a new
      // Intl.Collator on every comparison, which is the cost already removed
      // from the main table's title column.
      .sort((a, b) => TITLE_ORDER.compare(a.d?.title ?? a.id, b.d?.title ?? b.id))
  }, [hits, byId])

  // A surname shared by hundreds of papers puts hundreds of groups here, each
  // with four snippet rows. Drawing all of them in one commit is the stall the
  // full-text panel already answers with a window; reuse the same rule so the
  // two panels that share their CSS also share their cost. The window resets
  // during render when the query changes, so no stale full-size list is
  // painted once before an effect can clear it.
  const [page, setPage] = useState<ResultPage>(() => firstPage(query))
  const limit = shownLimit(page, query, groups.length)
  const more = nextPage(page, query, groups.length)
  const [expanded, setExpanded] = useState<{ key: string; ids: Set<string> }>(() => ({
    key: query, ids: new Set()
  }))
  const openIds = expanded.key === query ? expanded.ids : new Set<string>()

  const pct =
    progress && progress.total
      ? Math.round((progress.done / progress.total) * 100)
      : 0

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('参考文献')}</span>
        <span className="grow" />
        <span className="pane-head-stat" role="status">
          {status
            ? t('已索引 {indexed} / {total} 篇', {
                indexed: status.indexed,
                total: status.total
              })
            : error
              ? t('参考文献索引状态暂时读不到')
              : t('正在读取索引状态…')}
        </span>
        <button
          className="pane-head-btn"
          disabled={building}
          title={t('读取每篇本地 PDF 末尾的参考文献段；已索引且文件未变的会跳过')}
          onClick={onBuild}
        >
          {building ? t('索引中 {pct}%', { pct }) : t('建索引')}
        </button>
        <button className="pane-head-btn" onClick={onClose}>
          {t('返回列表')}
        </button>
      </div>

      {building && (
        <div className="batch-bar" role="status">
          <span>
            {t('正在读取参考文献 {done} / {total}（{pct}%）', {
              done: progress?.done ?? 0,
              total: progress?.total ?? 0,
              pct
            })}
          </span>
          <span className="ft-current">{t('只读取每篇 PDF 末尾的参考文献段')}</span>
          <span className="grow" />
          <button
            className="danger mini-btn"
            disabled={stopping}
            title={t('停下这次索引，已经读过的会留着')}
            onClick={onCancel}
          >
            {t(stopping ? '正在停止…' : '停止')}
          </button>
        </div>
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
        // button; this line says what did not change.
        <div className="empty">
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
        <div className="empty">
          <p>{t('没有可索引的 PDF。')}</p>
          <p className="sub">
            {t('库里还没有带本地 PDF 的文献。参考文献是从 PDF 末尾现读的，先同步或下载 PDF。')}
          </p>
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
            <div className="empty">{t('输入要找的词')}</div>
          ) : building ? (
            <div className="empty">{t('正在建立索引，稍后就能搜「{query}」…', { query })}</div>
          ) : searching ? (
            <div className="empty" role="status">{t('正在查找…')}</div>
          ) : !groups.length ? (
            <div className="empty">
              <p>{t('参考文献里没找到「{query}」。', { query })}</p>
              <p className="sub">
                {t('只搜每篇 PDF 末尾识别出的参考文献段；找不到该段的文献不在这次范围内。')}
              </p>
            </div>
          ) : (
            <>
              {groups.slice(0, limit).map(({ id, hs, d }) => {
                const shownHits = openIds.has(id) ? hs.length : Math.min(4, hs.length)
                return (
                  // Double clicking a hit reads the paper it belongs to, at the
                  // page the single click already opened.
                  <div key={id} data-id={id} className="ft-row" {...READ_ON_DOUBLE_CLICK_PROPS}>
                    <div
                      className={'ft-title' + (d ? '' : ' is-gone')}
                      role={d ? 'button' : undefined}
                      tabIndex={d ? 0 : undefined}
                      onClick={d ? () => onOpen(d, hs[0]!.page) : undefined}
                      onKeyDown={d ? (e) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onOpen(d, hs[0]!.page)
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
                      {hs.some((h) => h.near) ? (
                        <span className="ft-near" title={t('没有完全匹配的结果，这是按词形相近找到的')}>
                          {t('相近')}
                        </span>
                      ) : null}
                      {!d ? (
                        <>
                          <span className="ft-gone" title={t('索引里还有这篇，库里已经没有；重建索引能清掉这些旧结果')}>
                            {t('这篇已不在库中')}
                          </span>
                          <button className="mini-btn" onClick={onBuild}>
                            {t('重建索引')}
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
                          <Snippet
                            text={h.snippet}
                            query={query}
                            terms={h.near ? h.terms : undefined}
                          />
                        </span>
                      </div>
                    ))}
                    {hs.length > shownHits && (
                      // Hover styling on a plain div promised a press that never
                      // came. This is the same one-press expander as the full-text
                      // panel, so the rest of a paper's hits are reachable here
                      // too.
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
                        {t('还有 {n} 处…', { n: hs.length - shownHits })}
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
      )}
    </div>
  )
}
