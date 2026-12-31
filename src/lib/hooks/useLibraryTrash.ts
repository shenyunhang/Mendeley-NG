import { useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { runBatch } from '../batch'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { failureDetail, friendlyError } from '../actionFailure'
import { raceWithTimeout } from '../ipcTimeout'
import { cloudActionAnswer } from '../actionAnswer'
import { applyRestoreAnswer } from '../restoreAnswer'
import { createAnswerSurface } from '../answerScope'
import { filterDocumentAnswer, libraryDocsAnswer } from '../../../shared/documentAnswers'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useRowNavigation } from './useRowNavigation'
import type { useRestoreActions } from './useRestoreActions'

export function useLibraryTrash(
  { setPinned, setMulti, setSelId }: ReturnType<typeof useSelection>,
  { view, viewRef, setView, setErr, translator, actionGuard, askConfirm }: ReturnType<typeof useWindowSession>,
  { setLib }: ReturnType<typeof useLibrary>,
  { batchProgress, reportBatch, pushUndo }: ReturnType<typeof useBatchFeedback>,
  { selectedDocs }: ReturnType<typeof useRowNavigation>,
  { restoreDocs }: ReturnType<typeof useRestoreActions>
) {
  const trashAnswerScope = useRef(createAnswerSurface(view.kind))
  trashAnswerScope.current.observe(view.kind, view.kind === 'trash')
  /** Opening the trash and switching the theme, named because the toolbar
   *  asks for them rather than doing them. */
  const openTrash = () => {
    const from = viewRef.current.read()
    setPinned(null)
    void raceWithTimeout(window.api.listTrash(), IPC_CLOUD_ACTION_TIMEOUT_MS)
      .then((docs) => {
        if (!viewRef.current.still(from)) return
        setView({ kind: 'trash', docs })
      }).catch((e) => {
        if (!viewRef.current.still(from)) return
        console.warn('[mendeley-ng] open trash:', failureDetail(e))
        setErr(friendlyError(e, translator('打开回收站失败'), translator))
      })
  }

  const [restoringId, setRestoringId] = useState<string | null>(null)
  const restoreTrashed = (id: string) =>
    actionGuard.run('恢复文献', async () => {
      const from = trashAnswerScope.current.read()
      setRestoringId(id)
      try {
        let back: Doc
        try {
          back = await raceWithTimeout(
            window.api.restoreDoc(id),
            IPC_CLOUD_ACTION_TIMEOUT_MS
          )
        } catch (e) {
          if (trashAnswerScope.current.mayReport(from)) {
            setErr(translator('{reason}，这条仍在回收站里。', {
              reason: friendlyError(e, translator('恢复失败'), translator)
            }))
          }
          return
        }
        if (!trashAnswerScope.current.mayReport(from)) return
        setLib((l) => {
          if (!l) return l
          const docs = applyRestoreAnswer(l.docs, back)
          return docs === l.docs ? l : { ...l, docs }
        })
        setView((v) =>
          v.kind === 'trash' ? { ...v, docs: v.docs.filter((d) => d.id !== id) } : v
        )
        setPinned((p) => (p?.id === id ? null : p))
      } finally {
        setRestoringId(null)
      }
    })
  const purgeTrashed = async (id: string) => {
    await actionGuard.run('彻底删除文献', async () => {
      const from = trashAnswerScope.current.read()
      const d = view.kind === 'trash' ? view.docs.find((x) => x.id === id) : undefined
      const go = await askConfirm({
        title: '彻底删除「{title}」？',
        vars: { title: d?.title || translator('无标题') },
        body: '此操作不可恢复，云端那条记录也会一并删掉。',
        ok: '彻底删除'
      })
      if (!go) return
      let r: { ok: boolean }
      try {
        r = await cloudActionAnswer(window.api.purgeDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS)
      } catch (e) {
        if (trashAnswerScope.current.mayReport(from)) {
          setErr(translator('{reason}，这条还留在回收站里。', {
            reason: friendlyError(e, translator('彻底删除失败'), translator)
          }))
        }
        return
      }
      if (!r.ok) {
        if (trashAnswerScope.current.mayReport(from)) {
          setErr(translator('彻底删除失败：云端没有确认，这条还留在回收站里。'))
        }
        return
      }
      if (!trashAnswerScope.current.mayReport(from)) return
      setView((v) =>
        v.kind === 'trash' ? { ...v, docs: v.docs.filter((x) => x.id !== id) } : v
      )
      setPinned((p) => (p?.id === id ? null : p))
    })
  }

  const purgeAllTrashed = async () => {
    await actionGuard.run('清空回收站', async () => {
      const from = trashAnswerScope.current.read()
      const list = view.kind === 'trash' ? view.docs : []
      if (!list.length) return
      const go = await askConfirm({
        title: '清空回收站里的 {n} 条文献？',
        vars: { n: list.length },
        body: '会逐条彻底删除，云端记录一并删掉，不能恢复；当前筛选不影响清空范围。',
        ok: '清空回收站'
      })
      if (!go) return
      const gone = new Set<string>()
      const { ok: n, failed } = await runBatch(
        list,
        (d) => d.title || d.id,
        async (d) => {
          const r = await window.api.purgeDoc(d.id)
          if (!r.ok) throw new Error('the cloud refused to purge this document')
          gone.add(d.id)
        },
        (done, total) => batchProgress('正在清空回收站', done, total)
      )
      // Dozens of destructive calls may take minutes; the two view writes
      // belong to the same generation as the batch report below them.
      if (!trashAnswerScope.current.mayReport(from)) return
      setView((v) =>
        v.kind === 'trash' ? { ...v, docs: v.docs.filter((d) => !gone.has(d.id)) } : v
      )
      setPinned((p) => (p && gone.has(p.id) ? null : p))
      if (trashAnswerScope.current.mayReport(from)) reportBatch('已彻底删除', n, failed)
    })
  }
  const batchTrash = () => void trashDocs(selectedDocs).catch((e) =>
    setErr(friendlyError(e, translator('移入回收站失败'), translator))
  )
  /** Move `list` to the trash.  Shared by the batch bar and the row menu. */
  const trashDocs = async (list: Doc[]) => {
    if (!list.length) return
    const go = await askConfirm({
      title: '把 {n} 条文献移入回收站？',
      body: '{subject}会移入回收站，可以在回收站里恢复。',
      // `vars` is shared by title and body, so the subject travels as one
      // value built in the current language; the sentence stays a key.
      vars: {
        n: list.length,
        subject: list.length === 1
          ? translator('「{query}」', { query: list[0]?.title || translator('无标题') })
          : translator('选中的 {n} 条', { n: list.length })
      },
      ok: '移入回收站'
    })
    if (!go) return
    const { ok: n, failed, failedItems } = await runBatch(
      list,
      (d) => d.title || d.id,
      async (d) => {
        const r = await window.api.trashDoc(d.id)
        if (!r.ok) throw new Error('the cloud refused to trash this document')
      },
      (done, total) => batchProgress('正在移入回收站', done, total)
    )
    // Match by identity, not by title: two papers can share a title, and
    // deriving the successful ids from the failed names removed both.
    const failedIds = new Set(failedItems.map((d) => d.id))
    const goneIds = new Set(list.filter((d) => !failedIds.has(d.id)).map((d) => d.id))
    // only what actually left the library is taken out of it here; the rest
    // stay, which is the truthful outcome and the one that can be retried
    setLib((l) => libraryDocsAnswer(l, (docs) => filterDocumentAnswer(docs, (d) => goneIds.has(d.id))))
    setMulti([])
    setSelId(null)
    reportBatch('已移入回收站', n, failed)
    if (n) {
      const returning = list.filter((x) => goneIds.has(x.id))
      pushUndo(translator('删除 {n} 条', { n }), async () => {
        await restoreDocs(returning)
      }, returning.length)
    }
  }

  return {
    openTrash, restoringId, restoreTrashed, purgeTrashed, purgeAllTrashed, batchTrash,
    trashDocs
  }
}
