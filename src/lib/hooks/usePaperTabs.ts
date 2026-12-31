import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { folderForOpenedDoc } from '../folderForDoc'
import { rightPaneVisible } from '../panes'
import {
  nextActivePaper, paperTabFocusId, openPaperConfigFor, paperEntry, pinPaper, removePaper,
  restoreOpenPapers, upsertPaper, type OpenPaper
} from '../openPapers'
import { paperForDoubleClick } from '../doubleClickRead'
import { OPEN_PAPERS_PERSIST_DEBOUNCE_MS } from '../timing'
import { docForRef, docForUrl, idIndexVersion } from '../refly'
import { createRefIndexCache } from '../refIndexCache'
import { libraryDocsAnswer, mapDocumentAnswer } from '../../../shared/documentAnswers'
import { usePersistAfterMount } from './usePersistAfterMount'
import { writeConfig } from '../configWrite'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useSearchControls } from './useSearchControls'
import type { useCatalog } from './useCatalog'

// 标签恢复、焦点移交、阅读跳转和 PDF 内链接。
export function usePaperTabs(
  { configHydrated, restoredOpenPapers, pdfContinuous, setPdfContinuous }: ReturnType<typeof useConfig>,
  { setSelId, setPinned, selId }: ReturnType<typeof useSelection>,
  { setView }: ReturnType<typeof useWindowSession>,
  { lib, setLib, folders }: ReturnType<typeof useLibrary>,
  { folderId, setFolderId, setActiveSearch }: ReturnType<typeof useSearchControls>,
  { selected, docsByIdRef, docs }: ReturnType<typeof useCatalog>
) {
  const [rightTab, setRightTab] = useState<'pdf' | 'details'>('details')

  const rightTabRef = useRef(rightTab)
  rightTabRef.current = rightTab

  const [openPapers, setOpenPapers] = useState<OpenPaper[]>([])
  const jumpNonce = useRef(0)
  /** Page to open the reader at.  The nonce re-triggers a jump to the same
   *  page on the same document, which a bare number could not. */
  const [jump, setJump] = useState<{ page: number; nonce: number } | null>(null)

  const showRightPane = rightPaneVisible(!!selected, openPapers.length)

  const activatePaper = useCallback((p: OpenPaper) => {
    setSelId(p.id)
    // A trashed record is not in `docs`, and `selected` would otherwise
    // resolve to nothing the moment it left the current filter.
    if (!docsByIdRef.current.has(p.id)) setPinned(p.doc)
    setRightTab(p.tab)
    // A hit names a page; opening from a list or a link does not, and must
    // keep restoring the reading position instead of jumping to page one.
    setJump(p.page === null ? null : { page: p.page, nonce: ++jumpNonce.current })
  }, [])
  /** A single click opens a preview. The next single click replaces it, so
   *  walking through a result list never piles up tabs. */
  const openPaper = useCallback((d: Doc, page: number | null) => {
    const entry = paperEntry(d, page, true, rightTabRef.current)
    setOpenPapers((prev) => upsertPaper(prev, entry))
    activatePaper(entry)
  }, [activatePaper])

  const pinOpenPaper = (id: string) => {
    setOpenPapers((prev) => pinPaper(prev, id))
  }
  useEffect(() => {
    const onDoubleClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null
      const hit = paperForDoubleClick(target)
      if (!hit) return
      pinOpenPaper(hit.id)
      if (hit.read) setView({ kind: 'reader' })
    }
    // Capture, so this runs even when a row stops propagation on click.
    document.addEventListener('dblclick', onDoubleClick, true)
    return () => document.removeEventListener('dblclick', onDoubleClick, true)
  }, [])

  const paperFocusAfterClose = useRef<string | null>(null)
  useEffect(() => {
    const id = paperFocusAfterClose.current
    if (!id) return
    paperFocusAfterClose.current = null
    for (const tab of document.querySelectorAll<HTMLElement>('.paper-tab[data-id]')) {
      if (tab.dataset.id !== id) continue
      tab.querySelector<HTMLElement>('.paper-tab-label')?.focus()
      break
    }
  }, [openPapers])
  const closePaper = (id: string, pressed?: HTMLElement | null) => {
    if (pressed && document.activeElement === pressed) {
      paperFocusAfterClose.current = paperTabFocusId(openPapers, id, selId)
    }
    // Only closing the paper currently on screen changes what is shown.
    // Closing any other tab leaves the reader exactly where it was.
    if (selId !== id) {
      setOpenPapers((prev) => removePaper(prev, id))
      return
    }
    const following = nextActivePaper(openPapers, id)
    setOpenPapers((prev) => removePaper(prev, id))
    if (following) activatePaper(following)
    else {
      setSelId(null)
      setPinned(null)
      setRightTab('details')
      setJump(null)
    }
  }

  const restoredPapers = useRef(false)
  useEffect(() => {
    if (!configHydrated || restoredPapers.current || lib === null) return
    restoredPapers.current = true
    const { list, active } = restoreOpenPapers(
      restoredOpenPapers?.ids ?? [],
      restoredOpenPapers?.activeId ?? null,
      docs
    )
    if (!list.length) return
    setOpenPapers(list)
    if (active) activatePaper(active)
    // activatePaper is rebuilt on every render; this effect is deliberately
    // one-shot rather than driven by its identity.
  }, [configHydrated, lib, docs, restoredOpenPapers])

  const activePaperId = useRef('')
  const openPaperIds = useMemo(() => new Set(openPapers.map((p) => p.id)), [openPapers])
  if (openPaperIds.has(selId ?? '')) activePaperId.current = selId ?? ''

  usePersistAfterMount(
    [openPapers, activePaperId.current],
    () => {
      void writeConfig(openPaperConfigFor(openPapers, activePaperId.current))
    },
    OPEN_PAPERS_PERSIST_DEBOUNCE_MS,
    configHydrated
  )

  const refIndexCache = useMemo(() => createRefIndexCache(), [])
  const refIx = useMemo(() => refIndexCache.index(docs), [docs, refIndexCache])

  const refIxRef = useRef(refIx)
  refIxRef.current = refIx
  const linkVersion = useMemo(() => idIndexVersion(refIx), [refIx])
  const refDocFor = useCallback((entry: string) => docForRef(refIxRef.current, entry), [])
  const linkDocFor = useCallback((url: string) => docForUrl(refIxRef.current, url), [])

  const readerLocalPdf = useCallback((id: string, p: string) => {
    setLib((l) =>
      libraryDocsAnswer(l, (docs) =>
        mapDocumentAnswer(docs, id, (x) => (x.localPdf === p ? x : { ...x, localPdf: p }))
      )
    )
  }, [setLib])

  const readerFolderRef = useRef({ folderId, folders })
  readerFolderRef.current = { folderId, folders }
  const readerOpenDoc = useCallback((id: string) => {
    const d = docsByIdRef.current.get(id)
    // Opening a link out of the paper keeps the paper it came from on
    // its own tab instead of replacing it.
    if (d) openPaper(d, null)
    const { folderId: current, folders: treeNow } = readerFolderRef.current
    setFolderId(folderForOpenedDoc(d, current, treeNow))
    setActiveSearch(null)
  }, [openPaper])

  const toggleContinuous = useCallback(() => {
    const next = !pdfContinuous
    setPdfContinuous(next)
    void writeConfig({ pdfContinuous: next })
  }, [pdfContinuous])

  return {
    setRightTab, rightTab, openPapers, jump, showRightPane, activatePaper, openPaper,
    pinOpenPaper, closePaper, linkVersion, refDocFor, linkDocFor, readerLocalPdf,
    readerOpenDoc, toggleContinuous
  }
}
