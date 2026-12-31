import { useCallback } from 'react'
import type { Doc } from '../../../shared/types'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { failureDetail, friendlyError } from '../actionFailure'
import { raceWithTimeout } from '../ipcTimeout'
import { selectionAnswer } from '../selectionScope'
import { applyDetailsAnswer } from '../../../shared/detailsAnswer'
import { filterDocumentAnswer, libraryDocsAnswer, mapDocumentAnswer } from '../../../shared/documentAnswers'
import { addFolderId, removeFolderId } from '../../../shared/folderMembership'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useCatalog } from './useCatalog'
import type { useFolderActions } from './useFolderActions'

export function useDocumentActions(
  { setSelId, pinned }: ReturnType<typeof useSelection>,
  { translator, selScope, askConfirm, setErr }: ReturnType<typeof useWindowSession>,
  { setLib }: ReturnType<typeof useLibrary>,
  { selected }: ReturnType<typeof useCatalog>,
  { folderPressEpoch }: ReturnType<typeof useFolderActions>
) {
  const detailsSaved = useCallback(
    (d: Doc) =>
      setLib((l) => {
        if (!l) return l
        const docs = applyDetailsAnswer(l.docs, d)
        return docs === l.docs ? l : { ...l, docs }
      }),
    [setLib]
  )
  const detailsTrash = useCallback(async () => {
    if (!selected) return
    const id = selected.id
    const title = selected.title || translator('无标题')
    const at = selScope.current.epoch()
    const answerFor = () =>
      selectionAnswer(id, at, selScope.current.current(), selScope.current.epoch())
    const go = await askConfirm({
      title: '把这条文献移入回收站？',
      body: '「{title}」会移入回收站，可以在回收站里恢复。',
      vars: { title },
      ok: '移入回收站'
    })
    if (!go) return
    try {
      const r = await raceWithTimeout(
        window.api.trashDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!r.ok) {
        setErr(answerFor().mentionThis
          ? translator('移入回收站失败：云端没有确认，这条还在库里。')
          : translator('移入回收站失败：云端没有确认，「{title}」可能还在库里。', { title }))
        return
      }
    } catch (e) {
      const reason = friendlyError(e, translator('移入回收站失败'), translator)
      setErr(answerFor().mentionThis
        ? translator('{reason}，这条还在库里。', { reason })
        : reason)
      return
    }
    setLib((l) => libraryDocsAnswer(l, (docs) => filterDocumentAnswer(docs, (x) => x.id === id)))
    if (answerFor().clearSelection) setSelId(null)
  }, [askConfirm, selected, setErr, setLib, setSelId, translator])
  const detailsToggleFolder = useCallback(
    async (fid: string, has: boolean) => {
      if (!selected) return
      const id = selected.id
      const at = selScope.current.epoch()
      const press = folderPressEpoch.current.claim(id, fid)
      try {
        if (has) await window.api.removeFromFolder(fid, id)
        else await window.api.addToFolder(fid, id)
      } catch (e) {
        if (selectionAnswer(id, at, selScope.current.current(), selScope.current.epoch()).mentionThis) {
          setErr(friendlyError(e, translator('修改文件夹归属失败'), translator))
        }
        return
      }
      if (!folderPressEpoch.current.isCurrent(id, fid, press)) return
      setLib((l) =>
        libraryDocsAnswer(l, (docs) =>
          mapDocumentAnswer(docs, id, (x) =>
            has ? removeFolderId(x, fid) : addFolderId(x, fid)
          )
        )
      )
    },
    [selected, setErr, setLib, translator]
  )

  const pinnedSelected = !!pinned && !!selected && selected.id === pinned.id
  /** Starred / read / tags.  These are per-user flags rather than metadata,
   *  so they are patched straight away instead of waiting for a save button. */
  const setFlags = useCallback(async (d: Doc, patch: Partial<Doc>) => {
    const updated = await raceWithTimeout(
      window.api.patchDoc(d.id, patch as Record<string, unknown>),
      IPC_CLOUD_ACTION_TIMEOUT_MS
    )
    setLib((l) => {
      if (!l) return l
      const docs = applyDetailsAnswer(l.docs, updated)
      return docs === l.docs ? l : { ...l, docs }
    })
  }, [])
  const toggleStar = useCallback((d: Doc) => {
    setFlags(d, { starred: !d.starred }).catch((e) => {
      console.warn('[mendeley-ng] toggle star:', failureDetail(e))
      setErr(friendlyError(e, translator('改星标失败'), translator))
    })
  }, [setFlags, translator])

  return {
    detailsSaved, detailsTrash, detailsToggleFolder, pinnedSelected, setFlags, toggleStar
  }
}
