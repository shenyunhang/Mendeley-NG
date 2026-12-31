import type { Doc } from '../../../shared/types'
import { formatCitation, type CiteStyle } from '../cite'
import { runBoundAcknowledgedAction } from '../localAckAnswer'
import { useExport } from './useExport'
import type { useConfig } from './useConfig'
import type { useWindowSession } from './useWindowSession'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useLibraryNotes } from './useLibraryNotes'
import type { useCatalog } from './useCatalog'
import type { useRowNavigation } from './useRowNavigation'

export function useLibraryExport(
  { citeStyle }: ReturnType<typeof useConfig>,
  { setErr, askConfirm, translator }: ReturnType<typeof useWindowSession>,
  { flashBatch, showBatch, clearBatch, flashCopyReceipt }: ReturnType<typeof useBatchFeedback>,
  { noteMap, anns }: ReturnType<typeof useLibraryNotes>,
  { docs }: ReturnType<typeof useCatalog>,
  { target }: ReturnType<typeof useRowNavigation>
) {
  const exportTarget = target.length ? target : docs
  const {
    exportBib,
    exportRis,
    exportEndnote,
    exportNotes,
    exportAnnotations,
    leaveLibrary,
    leaveRun,
    leaveStopping,
    leaveBusy,
    saving,
    cancelLeave,
    canExportNotes,
    canExportAnnotations
  } = useExport({
    target: exportTarget,
    docs,
    noteMap,
    anns,
    setErr,
    flashBatch,
    showBatch,
    clearBatch,
    askConfirm,
    t: translator
  })

  const copyCitation = async (list: Doc[], style: CiteStyle = citeStyle) => {
    if (!list.length) return
    const text = formatCitation(list, style)
    // A `false` from the clipboard used to be followed by "已复制 N 条引文".
    // In the demo build `copyText` is not even registered, so the rejection
    // reached the window as an unhandled error on the most used shortcut.
    const copied = await runBoundAcknowledgedAction(
      () => window.api.copyText(text),
      '复制失败', translator, setErr
    )
    if (!copied) return
    flashCopyReceipt(
      list.length > 1
        ? translator('已复制 {n} 条引文', { n: list.length })
        : translator('已复制引文：{text}', { text: text.split('\n')[0] })
    )
  }

  return {
    exportNotes, exportAnnotations, leaveLibrary, exportBib, exportRis, exportEndnote, saving,
    canExportNotes, canExportAnnotations, leaveBusy, leaveRun, leaveStopping, cancelLeave,
    copyCitation
  }
}
