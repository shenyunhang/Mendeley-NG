import { useCallback, useEffect, useMemo } from 'react'
import type { Doc } from '../../../shared/types'
import { stepIndex, toggleRowSelection } from '../selectedDoc'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useSearchControls } from './useSearchControls'
import type { useCatalog } from './useCatalog'
import type { usePaperTabs } from './usePaperTabs'

// 列表导航、范围选择与复制/导出目标。
export function useRowNavigation(
  { sort }: ReturnType<typeof useConfig>,
  { lastIdx, setMulti, setSelId, selId, pinned, multi, setPinned }: ReturnType<typeof useSelection>,
  { query, folderId, filters, scope }: ReturnType<typeof useSearchControls>,
  { filteredRef, multiRef, docsByIdRef, filtered, filteredIndex, docs, selected }: ReturnType<typeof useCatalog>,
  { openPaper }: ReturnType<typeof usePaperTabs>
) {
  useEffect(() => {
    lastIdx.current = null
  }, [query, folderId, filters, sort, scope])

  const onRowSelect = useCallback((
    d: Doc,
    index: number,
    mod: { shift: boolean; add: boolean }
  ) => {
    const anchor = lastIdx.current
    const rows = filteredRef.current
    let active: Doc | undefined = d
    if (mod.shift && anchor != null && anchor >= 0 && anchor < rows.length) {
      const a = Math.min(anchor, index)
      const b = Math.max(anchor, index)
      setMulti(rows.slice(a, b + 1).map((x) => x.id))
    } else if (mod.add) {
      const next = toggleRowSelection(multiRef.current, d, docsByIdRef.current)
      multiRef.current = next.ids
      setMulti(next.ids)
      active = next.active
    } else {
      setMulti([d.id])
    }
    // Shift 的锚点仍是点击行；预览和单篇复制、导出跟随活动行。
    lastIdx.current = index
    if (active) openPaper(active, null)
    else setSelId(null)
  }, [openPaper])

  const clearSelection = useCallback(() => {
    if (!selId && !pinned && multi.length === 0) return
    setMulti([])
    setSelId(null)
    setPinned(null)
    lastIdx.current = null
  }, [selId, pinned, multi.length])

  const selectOnly = (index: number) => {
    const d = filtered[index]
    if (!d) return
    lastIdx.current = index
    setMulti([d.id])
    setSelId(d.id)
  }

  const stepSel = (delta: number) => {
    const cur = selId ? (filteredIndex.get(selId) ?? -1) : -1
    const next = stepIndex(cur, delta, filtered.length)
    if (next !== null) selectOnly(next)
  }

  const multiSet = useMemo(() => new Set(multi), [multi])
  const selectedDocs = useMemo(
    () => docs.filter((d) => multiSet.has(d.id)),
    [docs, multiSet]
  )

  const needPdfCount = useMemo(() => {
    let n = 0
    for (const d of selectedDocs) if (d.file_attached && !d.localPdf) n++
    return n
  }, [selectedDocs])
  /** What an export or a batch action applies to: the multi-selection when
   *  there is one, else the single selected row, else the whole view. */
  const target = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    if (selected) return [selected]
    return filtered
  }, [multi.length, selected, filtered, selectedDocs])

  const citationTarget = useMemo(() => {
    if (multi.length > 1) return selectedDocs
    return selected ? [selected] : []
  }, [multi.length, selected, selectedDocs])

  return {
    onRowSelect, clearSelection, selectOnly, stepSel, multiSet, selectedDocs, needPdfCount,
    target, citationTarget
  }
}
