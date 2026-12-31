import { useState } from 'react'
import type { Doc } from '../../../shared/types'
import { runBatch } from '../batch'
import { succeededRows } from '../batchOutcome'
import { type BatchOp } from '../../components/BatchEdit'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useRowNavigation } from './useRowNavigation'
import type { useDocumentActions } from './useDocumentActions'

export function useBatchEditing(
  { translator }: ReturnType<typeof useWindowSession>,
  { refreshLibraryFromCache }: ReturnType<typeof useLibrary>,
  { batchProgress, reportBatch, pushUndo }: ReturnType<typeof useBatchFeedback>,
  { selectedDocs }: ReturnType<typeof useRowNavigation>,
  { setFlags }: ReturnType<typeof useDocumentActions>
) {
  const [batchEdit, setBatchEdit] = useState(false)

  const setFlagsFor = async (list: Doc[], patch: Partial<Doc>, label: string) => {
    if (!list.length) return
    const keys = Object.keys(patch) as (keyof Doc)[]
    const prev = new Map<string, Record<string, unknown>>()
    for (const d of list) {
      const o: Record<string, unknown> = {}
      for (const k of keys) o[k] = d[k]
      prev.set(d.id, o)
    }
    const changedIds: string[] = []
    const { ok: n, failed } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        await setFlags(d, patch)
        changedIds.push(d.id)
      },
      (done, total) => batchProgress(label, done, total)
    )
    reportBatch(label, n, failed)
    if (n) {
      const changedIdsSet = new Set(changedIds)
      const changed = list.filter((d) => changedIdsSet.has(d.id))
      pushUndo(translator('{label} {n} 条', { label: translator(label), n }), async () => {
        // The forward batch used a bounded pool; an undo that fires every
        // PATCH at once would race the same rate limit on a large selection.
        const back = await runBatch(
          changed,
          (d) => d.title || d.id,
          async (d) => { await window.api.patchDoc(d.id, prev.get(d.id)!) },
          (done, total) => batchProgress('正在撤销', done, total)
        )
        reportBatch('已撤销', back.ok, back.failed)
        await refreshLibraryFromCache()
      }, changed.length)
    }
  }

  const applyBatchEdit = async (op: BatchOp, value: string) => {
    const list = selectedDocs
    if (!list.length) return
    const patchFor = (d: Doc): Record<string, unknown> => {
      switch (op) {
        case 'tag-add':
          return { tags: [...new Set([...(d.tags ?? []), value])] }
        case 'tag-del':
          return { tags: (d.tags ?? []).filter((t) => t !== value) }
        case 'type':
          return { type: value }
        case 'starred':
          return { starred: value === 'true' }
        case 'read':
          return { read: value === 'true' }
      }
    }
    const field = op === 'tag-add' || op === 'tag-del' ? 'tags' : op
    const prev = list.map((d) => (d as unknown as Record<string, unknown>)[field])
    const { ok: n, failed, failedItems } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        await setFlags(d, patchFor(d))
      },
      (done, total) => batchProgress('批量修改', done, total)
    )
    reportBatch('已修改', n, failed)
    // A Map, not `list.indexOf(d)` inside the undo worker: titles repeat, ids
    // do not, and the forward batch's own answer already uses ids for this.
    const undoValues = new Map(list.map((d, i) => [d.id, prev[i] ?? null]))
    const changed = succeededRows(list, failedItems)
    if (n) {
      const undoLabel = translator('批量修改 {n} 条的{what}', {
        n,
        what: translator(field === 'tags' ? '标签' : '字段')
      })
      pushUndo(undoLabel, async () => {
        const back = await runBatch(
          changed,
          (d) => d.title || d.id,
          async (d) => {
            await window.api.patchDoc(d.id, { [field]: undoValues.get(d.id) ?? null })
          },
          (done, total) => batchProgress('正在撤销', done, total)
        )
        reportBatch('已撤销', back.ok, back.failed)
        await refreshLibraryFromCache()
      }, changed.length)
    }
  }

  return { setBatchEdit, batchEdit, setFlagsFor, applyBatchEdit }
}
