import { useState } from 'react'
import type { Doc } from '../../shared/types'
import { entryToBody, isDuplicate, type Entry } from '../lib/import'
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
 */
export default function ImportView({ entries, docs, onClose, onImported }: Props) {
  const t = useI18n()
  const [busy, setBusy] = useState(false)
  /** Counts, not a finished sentence: the banner is re-rendered in whatever
   *  language the reader has chosen by the time they see it. */
  const [done, setDone] = useState<{ n: number; failed: number } | null>(null)
  const [skip] = useState<number[]>(() =>
    entries.map((e, i) => (isDuplicate(e, docs) ? i : -1)).filter((i) => i >= 0)
  )
  const [picked, setPicked] = useState<number[]>(() =>
    entries.map((_, i) => i).filter((i) => !skip.includes(i))
  )

  const toggle = (i: number) =>
    setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]))

  const run = async () => {
    setBusy(true)
    const created: Doc[] = []
    let failed = 0
    for (const i of picked) {
      try {
        created.push(await window.api.createDoc(entryToBody(entries[i])))
      } catch {
        failed++
      }
    }
    setBusy(false)
    setDone({ n: created.length, failed })
    onImported(created)
  }

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('导入')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复', {
          total: entries.length, picked: picked.length, skipped: skip.length
        })}>
          {t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复', {
            total: entries.length, picked: picked.length, skipped: skip.length
          })}
        </span>
        <button
          className="primary pane-head-btn"
          disabled={busy || !picked.length}
          onClick={run}
        >
          {busy ? t('导入中…') : t('导入选中项')}
        </button>
        <button className="pane-head-btn" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
      {done && (
        <div className="pdf-msg">
          {done.failed
            ? t('已导入 {n} 条，失败 {m} 条', { n: done.n, m: done.failed })
            : t('已导入 {n} 条', { n: done.n })}
        </div>
      )}
      <div className="folders">
        {entries.map((e, i) => (
          <div
            key={i}
            className="trash-row"
            style={skip.includes(i) ? { opacity: 0.45 } : undefined}
            title={e.title}
          >
            <input
              type="checkbox"
              checked={picked.includes(i)}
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
            {skip.includes(i) && <span className="badge">{t('重复')}</span>}
          </div>
        ))}
        {!entries.length && <div className="empty">{t('没有解析出条目')}</div>}
      </div>
    </div>
  )
}
