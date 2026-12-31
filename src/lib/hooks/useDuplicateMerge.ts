import { useRef } from 'react'
import type { Doc } from '../../../shared/types'
import { fieldOf, mergeMissingFields } from '../mergeFields'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { failureDetail, friendlyError } from '../actionFailure'
import { raceWithTimeout } from '../ipcTimeout'
import { applyMergeDupesAnswer } from '../mergeAnswer'
import { parallelInOrder } from '../parallelInOrder'
import type { DupeGroup } from '../dupes'
import { MERGE_TRASH_LANES, mergeTrashOutcome, type TrashVerdict } from '../mergeTrash'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useRestoreActions } from './useRestoreActions'

export function useDuplicateMerge(
  { askConfirm, translator, setView, setErr }: ReturnType<typeof useWindowSession>,
  { setLib }: ReturnType<typeof useLibrary>,
  { pushUndo }: ReturnType<typeof useBatchFeedback>,
  { revertFields, restoreDocs }: ReturnType<typeof useRestoreActions>
) {
  const mergeDupesLive = useRef<(g: DupeGroup, keeper: Doc) => Promise<void>>(async () => {})
  mergeDupesLive.current = async (g, keeper) => {
    const others = g.docs.filter((d) => d.id !== keeper.id)
    const go = await askConfirm({
      title: '合并这 {n} 条？',
      body: '留下的那条是「{title}」，它的空字段会用其余几条补上。\n其余 {others} 条会移入回收站，可以在回收站里恢复。',
      vars: {
        n: g.docs.length,
        title: keeper.title || translator('无标题'),
        others: others.length
      },
      ok: '合并'
    })
    if (!go) return
    // fill only what the keeper is missing, so merging never
    // overwrites a good field with a worse one
    const patch = mergeMissingFields(keeper, others)
    const hadPatch = Object.keys(patch).length > 0
    // remember what the keeper looked like, so undoing the merge can
    // put it back rather than only resurrecting the losers
    const prev: Record<string, unknown> = {}
    for (const f of Object.keys(patch)) prev[f] = fieldOf(keeper, f)
    const trashed: Doc[] = []
    let patched = false
    const rollback = () => async () => {
      if (patched) await revertFields(keeper.id, prev)
      await restoreDocs(trashed)
      setView((v) => (v.kind === 'dupes' ? { ...v, groups: [...v.groups, g] } : v))
    }
    const failWithUndo = (line: string, reason?: unknown) => {
      if (reason !== undefined) console.warn('[mendeley-ng] merge:', failureDetail(reason))
      setErr(line)
      if (patched || trashed.length) pushUndo(
        translator('撤销未完成的合并'),
        rollback(),
        trashed.length,
        patched ? Object.keys(prev).length : 0
      )
    }
    let answer: Doc | null = null
    try {
      if (hadPatch) {
        answer = await raceWithTimeout(
          window.api.patchDoc(keeper.id, patch),
          IPC_CLOUD_ACTION_TIMEOUT_MS
        )
      }
      patched = hadPatch
      const verdicts = await parallelInOrder<Doc, TrashVerdict>(
        others,
        MERGE_TRASH_LANES,
        async (o) => {
          try {
            return await raceWithTimeout(
              window.api.trashDoc(o.id),
              IPC_CLOUD_ACTION_TIMEOUT_MS
            )
          } catch (e) {
            return { ok: false, reason: e }
          }
        }
      )
      const outcome = mergeTrashOutcome(others, verdicts)
      // Every paper that actually landed, even after a failure.
      trashed.push(...outcome.trashed)
      if (outcome.failedVerdict) {
        const reason = outcome.failedVerdict.reason
        if (reason !== undefined) {
          failWithUndo(translator('合并没能完成：{reason}已改动的部分可以撤销。', {
            reason: friendlyError(reason, translator('合并'), translator)
          }), reason)
        } else {
          failWithUndo(translator('合并没能完成：「{title}」没有被移入回收站。已改动的部分可以撤销。', {
            title: outcome.failedDoc?.title || translator('无标题')
          }))
        }
        return
      }
    } catch (e) {
      failWithUndo(translator('合并没能完成：{reason}已改动的部分可以撤销。', {
        reason: friendlyError(e, translator('合并'), translator)
      }), e)
      return
    }
    const gone = new Set(others.map((o) => o.id))
    setLib((l) => {
      if (!l) return l
      const docs = applyMergeDupesAnswer(l.docs, gone, answer)
      return docs === l.docs ? l : { ...l, docs }
    })
    setView((v) =>
      v.kind === 'dupes' ? { ...v, groups: v.groups.filter((x) => x.key !== g.key) } : v
    )
    pushUndo(
      translator('合并 {n} 条', { n: others.length }),
      rollback(),
      trashed.length,
      patched ? Object.keys(prev).length : 0
    )
  }

  return { mergeDupesLive }
}
