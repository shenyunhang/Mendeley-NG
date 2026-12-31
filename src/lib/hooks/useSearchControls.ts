import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FtStatus, RefHit } from '../../../shared/types'
import { type SearchScope } from '../searchScope'
import { ftStatusReadMayPublish, ftStatusReadMayReportFailure } from '../ftStatusRead'
import { IPC_STATUS_TIMEOUT_MS } from '../timing'
import { type ListFilter } from '../filters'
import { useFullText } from './useFullText'
import { failureDetail, friendlyError } from '../actionFailure'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { writeConfig } from '../configWrite'
import { rememberRecentSearch, RECENT_SEARCH_SETTLE_MS } from '../recentSearches'
import { LIBRARY, type View } from '../view'
import { leaveViewEffects } from '../viewKeys'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useOverlayStack } from './useOverlayStack'
import type { useWindowSession } from './useWindowSession'

// 搜索框、历史记录和中栏共用同一个作用域；切换正文搜索时同步切换视图。
export function useSearchControls(
  { recentSearches, configHydrated, setRecentSearches }: Pick<
    ReturnType<typeof useConfig>, 'recentSearches' | 'configHydrated' | 'setRecentSearches'
  >,
  { setPinned, setSelId }: ReturnType<typeof useSelection>,
  { setSettings, setSetSec }: ReturnType<typeof useOverlayStack>,
  { translatorRef, setErr, view, viewRef, setShowSetup, setView, searchRef }: ReturnType<typeof useWindowSession>
) {
  const [folderId, setFolderId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  /** What the search box may look at. One value for the whole window, so the
   *  toolbar selector and the middle pane can never disagree about it. */
  const [scope, setScope] = useState<SearchScope>('all')
  /** References are read from the tail of each PDF in the main process. This
   *  list is a view of that index, not of the in-memory haystack. */
  const [refsHits, setRefsHits] = useState<RefHit[]>([])
  const [filters, setFilters] = useState<ListFilter[]>([])
  const toggleFilter = (k: ListFilter) =>
    setFilters((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]))
  const [activeSearch, setActiveSearch] = useState<string | null>(null)

  const reportIndexFailure = useCallback((e: unknown) => {
    console.warn('[mendeley-ng] full-text index command failed', failureDetail(e))
    const tr = translatorRef.current
    setErr(friendlyError(e, tr('索引操作失败'), tr))
  }, [])
  const {
    ftQuery,
    setFtQuery,
    ftHits,
    ftSearching,
    ftError,
    retrySearch,
    ftStat,
    setFtStat,
    statusReadEpoch,
    build: buildIndex,
    canceling: ftStopping,
    cancel: cancelIndex,
    clear: clearIndex
    // the panel is searched only while it is the one on screen, and that is
    // the view's answer to give, not the search's
  } = useFullText(view.kind === 'fulltext', reportIndexFailure)

  const recentSearchesRef = useRef(recentSearches)
  recentSearchesRef.current = recentSearches

  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const recentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!configHydrated) return
    const term = (view.kind === 'fulltext' ? ftQuery : query).trim()
    const timer = setTimeout(() => {
      recentTimerRef.current = null
      const previous = recentSearchesRef.current
      const next = rememberRecentSearch(previous, term)
      if (next.length === previous.length && next.every((s, i) => s === previous[i])) return
      recentSearchesRef.current = next
      setRecentSearches(next)
      void writeConfig({ recentSearches: next })
    }, RECENT_SEARCH_SETTLE_MS)
    recentTimerRef.current = timer
    return () => {
      clearTimeout(timer)
      if (recentTimerRef.current === timer) recentTimerRef.current = null
    }
  }, [configHydrated, view.kind, query, ftQuery, setRecentSearches])

  const readFtStatus = useCallback(async (
    options?: { outsideView?: boolean }
  ): Promise<FtStatus | null> => {
    const mine = statusReadEpoch.claim()
    try {
      // `ftStatus` reads the local index, not a cloud endpoint; the neutral
      // ceiling keeps the failure banner from pointing at the connection.
      const answer = await raceWithTimeout(
        window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
      return ftStatusReadMayPublish(
        statusReadEpoch.isCurrent(mine),
        viewRef.current.view() === 'fulltext',
        !!options?.outsideView
      ) ? answer : null
    } catch (e) {
      console.warn('[ft] status unavailable', failureDetail(e))
      if (!ftStatusReadMayReportFailure(viewRef.current.view() === 'fulltext')) return null
      const tr = translatorRef.current
      setErr(friendlyError(e, tr('索引状态读取失败'), tr))
      return null
    }
  }, [statusReadEpoch])

  const leaveView = useCallback(() => {
    const effects = leaveViewEffects(view.kind)
    if (effects.closeSetup) setShowSetup(false)
    if (effects.resetBodyScope) setScope((s) => (s === 'body' ? 'all' : s))
    if (effects.clearTrashSelection) {
      setPinned(null)
      setSelId(null)
    }
    setView(LIBRARY)
  }, [view.kind])
  /** Drop every condition that is narrowing the list, so an empty table is
   *  not a dead end. */
  const clearFilters = useCallback(() => {
    setQuery('')
    setFolderId(null)
    setActiveSearch(null)
    setFilters([])
  }, [])

  const clearSearch = useCallback(() => {
    setQuery('')
    setFtQuery('')
    setActiveSearch(null)
    setScope((s) => (s === 'body' ? 'all' : s))
    setRefsHits([])
    setView((v) => (v.kind === 'fulltext' ? LIBRARY : v))
    // focus goes back to the box: the reader was typing in it a moment ago and
    // a click on the × leaves nothing focused at all otherwise
    searchRef.current?.focus()
  }, [setFtQuery])

  const clearRecentSearches = useCallback(() => {
    if (recentTimerRef.current !== null) {
      clearTimeout(recentTimerRef.current)
      recentTimerRef.current = null
    }
    recentSearchesRef.current = []
    setRecentSearches([])
    void writeConfig({ recentSearches: [] })
  }, [setRecentSearches])

  const onQuery = (v: string) => {
    setQuery(v)
    setActiveSearch(null)
  }

  const onScope = (next: SearchScope) => {
    setScope(next)
    setActiveSearch(null)
    if (next === 'body') {
      setView({ kind: 'fulltext' })
      if (!ftQuery.trim()) setFtQuery(query.trim())
      void readFtStatus()
        .then((s) => { if (s) setFtStat(s) })
        .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    } else if (next === 'references') {
      setView(LIBRARY)
    } else {
      setView((v) => (v.kind === 'fulltext' ? LIBRARY : v))
    }
  }

  const searchInFullText = (q: string) => {
    setFtQuery(q)
    setScope('body')
    setActiveSearch(null)
    setView({ kind: 'fulltext' })
    void readFtStatus()
      .then((s) => { if (s) setFtStat(s) })
      .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
  }

  const toggleSettings = useCallback(() => {
    setSettings((v) => !v)
    setSetSec(null)
  }, [setSettings, setSetSec])
  const selectView = useCallback((v: View) => {
    if (v.kind === 'fulltext') {
      setScope('body')
      setActiveSearch(null)
    } else if (view.kind === 'fulltext') {
      setScope('all')
      setActiveSearch(null)
    }
    setView(v)
  }, [view.kind])

  return {
    folderId, setFolderId, query, setQuery, scope, setScope, setRefsHits, refsHits, filters,
    setFilters, toggleFilter, setActiveSearch, activeSearch, ftQuery, setFtQuery, setFtStat,
    ftStat, retrySearch, buildIndex, clearIndex, cancelIndex, statusReadEpoch, ftHits,
    ftSearching, ftError, ftStopping, scopeRef, readFtStatus, leaveView, clearFilters,
    clearSearch, clearRecentSearches, onQuery, onScope, searchInFullText, toggleSettings,
    selectView
  }
}
