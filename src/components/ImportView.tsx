import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import ResultCapHint from './ResultCapHint'
import type { Doc } from '../../shared/types'
import { entryToBody, type Entry } from '../lib/import'
import type { Translator } from '../lib/i18n'
import {
  createImportEntryLabelCache,
  importEntryMetaLine,
  importRowLabels,
  type ImportEntryLabelCache,
  type ImportRowLabels
} from '../lib/importRowLabels'
import { buildImportDuplicateIndex, isDuplicateIn } from '../lib/importDuplicateIndex'
import { BATCH_PROGRESS_STEPS, IMPORT_LANES } from '../lib/budgets'
import { progressEvery, shouldPublishProgress } from '../../shared/progressSteps'
import { runStoppableBatch } from '../lib/stoppableBatch'
import { describeActionFailure, failureDetail } from '../lib/actionFailure'
import { firstPage, nextPage, pagingKey, remainingCount, shownLimit } from '../lib/resultPaging'
import { useI18n } from '../lib/i18nContext'
import { candidateTypeLabel } from '../lib/candidateLabels'
import { boundedSkipSampleName } from '../../shared/skipSample'
import { raceWithTimeout } from '../lib/ipcTimeout'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../lib/timing'
import { allImportable, sameImportSelection } from '../lib/importSelection'
import { importDoneAllowsBackToList } from '../lib/importDoneAction'
import { createPressClaim } from '../lib/pressClaim'

interface Props {
  entries: Entry[]
  docs: Doc[]
  onClose: () => void
  onImported: (docs: Doc[]) => void
}

interface ImportRowProps {
  e: Entry
  i: number
  checked: boolean
  busy: boolean
  imported: boolean
  duplicate: boolean
  labels: ImportRowLabels
  labelFor: ImportEntryLabelCache
  t: Translator
  onToggle: (i: number) => void
}

/** One row of the preview. Every progress ping used to rebuild the whole
 *  visible window, including its accessible name, three badges, the meta line
 *  and the checkbox closure. The parent now answers only the two booleans a
 *  press can change; the fixed words and the entry's own sentence come from
 *  caches that survive render. */
const ImportRow = memo(function ImportRow({
  e, i, checked, busy, imported, duplicate, labels, labelFor, t, onToggle
}: ImportRowProps) {
  const entryLabel = labelFor.labelFor(e, t, labels.untitled)
  const meta = importEntryMetaLine(e)
  const detailsId = useId()
  return (
    <div
      // A duplicate is already named by a badge on this row. Dimming
      // the whole row as well pushed the title, author, checkbox and
      // badge below WCAG AA in both themes for a second, redundant
      // signal; the left rule says the same thing without touching
      // any text colour or interactive control.
      className={'trash-row' + (duplicate ? ' dup-row' : '')}
      title={boundedSkipSampleName(e.title)}
    >
      <input
        type="checkbox"
        aria-label={entryLabel}
        aria-describedby={detailsId}
        checked={checked}
        disabled={busy || imported}
        onChange={() => onToggle(i)}
      />
      <span className="t">{e.title || labels.untitled}</span>
      <span className="n" title={meta}>{meta}</span>
      {e.type && <span className="badge">{candidateTypeLabel(e.type, t)}</span>}
      {duplicate && <span className="badge">{labels.duplicate}</span>}
      {imported && <span className="badge">{labels.imported}</span>}
      {/* The checkbox's own name is only the title. The author, year,
          source and the three badges are what decides whether to tick it,
          and an aria-label hides every child of the row from that name. */}
      <span className="sr-only" id={detailsId}>
        {[meta, e.type && candidateTypeLabel(e.type, t), duplicate && labels.duplicate,
          imported && labels.imported].filter(Boolean).join(' · ')}
      </span>
    </div>
  )
})

/**
 * Import preview.  Nothing is sent until the user confirms, and what is shown
 * is what will be created, including the entries that are skipped as already
 * present, because silently importing a duplicate is worse than showing it.
 *
 * A BibTeX file can hold thousands of entries. Four things used to make that
 * unusable: every row asked `skip.includes(i)` and `picked.includes(i)` over
 * growing arrays, all rows were drawn in one commit, the confirmed import
 * awaited one `createDoc` round trip per entry, and there was no way out of
 * a run once it started. Membership is indexed once, the drawn list is a
 * window like the other long panes, creation runs on a small bounded pool,
 * and stopping leaves an exact prefix of answers plus the untouched tail.
 */
export default memo(function ImportView({ entries, docs, onClose, onImported }: Props) {
  const t = useI18n()
  const [busy, setBusy] = useState(false)
  /** Stop is cooperative: the lanes already in flight can still be inside
   *  their per-entry timeout. Without a pending answer the stop button stays
   *  pressable and says nothing about the press that was just accepted. */
  const [stopping, setStopping] = useState(false)
  /** An import of thousands of entries takes a while. A counter that moves
   *  is the difference between "working" and "frozen". */
  const [progress, setProgress] = useState(0)
  /** Counts, not a finished sentence: the banner is re-rendered in whatever
   *  language the reader has chosen by the time they see it. */
  const [done, setDone] = useState<{ n: number; failed: number; stopped: boolean } | null>(null)
  /** A fault outside the per-entry catch must not become a silent unhandled
   *  rejection from the press handler. */
  const [error, setError] = useState<string | null>(null)
  /** Closing the pane used to unmount it while the pool kept writing to the
   *  cloud. Stop is cooperative, and the answers that land afterwards are
   *  real documents that the library still has to show. */
  const stopRef = useRef(false)
  const aliveRef = useRef(true)
  /** `busy` is committed after the press, while the primary button and the
   *  failure banner's 重试 both dispatch `run` in the same render closure.
   *  A second `createDoc` pass over the same selection cannot be rolled
   *  back, so the ref claim is the synchronous door and `finally` is its
   *  only exit. Like the copy entrance, the state guard stays as the
   *  render-facing answer. */
  const runClaim = useRef(createPressClaim())
  // Leaving the pane through a view change or Esc unmounts it without going
  // through 「停止」 or 「关闭」. Only the close button used to raise the
  // cooperative flag, so those paths kept writing to the cloud after the
  // preview was gone.
  useEffect(() => {
    // React 18 StrictMode reuses the refs after its first cleanup. Without
    // revive, the preview answered `null` to every progress tick, completion
    // banner, error line and busy reset on the second mount, while the import
    // pool itself kept writing to the cloud with no way to see or stop it.
    aliveRef.current = true
    stopRef.current = false
    return () => { aliveRef.current = false; stopRef.current = true }
  }, [])
  /** One normalising walk over the library, then one O(1) lookup per entry.
   *  Building the sets inside the state initialiser used to repeat the whole
   *  library once per entry, on the main thread, before the first row drew. */
  const duplicateIndex = useMemo(() => buildImportDuplicateIndex(docs), [docs])
  const [skip] = useState<Set<number>>(() =>
    new Set(entries.map((e, i) => (isDuplicateIn(e, duplicateIndex) ? i : -1)).filter((i) => i >= 0))
  )
  const [picked, setPicked] = useState<number[]>(() =>
    entries.map((_, i) => i).filter((i) => !skip.has(i))
  )
  /** Rows that already landed. A finished import left the whole selection
   *  intact, so the button lit up again and one more press wrote the same
   *  bibliography into the library a second time. */
  const [imported, setImported] = useState<number[]>([])
  const pickedSet = useMemo(() => new Set(picked), [picked])
  const importedSet = useMemo(() => new Set(imported), [imported])
  /** The head line is also its own tooltip. Building and interpolating it
   *  twice on every progress tick was two dictionary passes for one string. */
  const headStat = useMemo(() => t('{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复', {
    total: entries.length, picked: picked.length, skipped: skip.size
  }), [entries.length, picked.length, skip.size, t])

  const key = pagingKey(entries.length)
  const [page, setPage] = useState(() => firstPage(key))
  const limit = shownLimit(page, key, entries.length)
  const more = nextPage(page, key, entries.length)

  /** Fixed for the pane's lifetime: a progress tick must not hand every row
   *  a new callback and so punch through its memo boundary. */
  const toggle = useCallback(
    (i: number) =>
      setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i])),
    []
  )
  /** The two bulk answers are stable delegates, like `toggle`: a progress
   *  tick must not hand the memoised rows a new callback. Both are no-ops on
   *  a selection that already says the same thing, so a press on 全选 right
   *  after the preview opened does not redraw the whole window. */
  const selectAll = useCallback(() => {
    setPicked((p) => {
      const next = allImportable(entries.length, skip, importedSet)
      return sameImportSelection(p, next) ? p : next
    })
  }, [entries.length, skip, importedSet])
  const selectNone = useCallback(() => {
    setPicked((p) => (p.length ? [] : p))
  }, [])
  /** Fixed words and the one sentence that belongs to an entry identity. */
  const labels = useMemo(() => importRowLabels(t), [t])
  const labelFor = useMemo(() => createImportEntryLabelCache(), [])
  /** The completed-run line is single-line ellipsised by .pdf-msg. Its whole
   *  sentence has to reach a hover, a long press and an accessible name too,
   *  so the visible text and the title are one translation. */
  const doneLine = done
    ? (done.stopped
      ? t('已停止，导入了 {n} 条，其余还在列表里', { n: done.n })
      : done.failed
        ? t('已导入 {n} 条，失败 {m} 条', { n: done.n, m: done.failed })
        : t('已导入 {n} 条', { n: done.n }))
    : null

  const run = async () => {
    if (busy) return
    if (!runClaim.current.claim()) return
    stopRef.current = false
    setBusy(true)
    setStopping(false)
    setDone(null)
    setError(null)
    setProgress(0)
    // One state update per screenful, not one per document: a re-render of
    // the preview for every IPC round trip is another way to stall a batch.
    const every = progressEvery(picked.length, BATCH_PROGRESS_STEPS)
    // The pool hands work out in index order but answers in completion order.
    // Publishing `index + 1` made the counter jump backwards whenever a
    // later entry answered first, and could leave 「导入中 7/20」 on screen
    // after all twenty had been written. Count completions instead.
    let done = 0
    try {
      const { answers, attempted, stopped } = await runStoppableBatch(
        picked,
        IMPORT_LANES,
        async (i) => {
          try {
            // `shouldStop` is only asked before a worker takes the next
            // index, so one cloud call that never answers held the pool,
            // 「导入中」 and the progress counter forever. The ceiling
            // cannot cancel the write, but it lets the ordinary failure
            // path count this entry as failed and keep it selected.
            return await raceWithTimeout(
              window.api.createDoc(entryToBody(entries[i]!)),
              IPC_CLOUD_ACTION_TIMEOUT_MS
            )
          } catch (e) {
            // A 401, a quota and an invalid field all look the same in the
            // "失败 N 条" banner, so the specific reason at least has to be
            // recoverable from the console.
            console.warn('[mendeley-ng] createDoc:', failureDetail(e))
            return null
          } finally {
            done++
            if (aliveRef.current && shouldPublishProgress(done, picked.length, every)) {
              setProgress(done)
            }
          }
        },
        () => stopRef.current
      )
      const tried = picked.slice(0, attempted)
      const created = answers.filter((d): d is Doc => d !== null)
      // Only the failures stay selected, so 导入选中项 is a retry of exactly
      // what did not land. A stopped run also keeps every entry it never
      // tried, in its original place.
      const failedIndexes = tried.filter((_, i) => answers[i] === null)
      const landedIndexes = tried.filter((_, i) => answers[i] !== null)
      if (aliveRef.current) {
        setImported((old) => [...old, ...landedIndexes])
        setPicked([...failedIndexes, ...picked.slice(attempted)])
        setDone({ n: created.length, failed: failedIndexes.length, stopped })
      }
      // These documents really landed in the cloud. Report them even if the
      // pane was closed while the last calls were still in flight.
      if (created.length) onImported(created)
    } catch (e) {
      console.warn('[mendeley-ng] import batch:', failureDetail(e))
      if (aliveRef.current) setError(describeActionFailure(e, t))
    } finally {
      // A fault outside the per-entry catch must not leave the button at
      // 导入中 forever and the preview locked out. The claim is a gate, not
      // a state write: it comes back even when the pane has gone.
      runClaim.current.release()
      if (aliveRef.current) setBusy(false)
      if (aliveRef.current) setStopping(false)
    }
  }

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('导入')}</span>
        <span className="grow" />
        {/* The tooltip is the whole line, so visible text and title are the
            same answer; a progress tick used to interpolate it twice. */}
        {/* The three counts change on every tick and every row press; the
            whole sentence stays in the title and in the visible text. */}
        <span className="pane-head-stat" title={headStat} role="status" aria-live="off">{headStat}</span>
        {/* A whole reference file is preselected. Without these two presses,
            importing two papers out of thousands meant unticking every row
            through every page. 全选 keeps the initial rule: duplicates and
            entries that already landed stay out of the selection. */}
        <button
          className="mini-btn"
          disabled={busy}
          aria-busy={busy || undefined}
          title={busy ? t('导入中…') : t('全选不会勾选已判为重复的条目')}
          onClick={selectAll}
        >
          {t('全选')}
        </button>
        <button
          className="mini-btn"
          disabled={busy || !picked.length}
          aria-busy={busy || undefined}
          title={busy ? t('导入中…') : undefined}
          onClick={selectNone}
        >
          {t('取消选择')}
        </button>
        {busy && (
          <button
            className="mini-btn"
            disabled={stopping}
            aria-busy={stopping || undefined}
            title={t('停下，还没开始导入的条目会留着')}
            onClick={() => { stopRef.current = true; setStopping(true) }}
          >
            {t(stopping ? '正在停止…' : '停止')}
          </button>
        )}
        <button
          className="primary pane-head-btn"
          disabled={busy || !picked.length}
          aria-busy={busy || undefined}
          title={busy ? t('导入中…') : undefined}
          onClick={run}
        >
          {busy ? t('导入中 {done}/{total}…', { done: progress, total: picked.length }) : t('导入选中项')}
        </button>
        <button
          className="pane-head-btn"
          aria-keyshortcuts="Escape"
          title={busy ? t('停止导入并关闭') : undefined}
          onClick={() => { stopRef.current = true; onClose() }}
        >
          {t('关闭')}
        </button>
      </div>
      {/* The counter is printed on the disabled primary button, which a
          screen reader does not watch for text changes. One stable stage
          sentence is enough: interpolating every published step into a
          polite region re-announced the same sentence about twenty times
          during one import — the same repeated-announcement pattern the
          other batch bars already replaced with a single stage line. */}
      {busy && (
        <span className="sr-only" role="status" aria-live="polite">
          {t('导入中…')}
        </span>
      )}
      {/* A whole-batch failure used to be the same grey line as 「已导入 N 条」
          with nothing to press. The failed entries stay selected in `run`, so
          the retry belongs next to the sentence that explains why it failed,
          inside the announced region like every other pane's error row. */}
      {error && (
        <div className="pdf-msg import-error" role="alert">
          <span>{error}</span>
          <button
            className="mini-btn"
            disabled={busy}
            aria-busy={busy || undefined}
            title={busy ? t('导入中…') : undefined}
            onClick={run}
          >{t('重试')}</button>
        </div>
      )}
      {doneLine && (
        <>
          <div className="pdf-msg" role="status" title={doneLine}>
            {doneLine}
          </div>
          {/* The papers are already in the library. A clean run needs the
              same one-press way back that an empty state gives a reader,
              without turning the announced sentence itself into a button. */}
          {importDoneAllowsBackToList(done) && (
            <div className="ft-more-pager">
              <button className="ft-empty-action" onClick={onClose}>{t('返回列表')}</button>
            </div>
          )}
        </>
      )}
      <div className="folders">
        {entries.slice(0, limit).map((e, i) => (
          <ImportRow
            key={i}
            e={e}
            i={i}
            checked={pickedSet.has(i)}
            busy={busy}
            imported={importedSet.has(i)}
            duplicate={skip.has(i)}
            labels={labels}
            labelFor={labelFor}
            t={t}
            onToggle={toggle}
          />
        ))}
        {!entries.length && (
          <div className="empty">
            {t('没有解析出条目')}
            {/* An empty preview still has to offer a way out. Every other
                empty pane in the window names the next step as a button. */}
            <button className="ft-empty-action" onClick={onClose}>
              {t('返回列表重新选文件')}
            </button>
          </div>
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 条…', { n: remainingCount(page, key, entries.length) })}
            </button>
          </div>
        )}
        <ResultCapHint total={entries.length} shown={limit} t={t} advice="none" />
      </div>
    </div>
  )
})
