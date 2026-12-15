import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Doc, MetaCandidate } from '../../shared/types'
import { alreadyHave, buildCandidateIndex, type CandidateIndex } from '../lib/candidateDuplicates'
import { candidateMetaLine, candidateSourceLabel, candidateTypeLabel } from '../lib/candidateLabels'
import type { Translator } from '../lib/i18n'
import { useI18n } from '../lib/i18nContext'
import { describeActionFailure, failureDetail } from '../lib/actionFailure'
import { firstPage, nextPage, pagingKey, remainingCount, shownLimit } from '../lib/resultPaging'
import { replacePickedForQuery } from '../lib/retryPicks'
import { pasteAtCap, splitQueryBatch } from '../lib/queryBatches'
import { MAX_ID_PASTE_TEXT } from '../../shared/ipcInputCaps'
import { raceWithTimeout } from '../lib/ipcTimeout'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../lib/timing'

interface Props {
  docs: Doc[]
  onClose: () => void
  onAdded: (docs: Doc[]) => void
}

interface Found {
  query: string
  cands: MetaCandidate[]
  error?: string
}

/** The `qi:ci` pickup key names a position in `found`. Module scope so the
 *  group renders and the two loops answer the same question. */
const key = (qi: number, ci: number) => `${qi}:${ci}`

interface CandidateRowProps {
  c: MetaCandidate
  k: string
  picked: boolean
  busy: boolean
  dup: boolean
  onToggle: (k: string) => void
  t: Translator
}

/**
 * One catalogue answer. A lookup of two hundred identifiers can bring back
 * two thousand of these, and the pane reports progress after every single
 * network round trip. In the old inline `map`, each of those two hundred
 * renders re-asked `alreadyHave`, rebuilt the author/year/source line,
 * translated three badges and created five React elements per visible row.
 * The candidate object is stable once a lookup ends, so `memo` over the
 * primitive answers lets every untouched row bail out of a progress tick,
 * a status sentence or a keystroke in the paste box.
 */
const CandidateRow = memo(function CandidateRow({
  c, k, picked, busy, dup, onToggle, t
}: CandidateRowProps) {
  const meta = candidateMetaLine(c)
  return (
    <label className={dup ? 'cand-row cand-dup' : 'cand-row'}>
      <input
        type="checkbox"
        checked={picked}
        disabled={busy}
        onChange={() => onToggle(k)}
      />
      <span className="t" title={c.title}>{c.title}</span>
      <span className="n" title={meta}>{meta}</span>
      <span className="badge" title={c.from}>{candidateSourceLabel(c.from, t)}</span>
      {c.patch.type && <span className="badge">{candidateTypeLabel(c.patch.type, t)}</span>}
      {dup && <span className="badge">{t('已在库中')}</span>}
    </label>
  )
})

interface FoundGroupProps {
  f: Found
  qi: number
  busy: boolean
  retrying: number | null
  index: CandidateIndex
  pickedSet: Set<string>
  onToggle: (k: string) => void
  retryOne: (qi: number) => void
  t: Translator
}

/** One identifier's answer and its candidates. A progress tick leaves every
 *  group alone because the `Found` objects, the index and both delegates keep
 *  their identity. A selection changes `pickedSet`, so the groups recompute
 *  their own small membership answers, but inside them only the one row whose
 *  boolean flipped re-renders. */
const FoundGroup = memo(function FoundGroup({
  f, qi, busy, retrying, index, pickedSet, onToggle, retryOne, t
}: FoundGroupProps) {
  return (
    <div className="dupe-group">
      <div className="dupe-head">
        <span className="t" title={f.query}>{f.query}</span>
        <span className="grow" />
        <span className="badge">{t('{n} 条结果', { n: f.cands.length })}</span>
      </div>
      {f.error && (
        <div className="err">
          <span className="err-text">{f.error}</span>
          <button
            className="mini-btn"
            disabled={busy || retrying !== null}
            title={t('只重新查这一个标识符，其它结果和勾选都会保留')}
            onClick={() => void retryOne(qi)}
          >
            {t(retrying === qi ? '重试中…' : '重试这一条')}
          </button>
        </div>
      )}
      {!f.cands.length && !f.error && (
        <div className="empty" style={{ padding: '0.4rem 0.6rem' }}>
          {t('没查到，试试直接粘贴标题')}
        </div>
      )}
      {f.cands.map((c, ci) => {
        const k = key(qi, ci)
        const dup = alreadyHave(c, index)
        const picked = pickedSet.has(k)
        return (
          <CandidateRow
            key={ci}
            c={c}
            k={k}
            picked={picked}
            busy={busy}
            dup={dup}
            onToggle={onToggle}
            t={t}
          />
        )
      })}
    </div>
  )
})

/** A pasted list of a few hundred DOIs is a normal thing; a pasted whole
 *  file is a mistake that would otherwise turn into minutes of serial
 *  network calls with no way to tell how long is left. */
const MAX_QUERIES = 200

/** Everything the paste box accepts.  A DOI, a doi.org link, an arXiv id, or
 *  a plain title; one per line. */
function splitQueries(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * "Add by identifier": paste a DOI or arXiv id and create the entry without
 * ever touching a PDF.  Mendeley Desktop had this behind the magic wand and it
 * is the fastest way to get a reading list in.
 *
 * Nothing is created until the user confirms, because a DOI resolves to
 * whatever the publisher last pushed and that is occasionally wrong.
 *
 * Both loops are serial on purpose — the catalogues rate-limit bursts — so a
 * long paste needs a progress line and a way out. A failed single item used
 * to show `String(e)` and a failed add cleared the whole selection, which
 * made a weak network unrecoverable without pasting everything again.
 */
export default memo(function AddByIdView({ docs, onClose, onAdded }: Props) {
  const t = useI18n()
  const [text, setText] = useState('')
  const [found, setFound] = useState<Found[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  /** A migration-sized paste is normal. Refusing it with "please paste in
   *  batches" left the reader to split the list by hand and then work out
   *  how to keep the results of each batch. The head instead takes one
   *  bounded batch and puts the rest back in the box. */
  const [remaining, setRemaining] = useState(0)
  const [progress, setProgress] = useState<{
    done: number
    total: number
    phase: 'resolve' | 'add'
  } | null>(null)
  /** One failed identifier is worth retrying on its own. Re-running the whole
   *  paste for a single timeout on a weak network made the failures the most
   *  expensive rows in the list to recover from. */
  const [retrying, setRetrying] = useState<number | null>(null)
  const stopRef = useRef(false)
  /** The empty result pane offers one press back to the box, so the next
   *  identifier can be pasted without hunting for the textarea. */
  const pasteRef = useRef<HTMLTextAreaElement>(null)
  /** A paste that reached the box's ceiling must say so in words. `maxLength`
   *  itself truncates without a word, and a list silently cut in half is the
   *  kind of boundary case that makes a reader think the catalogue lost it. */
  const atCap = pasteAtCap(text, MAX_ID_PASTE_TEXT)
  /** Closing the pane used to leave up to two hundred identifier lookups in
   *  flight: the loops only checked the stop button, and every answer still
   *  called setState on a pane that was no longer on screen. Both the stop
   *  flag and the alive flag are set on unmount, so a close ends the batch at
   *  the next await instead of after the last network round trip. */
  const aliveRef = useRef(true)
  useEffect(() => () => {
    aliveRef.current = false
    stopRef.current = true
  }, [])
  const close = () => {
    stopRef.current = true
    onClose()
  }
  // Two hundred pasted queries can bring back two thousand candidate rows.
  // Drawing all of them on every checkbox press made the result pane the
  // last catalogue-sized list that could freeze on a single selection.
  // The candidates are stable once a lookup ends; a checkbox press, a
  // progress tick or a status line used to re-reduce every one of them just
  // to rebuild the same paging key.
  const windowKey = useMemo(
    () => pagingKey(found.length, found.reduce((n, f) => n + f.cands.length, 0)),
    [found]
  )
  const [page, setPage] = useState(() => firstPage(windowKey))
  const limit = shownLimit(page, windowKey, found.length)
  const more = nextPage(page, windowKey, found.length)
  // One normalised lookup for the whole library. Both the resolve loop and
  // the result rows ask the same question, and neither should walk every
  // paper for every candidate.
  const index = useMemo(() => buildCandidateIndex(docs), [docs])

  // Two thousand candidate rows asking `picked.includes(k)` on every render
  // is a linear scan inside a loop: one checkbox press redraws the whole
  // window with a few hundred thousand string comparisons. The membership
  // set is built once per selection change instead.
  const pickedSet = useMemo(() => new Set(picked), [picked])
  // Both delegates are created once. `toggle` only needs the state updater,
  // and `retryOne` reads the current answer, busy flag and language from a
  // live object instead of being rebuilt on every progress tick. Without
  // that, a new function identity would bust every memoised row.
  const toggle = useCallback(
    (k: string) =>
      setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k])),
    []
  )

  const resolve = async () => {
    const all = splitQueries(text)
    if (!all.length) return
    // A whole reference file belongs in the box, not in one unbounded run.
    // Take the first batch and leave the rest where the reader can see it.
    const { batch: qs, rest } = splitQueryBatch(all, MAX_QUERIES)
    setRemaining(rest.length)
    if (rest.length) setText(rest.join('\n'))
    stopRef.current = false
    setBusy(true)
    setMsg(null)
    setProgress({ done: 0, total: qs.length, phase: 'resolve' })
    const out: Found[] = []
    const picks: string[] = []
    try {
      for (let i = 0; i < qs.length; i++) {
        if (stopRef.current || !aliveRef.current) break
        try {
          // One lost channel used to freeze the whole batch: the loop checks
          // `stopRef` only at the top, so 停止 could not interrupt an await
          // that never settled and the progress bar sat at i / total for good.
          // A ceiling makes it one failed row, which the per-item catch
          // already knows how to show and keep going from.
          const cands = await raceWithTimeout(
            window.api.resolveIdentifier(qs[i]), IPC_CLOUD_ACTION_TIMEOUT_MS
          )
          out.push({ query: qs[i], cands })
          // preselect the best non-duplicate candidate, so a single paste
          // followed by "add" does the obvious thing
          const first = cands.findIndex((c) => !alreadyHave(c, index))
          if (first >= 0) picks.push(key(i, first))
        } catch (e) {
          console.warn('[mendeley-ng] resolve identifier:', qs[i], failureDetail(e))
          out.push({ query: qs[i], cands: [], error: describeActionFailure(e, t) })
        }
        if (aliveRef.current) setProgress({ done: i + 1, total: qs.length, phase: 'resolve' })
      }
      if (!aliveRef.current) return
      setFound(out.slice())
      setPicked(picks)
      if (stopRef.current) setMsg(t('已停止，查到的结果都留着'))
      else if (rest.length) {
        setMsg(t('这批查完了，还剩 {n} 条留在输入框里。先添加选中项，再点「查询」继续。', {
          n: rest.length
        }))
      }
    } finally {
      // An exception outside the per-item catch used to leave the button at
      // 查询中… forever. The dialog is usable again whatever happened.
      if (aliveRef.current) {
        setBusy(false)
        setProgress(null)
      }
    }
  }

  /** Replace one row in place. The `qi:ci` pickup keys name a position in
   *  `found`, so a retry must keep that position and only clear the picks
   *  belonging to it; otherwise the selection silently moves to another DOI. */
  const retryOne = async (qi: number) => {
    const q = found[qi]?.query
    if (!q || busy || retrying !== null) return
    setRetrying(qi)
    try {
      const cands = await raceWithTimeout(
        window.api.resolveIdentifier(q), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!aliveRef.current) return
      const first = cands.findIndex((c) => !alreadyHave(c, index))
      setFound((prev) => prev.map((f, i) => (i === qi ? { query: q, cands } : f)))
      setPicked((prev) => replacePickedForQuery(prev, qi, first))
    } catch (e) {
      console.warn('[mendeley-ng] retry identifier:', q, failureDetail(e))
      if (!aliveRef.current) return
      const text = describeActionFailure(e, t)
      setFound((prev) => prev.map((f, i) => (i === qi ? { query: q, cands: [], error: text } : f)))
    } finally {
      if (aliveRef.current) setRetrying(null)
    }
  }
  /** The row-facing delegate never changes identity; the async body above
   *  still reads the freshest answers through this one live object. */
  const retryLive = useRef<(qi: number) => void>(() => {})
  retryLive.current = (qi) => { void retryOne(qi) }
  const onRetry = useCallback((qi: number) => retryLive.current(qi), [])

  const add = async () => {
    stopRef.current = false
    setBusy(true)
    setMsg(null)
    setProgress({ done: 0, total: picked.length, phase: 'add' })
    const created: Doc[] = []
    const failedKeys: string[] = []
    try {
      for (let i = 0; i < picked.length; i++) {
        if (stopRef.current || !aliveRef.current) {
          failedKeys.push(...picked.slice(i))
          break
        }
        const k = picked[i]
        const [qi, ci] = k.split(':').map(Number)
        const c = found[qi]?.cands[ci]
        if (!c) continue
        try {
          // POST /documents rejects a body without `type`, and neither Crossref
          // nor arXiv always maps to one, so fall back to journal here rather
          // than letting the whole paste fail
          const body = { type: 'journal', ...c.patch }
          created.push(await raceWithTimeout(
            window.api.createDoc(body), IPC_CLOUD_ACTION_TIMEOUT_MS
          ))
        } catch (e) {
          console.warn('[mendeley-ng] create document:', k, failureDetail(e))
          failedKeys.push(k)
        }
        if (aliveRef.current) setProgress({ done: i + 1, total: picked.length, phase: 'add' })
      }
      // The pane may be gone, but the entries that reached the cloud are not:
      // hand them to the library even after a close.
      onAdded(created)
      if (!aliveRef.current) return
      setMsg(
        failedKeys.length
          ? t('已添加 {n} 条，失败 {m} 条', { n: created.length, m: failedKeys.length })
          : t('已添加 {n} 条', { n: created.length })
      )
      // Only the successful ones leave the list; the failed ones stay
      // selected so 添加选中项 is a retry of exactly what did not land.
      setPicked(failedKeys)
    } finally {
      if (aliveRef.current) {
        setBusy(false)
        setProgress(null)
      }
    }
  }

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('按标识符添加')}</span>
        <span className="grow" />
        {progress && (
          <span className="pane-head-stat" role="status">
            {t('{done} / {total}', { done: progress.done, total: progress.total })}
          </span>
        )}
        {progress && (
          <button
            className="mini-btn"
            title={t('停下，已经查到的结果会留着')}
            onClick={() => { stopRef.current = true }}
          >
            {t('停止')}
          </button>
        )}
        {found.length > 0 && (
          <span className="pane-head-stat">
            {t('已选 {n} 条', { n: picked.length })}
          </span>
        )}
        <button
          className="primary mini-btn"
          disabled={busy || !picked.length}
          onClick={add}
          aria-busy={progress?.phase === 'add' || undefined}
        >
          {progress?.phase === 'add' ? t('添加中…') : t('添加选中项')}
        </button>
        <button
          className="mini-btn"
          onClick={close}
        >
          {t('关闭')}
        </button>
      </div>

      <div className="cand-box">
        <textarea
          ref={pasteRef}
          value={text}
          onChange={(e) => { setText(e.target.value); setRemaining(0) }}
          // The box is the whole path here: paste, then one press. Ctrl/⌘+Enter
          // runs the same lookup as the button without walking to the toolbar,
          // and a held key cannot open a second run of the same batch.
          onKeyDown={(e) => {
            if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter' || e.repeat) return
            if (busy || !text.trim()) return
            e.preventDefault()
            void resolve()
          }}
          maxLength={MAX_ID_PASTE_TEXT}
          rows={3}
          // The instruction and two examples live in the placeholder, which
          // disappears on the first keystroke. A real accessible name keeps
          // the input labelled for a screen reader the whole way through.
          aria-label={t('每行一个：DOI、doi.org 链接、arXiv id 或标题')}
          placeholder={
            t('每行一个：DOI、doi.org 链接、arXiv id 或标题') +
            '\n10.1109/CVPR.2016.90\n1602.04938'
          }
        />
        <div className="cand-actions">
          <button
            className="primary"
            disabled={busy || !text.trim()}
            onClick={resolve}
            title={t('也可以按 Ctrl/⌘+Enter 查询')}
            aria-busy={progress?.phase === 'resolve' || undefined}
          >
            {progress?.phase === 'resolve' ? t('查询中…') : t('查询')}
          </button>
          {atCap ? (
            <span className="cand-hint" role="status">
              {t('粘贴的内容太长了，输入框只收下了前面一部分；分几次粘贴就行。')}
            </span>
          ) : remaining > 0 ? (
            <span className="pane-head-stat" role="status">
              {t('还剩 {n} 条没查', { n: remaining })}
            </span>
          ) : (
            <span className="cand-hint">
              {t('DOI 先查 Mendeley 自己的目录，再退到 Crossref')}
            </span>
          )}
        </div>
      </div>

      {msg && <div className="pdf-msg" role="status">{msg}</div>}

      <div className="folders">
        {found.slice(0, limit).map((f, qi) => (
          <FoundGroup
            key={qi}
            f={f}
            qi={qi}
            busy={busy}
            retrying={retrying}
            index={index}
            pickedSet={pickedSet}
            onToggle={toggle}
            retryOne={onRetry}
            t={t}
          />
        ))}
        {!found.length && (
          <div className="empty">
            {t('还没有查询结果。把 DOI、arXiv id 或标题粘贴到上面，再点「查询」。')}
            <button className="ft-empty-action" onClick={() => pasteRef.current?.focus()}>
              {t('回到输入框')}
            </button>
          </div>
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 条…', { n: remainingCount(page, windowKey, found.length) })}
            </button>
          </div>
        )}
      </div>
    </div>
  )
})
