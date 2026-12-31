import { reportFailure, FAILURE } from '../../../shared/failures'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { runBatch } from '../batch'
import { succeededIds } from '../batchOutcome'
import { FOLDER_NOOP_MESSAGE_VISIBLE_MS, IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { cloudActionAnswer } from '../actionAnswer'
import { createFolderPressEpoch } from '../folderAnswer'
import { libraryDocsAnswer, mapDocumentSetAnswer } from '../../../shared/documentAnswers'
import { addFolderId, removeFolderId } from '../../../shared/folderMembership'
import { applyFolderAnswer, libraryWithFolderAnswer } from '../../../shared/folderPatchAnswer'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useSearchControls } from './useSearchControls'
import type { useCatalog } from './useCatalog'
import type { useRowNavigation } from './useRowNavigation'

export function useFolderActions(
  { translator, actionGuard, askConfirm }: ReturnType<typeof useWindowSession>,
  { setLib, setFolders, folders }: ReturnType<typeof useLibrary>,
  { flashBatch, batchProgress, reportBatch, pushUndo }: ReturnType<typeof useBatchFeedback>,
  { setFolderId, setActiveSearch, folderId }: ReturnType<typeof useSearchControls>,
  { docs, tree }: ReturnType<typeof useCatalog>,
  { selectedDocs }: ReturnType<typeof useRowNavigation>
) {
  const [renameReq, setRenameReq] = useState<{ id: string; n: number } | null>(null)

  const folderPressEpoch = useRef(createFolderPressEpoch())

  const applyFolderBatch = async (list: Doc[], folderId: string, op: 'add' | 'remove') => {
    const inside = (d: Doc) => (d.folder_uuids ?? []).includes(folderId)
    const todo = list.filter((d) => (op === 'add' ? !inside(d) : inside(d)))
    if (!todo.length) {
      flashBatch(
        translator(op === 'add' ? '这些文献已经在这个文件夹里' : '这些文献不在这个文件夹里'),
        FOLDER_NOOP_MESSAGE_VISIBLE_MS
      )
      return
    }
    const verb = op === 'add' ? '加入' : '移出'
    const { ok: n, failed, failedItems } = await runBatch(
      todo,
      (d) => d.title || d.id,
      async (d) => {
        if (op === 'add') await window.api.addToFolder(folderId, d.id)
        else await window.api.removeFromFolder(folderId, d.id)
      },
      (done, total) => batchProgress(verb === '加入' ? '正在加入文件夹' : '正在移出文件夹', done, total)
    )
    const moved = succeededIds(todo, failedItems)
    // A whole-library folder batch can touch thousands of rows. Membership
    // tests against an array made both this map and its undo quadratic.
    const movedSet = new Set(moved)
    setLib((l) =>
      libraryDocsAnswer(l, (docs) =>
        mapDocumentSetAnswer(docs, movedSet, (d) =>
          op === 'add' ? addFolderId(d, folderId) : removeFolderId(d, folderId)
        )
      )
    )
    reportBatch(op === 'add' ? '已加入文件夹' : '已移出文件夹', n, failed)
    if (n) {
      const undoLabel = translator('把 {n} 条{what}文件夹', {
        n,
        what: translator(verb === '加入' ? '加入' : '移出')
      })
      pushUndo(undoLabel, async () => {
        await runBatch(
          moved,
          (id) => id,
          async (id) => {
            try {
              if (op === 'add') await window.api.removeFromFolder(folderId, id)
              else await window.api.addToFolder(folderId, id)
            } catch (e) {
              if (op === 'add') reportFailure(FAILURE.undoFolderRemove, e)
              else reportFailure(FAILURE.undoFolderAdd, e)
              throw e
            }
          },
          () => {}
        )
        setLib((l) =>
          libraryDocsAnswer(l, (docs) =>
            mapDocumentSetAnswer(docs, movedSet, (d) =>
              op === 'add' ? removeFolderId(d, folderId) : addFolderId(d, folderId)
            )
          )
        )
      }, moved.length)
    }
  }

  const folderBatch = (list: Doc[], folderId: string, op: 'add' | 'remove') =>
    actionGuard.run(op === 'add' ? '加入文件夹' : '移出文件夹', () =>
      applyFolderBatch(list, folderId, op)
    )
  const batchFolder = (folderId: string) =>
    folderBatch(
      selectedDocs,
      folderId,
      'add'
    )

  const folderBatchRef = useRef(folderBatch)
  folderBatchRef.current = folderBatch
  const selectFolder = useCallback((id: string | null) => {
    setFolderId(id)
    setActiveSearch(null)
  }, [])

  const docsLive = useRef(docs)
  docsLive.current = docs
  const dropOnFolder = useCallback((fid: string, ids: string[]) => {
    const droppedIds = new Set(ids)
    void folderBatchRef.current(docsLive.current.filter((d) => droppedIds.has(d.id)), fid, 'add')
  }, [])

  const renameFolder = useCallback((fid: string, name: string) =>
    void actionGuard.run('重命名文件夹', async () => {
      const f = await cloudActionAnswer(window.api.patchFolder(fid, { name }), IPC_CLOUD_ACTION_TIMEOUT_MS)
      setFolders((fs) => applyFolderAnswer(fs, f))
      setLib((l) => libraryWithFolderAnswer(l, f))
    }), [])
  const deleteFolder = useCallback(async (fid: string) => {
    const f = folders.find((x) => x.id === fid)
    const kids = (tree.subtree.get(fid) ?? [fid]).length - 1
    const go = await askConfirm({
      title: kids
        ? '删除文件夹「{name}」及其 {n} 个子文件夹？'
        : '删除文件夹「{name}」？',
      vars: { name: f?.name ?? '', n: kids },
      body: '其中的文献不会被删除，只是不再属于这个文件夹。',
      ok: '删除文件夹'
    })
    if (!go) return
    void actionGuard.run('删除文件夹', async () => {
      await cloudActionAnswer(window.api.deleteFolder(fid), IPC_CLOUD_ACTION_TIMEOUT_MS)
      const gone = new Set(tree.subtree.get(fid) ?? [fid])
      setFolders((fs) => fs.filter((x) => !gone.has(x.id)))
      setLib((l) => (l ? { ...l, folders: l.folders.filter((x) => !gone.has(x.id)) } : l))
      setFolderId((cur) => (cur && gone.has(cur) ? null : cur))
    })
  }, [folders, tree, askConfirm])
  const moveFolder = useCallback((fid: string, parentId: string | null) =>
    void actionGuard.run('移动文件夹', async () => {
      const f = await cloudActionAnswer(window.api.patchFolder(fid, { parent_id: parentId }), IPC_CLOUD_ACTION_TIMEOUT_MS)
      setFolders((fs) => applyFolderAnswer(fs, f))
      setLib((l) => libraryWithFolderAnswer(l, f))
    }), [])

  const currentFolder = useMemo(
    () => (folderId ? folders.find((f) => f.id === folderId) ?? null : null),
    [folders, folderId]
  )
  const batchUnfolder = () => {
    if (!currentFolder) return
    void folderBatch(
      selectedDocs,
      currentFolder.id,
      'remove'
    )
  }

  return {
    setRenameReq, renameReq, folderPressEpoch, folderBatch, batchFolder, selectFolder,
    dropOnFolder, renameFolder, deleteFolder, moveFolder, currentFolder, batchUnfolder
  }
}
