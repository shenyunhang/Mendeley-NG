import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useCallback } from 'react'
import type { SavedSearch, SavedView } from '../../../shared/types'
import { MAX_SAVED_SEARCHES, MAX_SAVED_VIEWS } from '../../../shared/types'
import { savedSearchScopeOr, savedSearchScopeOwnsFullText } from '../../../shared/savedSearchScope'
import { SORT_DEFAULT_DIR, normaliseCols, type ColKey, type SortKey } from '../columns'
import { BATCH_FAILED_MESSAGE_VISIBLE_MS, COLUMN_WIDTH_PERSIST_DEBOUNCE_MS } from '../timing'
import { FILTER_LABEL, LIST_FILTERS, type ListFilter } from '../filters'
import { usePersistAfterMount } from './usePersistAfterMount'
import { writeConfig } from '../configWrite'
import { LIBRARY } from '../view'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useSearchControls } from './useSearchControls'

// 搜索预设记录筛选条件，视图预设只记录列布局。
export function useSavedPresets(
  {
    saved, setSaved, setCols, sort, setSort, cols, setColWidths, colWidths, configHydrated,
    views, setViews
  }: ReturnType<typeof useConfig>,
  { setMulti }: ReturnType<typeof useSelection>,
  { translator, setAsk, setView, askConfirm }: ReturnType<typeof useWindowSession>,
  { folders }: ReturnType<typeof useLibrary>,
  { flashBatch }: ReturnType<typeof useBatchFeedback>,
  {
    query, folderId, filters, scope, setActiveSearch, setScope, setQuery, setFtQuery,
    readFtStatus, setFtStat, setFolderId, setFilters, activeSearch
  }: ReturnType<typeof useSearchControls>
) {
  const saveSearch = () => {
    if (saved.length >= MAX_SAVED_SEARCHES) {
      warnSavedLimit(translator('最多保存 {n} 个搜索，先删掉一个再保存', { n: MAX_SAVED_SEARCHES }))
      return
    }
    const parts = [
      query.trim() ? `“${query.trim()}”` : '',
      folderId ? folders.find((f) => f.id === folderId)?.name ?? '' : '',
      ...filters.map((k) => FILTER_LABEL[k])
    ].filter(Boolean)
    if (!parts.length) return
    setAsk({
      title: '给这个搜索起个名字',
      initial: parts.join(' · '),
      onOk: (name) => {
        setAsk(null)
        if (!name) return
        addSearch(name)
      }
    })
  }
  const addSearch = (name: string) => {
    if (saved.length >= MAX_SAVED_SEARCHES) {
      warnSavedLimit(translator('最多保存 {n} 个搜索，先删掉一个再保存', { n: MAX_SAVED_SEARCHES }))
      return
    }
    const next: SavedSearch[] = [
      ...saved,
      {
        id: 's' + Date.now().toString(36),
        name,
        query: query.trim(),
        folderId,
        starred: filters.includes('star'),
        filters: [...filters],
        // The scope is part of the question. Without it, reopening a search
        // saved under "PDF 正文" silently asked the whole catalogue instead.
        scope
      }
    ]
    setSaved(next)
    setActiveSearch(next[next.length - 1].id)
    writeConfig({ savedSearches: next })
  }

  const applySearch = useCallback((s: SavedSearch) => {
    const restoredScope = savedSearchScopeOr(s.scope)
    setScope(restoredScope)
    const inFullText = savedSearchScopeOwnsFullText(restoredScope)
    setView(inFullText ? { kind: 'fulltext' } : LIBRARY)
    setQuery(s.query)
    if (inFullText) {
      setFtQuery((q) => (q.trim() ? q : s.query.trim()))
      void readFtStatus()
        .then((st) => { if (st) setFtStat(st) })
        .catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    }
    setFolderId(s.folderId)
    // Before `filters` existed only the star switch survived a save, while
    // the name and the count still claimed "未读 / 没有本地 PDF" etc.
    setFilters(
      (s.filters?.filter((k) => LIST_FILTERS.includes(k as ListFilter)) as
        | ListFilter[]
        | undefined) ?? (s.starred ? ['star'] : [])
    )
    setActiveSearch(s.id)
    setMulti([])
  }, [setFtQuery, readFtStatus, setFtStat])
  const deleteSearch = useCallback(async (id: string) => {
    const s = saved.find((x) => x.id === id)
    const go = await askConfirm({
      title: '删除保存的搜索「{name}」？',
      vars: { name: s?.name ?? '' },
      body: '保存的搜索没有回收站，删掉就没了。',
      ok: '删除'
    })
    if (!go) return
    const next = saved.filter((x) => x.id !== id)
    setSaved(next)
    if (activeSearch === id) setActiveSearch(null)
    writeConfig({ savedSearches: next })
  }, [saved, activeSearch, askConfirm])

  const changeCols = useCallback((next: ColKey[]) => {
    setCols(next)
    writeConfig({ cols: next })
  }, [])

  const sortBy = useCallback((k: SortKey) => {
    const next: { key: SortKey; dir: 1 | -1 } =
      sort.key === k
        ? { key: k, dir: (sort.dir * -1) as 1 | -1 }
        : { key: k, dir: SORT_DEFAULT_DIR[k] }
    setSort(next)
    writeConfig({ sort: next })
  }, [sort])

  const moveCol = useCallback((key: ColKey, toIndex: number) => {
    const from = cols.indexOf(key)
    if (from < 0) return
    const at = toIndex > from ? toIndex - 1 : toIndex
    if (at === from) return
    const next = cols.filter((k) => k !== key)
    next.splice(at, 0, key)
    changeCols(next)
  }, [cols, changeCols])

  const setColWidth = useCallback((key: ColKey, w: number | null) => {
    setColWidths((prev) => {
      if (w == null) {
        if (prev[key] == null) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      if (prev[key] === w) return prev
      return { ...prev, [key]: w }
    })
  }, [])

  usePersistAfterMount(
    [colWidths],
    () => {
      void writeConfig({ colWidths })
    },
    COLUMN_WIDTH_PERSIST_DEBOUNCE_MS,
    configHydrated
  )

  const warnSavedLimit = (message: string) =>
    flashBatch(message, BATCH_FAILED_MESSAGE_VISIBLE_MS)
  const saveView = () => {
    if (views.length >= MAX_SAVED_VIEWS) {
      warnSavedLimit(translator('最多保存 {n} 个视图，先删掉一个再保存', { n: MAX_SAVED_VIEWS }))
      return
    }
    setAsk({
      title: '给这个视图起个名字',
      initial: translator('{n} 列', { n: cols.length }),
      onOk: (name) => {
        setAsk(null)
        if (!name) return
        const next: SavedView[] = [
          ...views,
          { id: 'v' + Date.now().toString(36), name, cols: [...cols] }
        ]
        setViews(next)
        writeConfig({ views: next })
      }
    })
  }
  const applyView = (v: SavedView) => changeCols(normaliseCols(v.cols))
  const deleteView = async (id: string) => {
    const v = views.find((x) => x.id === id)
    const go = await askConfirm({
      title: '删除视图「{name}」？',
      vars: { name: v?.name ?? '' },
      body: '视图只是一套列的排布，删掉不影响文献本身。',
      ok: '删除'
    })
    if (!go) return
    const next = views.filter((x) => x.id !== id)
    setViews(next)
    writeConfig({ views: next })
  }

  return {
    saveSearch, applySearch, deleteSearch, changeCols, sortBy, moveCol, setColWidth, saveView,
    applyView, deleteView
  }
}
