import { useMemo, useState } from 'react'
import type { Doc } from '../../shared/types'
import { entryToBody, isDuplicate, type Entry } from '../lib/import'
import { IMPORT_LANES } from '../lib/budgets'
import { parallelInOrder } from '../lib/parallelInOrder'
import { firstPage, nextPage, pagingKey, remainingCount, shownLimit } from '../lib/resultPaging'
import { useI18n } from '../lib/i18nContext'

interface Props {
  entries: Entry[]
  docs: Doc[]
  onClose: () => void
  onImported: (docs: Doc[]) => void
}

/**
 * Import preview.  Nothing is sent until the user confirms, and what is shown
 * is what will be created, including the entries that are skipped as already
 * present, because silently importing a duplicate is worse than showing it.
 *
 * A BibTeX file can hold thousands of entries. Three things used to make that
 * unusable: every row asked `skip.includes(i)` and `picked.includes(i)` over
 * growing arrays, all rows were drawn in one commit, and the confirmed import
 * awaited one `createDoc` round trip per entry. Membership is indexed once,
 * the drawn list is a window like the other long panes, and creation runs on
 * a small bounded pool that keeps the result in the order it was asked for.
 */
export default function ImportView({ entries, docs, onClose, onImported }: Props) {
  const t = useI18n()
  const [busy, setBusy] = useState(false)
  /** An import of thousands of entries takes a while. A counter that moves
   *  is the difference between "working" and "frozen". */
  const [progress, setProgress] = useState(0)
  /** Counts, not a finished sentence: the banner is re-rendered in whatever
   *  language the reader has chosen by the time they see it. */
  const [done, setDone] = useState<{ n: number; failed: number } | null>(null)
  const [skip] = useState<Set<number>>(() =>
    new Set(entries.map((e, i) => (isDuplicate(e, docs) ? i : -1)).filter((i) => i >= 0))
  )
  const [picked, setPicked] = useState<number[]>(() =>
    entries.map((_, i) => i).filter((i) => !skip.has(i))
  )
  const pickedSet = useMemo(() => new Set(picked), [picked])

  const key = pagingKey(entries.length)
  const [page, setPage] = useState(() => firstPage(key))
  const limit = shownLimit(page, key, entries.length)
  const more = nextPage(page, key, entries.length)

  const toggle = (i: number) =>
    setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]))

  const run = async () => {
    setBusy(true)
    setProgress(0)
    // One state update per screenful, not one per document: a re-render of
    // the preview for every IPC round trip is another way to stall a batch.
    const every = Math.max(1, Math.floor(picked.length / 20))
    const answers = await parallelInOrder(picked, IMPORT_LANES, async (i, index) => {
      try {
        return await window.api.createDoc(entryToBody(entries[i]!))
      } catch {
        return null
      } finally {
        if (index % every === 0 || index === picked.length - 1) {
          setProgress(index + 1)
        }
      }
    })
    const created = answers.filter((d): d is Doc => d !== null)
    setBusy(false)
    setDone({ n: created.length, failed: answers.length - created.length })
    onImported(created)
  }

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('导入')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复', {
          total: entries.length, picked: picked.length, skipped: skip.size
        })}>
          {t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复', {
            total: entries.length, picked: picked.length, skipped: skip.size
          })}
        </span>
        <button
          className="primary pane-head-btn"
          disabled={busy || !picked.length}
          onClick={run}
        >
          {busy ? t('导入中 {done}/{total}…', { done: progress, total: picked.length }) : t('导入选中项')}
        </button>
        <button className="pane-head-btn" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
      {done && (
        <div className="pdf-msg" role="status">
          {done.failed
            ? t('已导入 {n} 条，失败 {m} 条', { n: done.n, m: done.failed })
            : t('已导入 {n} 条', { n: done.n })}
        </div>
      )}
      <div className="folders">
        {entries.slice(0, limit).map((e, i) => (
          <div
            key={i}
            className="trash-row"
            style={skip.has(i) ? { opacity: 0.45 } : undefined}
            title={e.title}
          >
            <input
              type="checkbox"
              checked={pickedSet.has(i)}
              disabled={busy}
              onChange={() => toggle(i)}
            />
            <span className="t">{e.title || t('(无标题)')}</span>
            <span className="n">
              {e.authors[0]?.last_name ?? ''}
              {e.year ? ` ${e.year}` : ''}
              {e.source ? ` · ${e.source}` : ''}
            </span>
            <span className="badge">{e.type}</span>
            {skip.has(i) && <span className="badge">{t('重复')}</span>}
          </div>
        ))}
        {!entries.length && <div className="empty">{t('没有解析出条目')}</div>}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 条…', { n: remainingCount(page, key, entries.length) })}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
