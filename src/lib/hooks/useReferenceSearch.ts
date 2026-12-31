import { useCallback, useEffect, useRef, useState } from 'react'
import { runBoundCancel } from '../boundedLocalRead'
import { createPressClaim } from '../pressClaim'
import { normaliseQuery } from '../searchScope'
import { IPC_STATUS_TIMEOUT_MS, REFERENCE_SEARCH_DEBOUNCE_MS } from '../timing'
import { failureDetail } from '../actionFailure'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { createAnswerSurface } from '../answerScope'
import { createProgressWatch, REFS_BUILD_STALL_MS } from '../progressWatch'
import { createRefsProgressPublisher, refsBuildOutcome, refsProgressIsCurrent } from '../refsBuildAnswer'
import { describeLookupFailure, lookupWithTimeout } from '../localLookupTimeout'
import type { useWindowSession } from './useWindowSession'
import type { useSearchControls } from './useSearchControls'

// 参考文献的查询与建索引共用访问代次，离开后不再接收旧答复。
export function useReferenceSearch(
  { translatorRef, view }: ReturnType<typeof useWindowSession>,
  { scope, scopeRef, setScope, setRefsHits, query }: ReturnType<typeof useSearchControls>
) {
  const [refsSearching, setRefsSearching] = useState(false)
  const [refsBuilding, setRefsBuilding] = useState(false)
  /** A stopped build is not a failed one. The panel offers to continue from
   *  the papers already read instead of pretending nothing happened. */
  const [refsStopped, setRefsStopped] = useState(false)
  const [refsStopping, setRefsStopping] = useState(false)
  /** The cancel channel's own synchronous claim: `refsStopping` is committed
   *  after the press, and `paneLive` hands the delegate to a memoised panel. */
  const refsStopClaim = useRef(createPressClaim())
  /** Retry also owns one outstanding status read: its button is in a banner
   *  with no busy state, so two presses in one frame read the same closure. */
  const refsRetryClaim = useRef(createPressClaim())
  const [refsProgress, setRefsProgress] = useState<{ done: number; total: number } | null>(null)
  const [refsStatus, setRefsStatus] = useState<{ indexed: number; total: number } | null>(null)
  const [refsError, setRefsError] = useState<string | null>(null)
  /** The technical text stays one hover away, never in the visible line. */
  const [refsErrorDetail, setRefsErrorDetail] = useState<string | null>(null)
  /** Retry asks the debounced lookup for the same word again. */
  const [refsRetry, setRefsRetry] = useState(0)

  const refsAnswerScope = useRef(createAnswerSurface(scope))
  refsAnswerScope.current.observe(scope, true)
  /** References are indexed on demand. The first pass reads the last pages of
   *  every local PDF, so it reports progress instead of blocking an invoke. */
  const refsBuildRef = useRef(false)

  const refsBeatRef = useRef<(() => void) | null>(null)

  const refsProgressPublisher = useRef(createRefsProgressPublisher())

  const reportRefsFailure = useCallback((e: unknown, whatKey: string) => {
    console.warn('[mendeley-ng] references:', whatKey, failureDetail(e))
    setRefsErrorDetail(failureDetail(e))
    const tr = translatorRef.current
    setRefsError(describeLookupFailure(e, tr(whatKey), tr))
  }, [])

  const readRefsStatus = useCallback(
    () => raceWithTimeout(window.api.refsStatus(), IPC_STATUS_TIMEOUT_MS),
    []
  )
  const buildRefs = useCallback(async () => {
    // Two entries into the scope, or a second press of 建索引, must not start
    // a second build. The main process has its own gate, but without this one
    // the first response would clear the progress bar while the other ran.
    if (refsBuildRef.current) return
    refsBuildRef.current = true
    refsProgressPublisher.current.reset()
    setRefsBuilding(true)
    setRefsStopped(false)
    setRefsError(null)
    setRefsErrorDetail(null)
    const watch = createProgressWatch(REFS_BUILD_STALL_MS)
    refsBeatRef.current = watch.beat
    try {
      const r = await Promise.race([window.api.buildRefsIndex(), watch.expired])
      if (scopeRef.current !== 'references') return
      if ('error' in r) {
        reportRefsFailure(r.error, '建索引失败')
      } else if (refsBuildOutcome(r) === 'busy') {
        setRefsErrorDetail(null)
        setRefsError(translatorRef.current('上一次索引还在收尾，稍后点「重试」再读一次。'))
      } else {
        if (r.cancelled) setRefsStopped(true)
        const s = await readRefsStatus()
        if (scopeRef.current !== 'references') return
        if (!('error' in s)) setRefsStatus(s)
        else reportRefsFailure(s.error, '参考文献索引状态读取失败')
      }
    } catch (e) {
      if (watch.stalled()) {
        void runBoundCancel(() => window.api.cancelRefsIndex(), (cancelError: unknown) => {
          console.warn('[mendeley-ng] references: cancel after stall', failureDetail(cancelError))
        })
      }
      if (scopeRef.current !== 'references') return
      // A quiet run is not a network problem and not a broken PDF: say what
      // stopped so the retry button reads as the obvious next step.
      reportRefsFailure(e, watch.stalled() ? '建索引停住了' : '建索引失败')
    } finally {
      watch.stop()
      refsBeatRef.current = null
      refsBuildRef.current = false
      if (scopeRef.current !== 'references') return
      setRefsBuilding(false)
      setRefsStopping(false)
      setRefsProgress(null)
    }
  }, [reportRefsFailure, readRefsStatus])

  const cancelRefsBuild = useCallback(async () => {
    if (refsStopping) return
    if (!refsStopClaim.current.claim()) return
    const from = refsAnswerScope.current.read()
    setRefsStopping(true)
    try {
      const s = await raceWithTimeout(
        window.api.cancelRefsIndex(),
        IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      if (!refsAnswerScope.current.mayReport(from)) return
      if ('error' in s) reportRefsFailure(s.error, '停止索引失败')
      else setRefsStatus(s)
    } catch (e) {
      if (!refsAnswerScope.current.mayReport(from)) return
      reportRefsFailure(e, '停止索引失败')
    } finally {
      refsStopClaim.current.release()
      // The cancel channel has its own timeout. A late answer from a visit
      // that ended must not clear 「正在停止…」 on the next one.
      if (!refsAnswerScope.current.mayReport(from)) return
      setRefsStopping(false)
    }
  }, [refsStopping, reportRefsFailure])

  const retryRefs = useCallback(() => {
    if (!refsRetryClaim.current.claim()) return
    const from = refsAnswerScope.current.read()
    setRefsError(null)
    setRefsErrorDetail(null)
    setRefsRetry((n) => n + 1)
    void readRefsStatus().then((s) => {
      if (!refsAnswerScope.current.mayReport(from)) return
      if ('error' in s) {
        reportRefsFailure(s.error, '参考文献索引状态读取失败')
        return
      }
      setRefsStatus(s)
      if (s.indexed === 0 && s.total > 0) void buildRefs()
    }).catch((e: unknown) => {
      if (refsAnswerScope.current.mayReport(from)) {
        reportRefsFailure(e, '参考文献索引状态读取失败')
      }
    }).finally(() => {
      refsRetryClaim.current.release()
    })
  }, [buildRefs, readRefsStatus, reportRefsFailure])
  useEffect(() => window.api.onRefsProgress((p) => {
    if (!refsProgressIsCurrent(refsBuildRef.current, scopeRef.current)) return
    if (refsProgressPublisher.current.shouldPublish(p)) setRefsProgress(p)
    refsBeatRef.current?.()
  }), [])
  useEffect(() => {
    if (scope !== 'references') return
    setRefsError(null)
    setRefsErrorDetail(null)
    let live = true
    void readRefsStatus()
      .then((s) => {
        if (!live) return
        if ('error' in s) {
          reportRefsFailure(s.error, '参考文献索引状态读取失败')
          return
        }
        setRefsStatus(s)
        if (s.indexed === 0 && s.total > 0) void buildRefs()
      })
      .catch((e: unknown) => {
        // A rejected invoke is a fault too, not an empty index. Without this
        // the panel keeps stale hits and never says anything is wrong.
        if (live) reportRefsFailure(e, '参考文献索引状态读取失败')
      })
    return () => {
      live = false
    }
  }, [scope, buildRefs, readRefsStatus, reportRefsFailure])
  useEffect(() => {
    if (scope === 'references' && view.kind !== 'library') setScope('all')
  }, [scope, view.kind])
  // Debounced: a references lookup goes through IPC, and starting one for
  // every keystroke would leave answers arriving out of order.
  useEffect(() => {
    if (scope !== 'references') {
      setRefsHits([])
      setRefsSearching(false)
      return
    }
    const q = normaliseQuery(query)
    // A single character is a normal Chinese search, not a typo. The IPC
    // side uses the same floor; keep them in step.
    if (q.length < 1) {
      setRefsHits([])
      setRefsSearching(false)
      return
    }
    let live = true
    setRefsSearching(true)
    const t = setTimeout(() => {
      void lookupWithTimeout(window.api.searchRefs(q))
        .then((r) => {
          if (!live || normaliseQuery(query) !== q) return
          setRefsSearching(false)
          // An IPC failure is a fault, not an empty answer. Turning the error
          // object into [] made a broken index look like "not in the library".
          if (!Array.isArray(r)) {
            reportRefsFailure('error' in r ? r.error : null, '参考文献查询失败')
            return
          }
          setRefsError(null)
          setRefsErrorDetail(null)
          setRefsHits(r)
        })
        .catch((e: unknown) => {
          // clearTimeout cannot recall an invoke that was already sent, so
          // check the word again here before writing anything to the panel.
          if (live && normaliseQuery(query) === q) {
            setRefsSearching(false)
            reportRefsFailure(e, '参考文献查询失败')
          }
        })
    }, REFERENCE_SEARCH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [scope, query, refsRetry, reportRefsFailure])

  return {
    refsSearching, refsBuilding, refsStopped, refsStopping, refsProgress, refsStatus,
    refsError, refsErrorDetail, buildRefs, cancelRefsBuild, retryRefs
  }
}
