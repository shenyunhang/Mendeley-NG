import type { Doc } from '../../../shared/types'
import { runBatch } from '../batch'
import { applyRestoredDocs, RESTORE_FLUSH_EVERY, shouldFlushRestores } from '../restoreBatch'
import {
  RESTORE_PROGRESS, ROLLBACK_FAILED_LINE, ROLLBACK_REASON_LINE, rollbackFailedVars,
  rollbackSummary
} from '../rollbackBatch'
import {
  BATCH_CLEAN_MESSAGE_VISIBLE_MS, BATCH_FAILED_MESSAGE_VISIBLE_MS,
  IPC_CLOUD_ACTION_TIMEOUT_MS
} from '../timing'
import { friendlyError } from '../actionFailure'
import { formatFileNames } from '../importPdfBatch'
import { raceWithTimeout } from '../ipcTimeout'
import { cloudActionAnswer } from '../actionAnswer'
import { libraryDocsAnswer, mapDocumentAnswer } from '../../../shared/documentAnswers'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'

export function useRestoreActions(
  { setErr, translator }: ReturnType<typeof useWindowSession>,
  { setLib }: ReturnType<typeof useLibrary>,
  { batchProgress, flashBatch }: ReturnType<typeof useBatchFeedback>
) {
  const readmitDoc = async (d: Doc, collect?: (id: string, back: Doc) => void): Promise<void> => {
    const back = await cloudActionAnswer(window.api.restoreDoc(d.id), IPC_CLOUD_ACTION_TIMEOUT_MS)
    if (collect) collect(d.id, back)
    // A restore answer that only echoes the row on screen owes no commit:
    // `applyRestoredDocs` hands back the same array in that case.
    else setLib((l) => {
      if (!l) return l
      const rows = applyRestoredDocs(l.docs, new Map([[d.id, back]]))
      return rows === l.docs ? l : { ...l, docs: rows }
    })
  }
  const readmit = async (d: Doc) => {
    try {
      await readmitDoc(d)
    } catch (e) {
      setErr(translator(ROLLBACK_REASON_LINE, {
        reason: friendlyError(e, translator('撤销删除失败'), translator)
      }))
    }
  }

  const restoreDocs = async (list: Doc[]) => {
    if (!list.length) return
    const pendingRestores = new Map<string, Doc>()
    const flushRestores = () => {
      if (!pendingRestores.size) return
      const batch = new Map(pendingRestores)
      pendingRestores.clear()
      setLib((l) => {
        if (!l) return l
        const rows = applyRestoredDocs(l.docs, batch)
        return rows === l.docs ? l : { ...l, docs: rows }
      })
    }
    let reason: unknown = null
    let ok = 0
    let failed: string[] = []
    try {
      const result = await runBatch(
        list,
        (d) => d.title || d.id,
        async (d) => {
          try {
            await readmitDoc(d, (id, back) => pendingRestores.set(id, back))
            if (shouldFlushRestores(pendingRestores.size, RESTORE_FLUSH_EVERY)) flushRestores()
          } catch (e) {
            reason ??= e
            throw e
          }
        },
        (done, total) => batchProgress(RESTORE_PROGRESS, done, total)
      )
      ok = result.ok
      failed = result.failed
    } finally {
      flushRestores()
    }
    const summary = rollbackSummary(ok, failed.length)
    flashBatch(
      translator(summary.key, summary.vars),
      summary.clean ? BATCH_CLEAN_MESSAGE_VISIBLE_MS : BATCH_FAILED_MESSAGE_VISIBLE_MS
    )
    if (summary.clean) return
    const lines = [translator(ROLLBACK_FAILED_LINE, rollbackFailedVars(ok, failed.length))]
    if (reason !== null) {
      lines.push(translator(ROLLBACK_REASON_LINE, {
        reason: friendlyError(reason, translator('撤销删除失败'), translator)
      }))
    }
    setErr(lines.concat(formatFileNames(failed)).join('\n'))
  }

  const revertFields = async (id: string, prev: Record<string, unknown>) => {
    const restored: Record<string, unknown> = {}
    let failure: unknown = null
    let reported = false
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) continue
      try {
        await raceWithTimeout(window.api.patchDoc(id, { [k]: v }), IPC_CLOUD_ACTION_TIMEOUT_MS)
        restored[k] = v
      } catch (e) {
        if (!reported) {
          reported = true
          failure = e
          setErr(friendlyError(failure, translator('恢复字段失败'), translator))
        }
      }
    }
    if (Object.keys(restored).length) {
      setLib((l) =>
        libraryDocsAnswer(l, (docs) =>
          mapDocumentAnswer(docs, id, (d) => ({ ...d, ...restored }))
        )
      )
    }
  }

  return { readmit, restoreDocs, revertFields }
}
