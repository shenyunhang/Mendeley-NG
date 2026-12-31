import { useState } from 'react'
import {
  BATCH_CLEAN_MESSAGE_VISIBLE_MS, BATCH_FAILED_MESSAGE_VISIBLE_MS,
  CITATION_COPIED_MESSAGE_VISIBLE_MS
} from '../timing'
import { useUndo } from './useUndo'
import { friendlyError } from '../actionFailure'
import { formatFileNames } from '../importPdfBatch'
import { useFlashMessage } from './useFlashMessage'
import type { useWindowSession } from './useWindowSession'

// 批处理的进度、短回执与撤销栈；新的回执会撤下旧的进度。
export function useBatchFeedback(
  { translator, setErr }: ReturnType<typeof useWindowSession>
) {
  const reportBatch = (what: string, ok: number, failed: string[]) => {
    const verb = translator(what)
    if (!failed.length) {
      flashBatch(translator('{what} {n} 条', { what: verb, n: ok }), BATCH_CLEAN_MESSAGE_VISIBLE_MS)
      return
    }
    flashBatch(
      translator('{what} {n} 条，{m} 条失败', {
        what: verb, n: ok, m: failed.length
      }),
      BATCH_FAILED_MESSAGE_VISIBLE_MS
    )
    setErr(
      translator('{what}时有 {m} 条没成功（其余 {n} 条已生效）：', {
        what: verb, m: failed.length, n: ok
      }) + '\n' + formatFileNames(failed)
    )
  }

  const batchProgress = (what: string, done: number, total: number) => {
    setBatchProgressLine(
      translator('{what} {done}/{total}…', {
        what: translator(what), done, total
      })
    )
    setBatchStage(translator(what))
  }
  const {
    message: batchMsg,
    flash: flashBatchMessage,
    show: showBatchMessage,
    clear: clearBatchMessage
  } = useFlashMessage()

  const [batchProgressLine, setBatchProgressLine] = useState<string | null>(null)
  const [batchStage, setBatchStage] = useState<string | null>(null)
  const retireBatchProgress = () => {
    setBatchProgressLine(null)
    setBatchStage(null)
  }
  const flashBatch = (message: string, ms: number) => {
    retireBatchProgress()
    flashBatchMessage(message, ms)
  }
  const showBatch = (message: string) => {
    retireBatchProgress()
    showBatchMessage(message)
  }
  const clearBatch = () => {
    retireBatchProgress()
    clearBatchMessage()
  }
  /** The citation press and the three row-menu clipboard presses share one
   *  short visible duration, so the named constant keeps one call site. */
  const flashCopyReceipt = (line: string) =>
    flashBatch(line, CITATION_COPIED_MESSAGE_VISIBLE_MS)
  const { undo, undoing, pushUndo, doUndo, undoRef } = useUndo((e) =>
    setErr(friendlyError(e, translator('撤销失败'), translator))
  )

  return {
    reportBatch, batchProgress, batchMsg, batchProgressLine, batchStage, flashBatch,
    showBatch, clearBatch, flashCopyReceipt, undoRef, pushUndo, doUndo, undo, undoing
  }
}
