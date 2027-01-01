import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CitationCountsTable, CitationRefreshProgress } from '../../../shared/types'
import { createCitationCountValuesCache } from '../citationCountValues'
import { createThemeAnswer } from '../themeAnswer'
import { applyCitationCountChanges } from '../../../shared/citationCountsChanged'
import { runBoundCancel, boundedLocalRead } from '../boundedLocalRead'
import { createPressClaim } from '../pressClaim'
import {
  BATCH_CLEAN_MESSAGE_VISIBLE_MS, BATCH_FAILED_MESSAGE_VISIBLE_MS, IPC_STATUS_TIMEOUT_MS
} from '../timing'
import { failureDetail, friendlyError } from '../actionFailure'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { createRunProgressPublisher } from '../runProgressPush'
import { citationRefreshBudgetMs } from '../citationRefreshBudget'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'

export function useCitationRefresh(
  { viewRef, translator, setErr }: ReturnType<typeof useWindowSession>,
  { lib }: Pick<ReturnType<typeof useLibrary>, 'lib'>,
  { flashBatch }: ReturnType<typeof useBatchFeedback>,
  startupReady: boolean
) {
  const [citationCounts, setCitationCounts] = useState<CitationCountsTable>({})
  const [countsReady, setCountsReady] = useState(false)
  const startupClaimed = useRef(false)
  /** The full-library refresh owns its own bar, outside the action gate: the
   *  run writes only the local counts table and can last several minutes. */
  const [citationRefreshRun, setCitationRefreshRun] = useState<CitationRefreshProgress | null>(null)
  const [citationRefreshStopping, setCitationRefreshStopping] = useState(false)
  const citationRefreshActive = useRef(false)

  const citationStopClaim = useRef(createPressClaim())

  const citationProgress = useRef(createRunProgressPublisher())

  const countValuesCache = useMemo(() => createCitationCountValuesCache(), [])
  const citationCountValues = useMemo(
    () => countValuesCache.values(citationCounts),
    [citationCounts, countValuesCache]
  )
  useEffect(() => {
    let dead = false
    const countsAnswer = createThemeAnswer<CitationCountsTable>()
    void boundedLocalRead<CitationCountsTable>(
      window.api.loadCitationCounts(), {},
      (e) => ignoreFailure(FAILURE.citationCountsOptional, e)
    ).then((counts) => {
      if (dead) return
      const accepted = countsAnswer.read(counts)
      if (accepted) setCitationCounts(accepted)
      // Finish the initial snapshot before startup changes can supersede it.
      setCountsReady(true)
    }).catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
    const offCounts = window.api.onCitationCountsChanged((change) => {
      if (dead) return
      countsAnswer.observe()
      // A refresh drain arrives as one message, so one updater applies its
      // whole batch and React sees one new table instead of one per paper.
      setCitationCounts((prev) => applyCitationCountChanges(prev, change))
    })
    const offCountsProgress = window.api.onCitationCountsRefreshProgress((progress) => {
      if (dead) return
      if (citationRefreshActive.current && citationProgress.current.shouldPublish(progress)) {
        setCitationRefreshRun(progress)
      }
    })
    return () => {
      dead = true
      countsAnswer.dispose()
      offCounts()
      offCountsProgress()
    }
  }, [])
  // Manual and startup passes share the stop button and the in-flight guard.
  const refreshCitationCounts = useCallback(async (reason?: 'startup') => {
    if (citationRefreshActive.current) return
    startupClaimed.current = true
    const from = viewRef.current.read()
    citationRefreshActive.current = true
    // Wait for a nonempty plan before showing a background progress bar.
    if (!reason) setCitationRefreshRun({ done: 0, total: 0, recorded: 0 })
    setCitationRefreshStopping(false)
    citationProgress.current.reset()
    citationProgress.current.accept({ done: 0, total: 0 })
    const budgetMs = citationRefreshBudgetMs(lib?.docs?.length ?? 0)
    try {
      const result = await raceWithTimeout(
        window.api.refreshCitationCounts(reason), budgetMs,
        () => unresponsiveIpcError(budgetMs)
      )
      if (reason === 'startup' || !viewRef.current.still(from)) return
      const line = result.stopped
        ? translator('已停止，记录了 {n} 个来源的被引次数', { n: result.recorded })
        : result.failed
          ? translator('补查了 {done} 篇，{failed} 篇没查到', {
            done: result.done, failed: result.failed
          })
          : translator('记录了 {n} 个来源的被引次数', { n: result.recorded })
      flashBatch(
        line,
        result.failed ? BATCH_FAILED_MESSAGE_VISIBLE_MS : BATCH_CLEAN_MESSAGE_VISIBLE_MS
      )
    } catch (e) {
      console.warn('[mendeley-ng] citation count refresh:', failureDetail(e))
      void runBoundCancel(() => window.api.stopCitationRefresh(), (cancelError) =>
        ignoreFailure(FAILURE.citationRefreshStopAfterTimeout, cancelError)
      )
      if (reason === 'startup' || !viewRef.current.still(from)) return
      setErr(friendlyError(e, translator('刷新被引次数失败'), translator))
    } finally {
      citationRefreshActive.current = false
      setCitationRefreshRun(null)
      setCitationRefreshStopping(false)
    }
  }, [lib?.docs?.length, viewRef, translator, setErr, flashBatch])

  useEffect(() => {
    if (!startupReady || !countsReady || !lib?.docs.length || startupClaimed.current) return
    void refreshCitationCounts('startup')
  }, [startupReady, countsReady, lib?.docs.length, refreshCitationCounts])

  const stopCitationRefresh = async () => {
    if (!citationRefreshActive.current || citationRefreshStopping) return
    if (!citationStopClaim.current.claim()) return
    const from = viewRef.current.read()
    setCitationRefreshStopping(true)
    try {
      await raceWithTimeout(
        window.api.stopCitationRefresh(),
        IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
    } catch (e) {
      console.warn('[mendeley-ng] could not stop the citation count refresh:', failureDetail(e))
      if (!viewRef.current.still(from)) return
      setErr(friendlyError(e, translator('刷新被引次数失败'), translator))
    } finally {
      // The visible 正在停止… flag is released by the refresh's own
      // `finally`; only this press's claim belongs to the cancel invoke.
      citationStopClaim.current.release()
    }
  }

  return {
    citationCounts, citationRefreshRun, citationRefreshStopping,
    citationCountValues, refreshCitationCounts, stopCitationRefresh
  }
}
