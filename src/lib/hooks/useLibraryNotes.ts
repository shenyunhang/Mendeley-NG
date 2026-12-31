import { ignoreFailure, reportFailure, FAILURE } from '../../../shared/failures'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { DocumentNotes } from '../documentNotes'
import type { Annotation } from '../../../shared/types'
import { translate } from '../i18n'
import { ANNOTATION_REFRESH_DEBOUNCE_MS, IPC_CLOUD_ACTION_TIMEOUT_MS } from '../timing'
import { failureDetail, friendlyError } from '../actionFailure'
import { boundedCloudFollowUp } from '../cloudFollowUp'
import { readAnnotationTable } from '../annotationRead'
import { createAnnotationAnswerEpoch } from '../annotationAnswer'
import { createNotesPaneSnapshot, notesPaneAnswer } from '../notesPaneAnswer'
import { editAnnotations } from '../editAnnotations'
import { replaceScopedRows } from '../scopedAnnotationAnswer'
import { clampText } from '../textClamp'
import type { useWindowSession } from './useWindowSession'

const NOTES_UNSAVED = '文献 {id} 的笔记未保存。草稿仍在本窗口，可在该文献的详情中重试。'

export function useLibraryNotes(
  { translator, translatorRef: notesTranslator, setErr, viewRef, setView, askConfirm }: ReturnType<typeof useWindowSession>
) {
  const [notes] = useState(() => new DocumentNotes(window.api, (id, saved) => {
    const message = notesTranslator.current(NOTES_UNSAVED, { id })
    setErr((current) => {
      if (!saved) return message
      const shown = [translate('zh', NOTES_UNSAVED, { id }), translate('en', NOTES_UNSAVED, { id })]
      return typeof current === 'string' && shown.includes(current) ? null : current
    })
  }))
  const noteMap = useSyncExternalStore(notes.subscribe, notes.savedNotes)
  const loadNotes = useCallback(() => {
    void notes.load().catch((e) => ignoreFailure(FAILURE.notesOptional, e))
  }, [notes])
  /** 磁盘上的笔记可能被另一个窗口或用户在外部改动，窗口重新获得焦点时
   *  重读已落盘快照；正在编辑、待写和写失败的草稿不会被覆盖。 */
  const reloadNotes = useCallback(() => {
    void notes.reload().catch((e) => ignoreFailure(FAILURE.notesOptional, e))
  }, [notes])

  const [anns, setAnns] = useState<Annotation[]>([])
  const annRefreshTimer = useRef<number | null>(null)

  const annEpoch = useRef(createAnnotationAnswerEpoch())
  /** The rows the newest read published, outside React's commit order: an
   *  older read that opens the notes pane must not hand it a stale table. */
  const annsLive = useRef(createNotesPaneSnapshot<Annotation>([]))
  const refreshAnns = useCallback(() => {
    // A burst of writes is one answer, not one read per mark. The signal
    // carries no rows so a coalesced read always sees the newest table.
    if (annRefreshTimer.current !== null) return
    annRefreshTimer.current = window.setTimeout(() => {
      annRefreshTimer.current = null
      const mine = annEpoch.current.claim()
      void readAnnotationTable()
        .then((a) => { if (annEpoch.current.isCurrent(mine)) setAnns(annsLive.current.publish(a ?? [])) })
        .catch((e) => ignoreFailure(FAILURE.annotationCacheOptional, e))
    }, ANNOTATION_REFRESH_DEBOUNCE_MS)
  }, [])
  /** One delete at a time: saveAnnotations rewrites the whole table, so an
   *  overlapping delete would put the row the first one removed back. */
  const [deletingAnn, setDeletingAnn] = useState(false)
  /** A ref, not just state: two presses in the same frame share the render's
   *  closure, and the confirm queue would let the second one through. */
  const deletingAnnRef = useRef(false)
  useEffect(() => {
    loadNotes()
    const mine = annEpoch.current.claim()
    readAnnotationTable()
      .then((a) => { if (annEpoch.current.isCurrent(mine)) setAnns(annsLive.current.publish(a ?? [])) })
      .catch((e) => ignoreFailure(FAILURE.annotationCacheOptional, e))
    const onFocus = () => reloadNotes()
    window.addEventListener('focus', onFocus)
    const offAnns = window.api.onAnnotationsChanged(refreshAnns)
    return () => {
      annEpoch.current.invalidate()
      if (annRefreshTimer.current !== null) {
        window.clearTimeout(annRefreshTimer.current)
        annRefreshTimer.current = null
      }
      window.removeEventListener('focus', onFocus)
      offAnns()
    }
  }, [loadNotes, reloadNotes, refreshAnns])

  const openNotes = async () => {
    const from = viewRef.current.read()
    const mine = annEpoch.current.claim()
    try {
      const all = await readAnnotationTable()
      if (!viewRef.current.still(from)) return
      const pane = notesPaneAnswer(
        annEpoch.current.isCurrent(mine), all, annsLive.current.read()
      )
      if (pane.maySetAnns) setAnns(annsLive.current.publish(pane.rows))
      setView({ kind: 'annotations', anns: pane.rows })
    } catch (e) {
      // A late failure belongs to the view that asked, not to whichever one
      // the reader moved on to while the annotation table was being read.
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] open annotations:', failureDetail(e))
      setErr(friendlyError(e, translator('打开全部标注失败'), translator))
    }
  }
  const deleteAnnotation = async (mark: Annotation) => {
    if (deletingAnnRef.current) return
    const from = viewRef.current.read()
    const go = await askConfirm({
      title: '删除这条标注？',
      body: mark.text
        ? '「{text}」\n\n不可恢复，云端那条也会一并删掉。'
        : '不可恢复，云端那条也会一并删掉。',
      vars: {
        text: clampText(mark.text ?? '', 60)
      },
      ok: '删除标注'
    })
    if (!go) return
    // The confirmation itself is asynchronous, so the gate has to be taken
    // after it rather than at the top of the press.
    if (deletingAnnRef.current) return
    deletingAnnRef.current = true
    setDeletingAnn(true)
    try {
      const answer = await editAnnotations({ kind: 'remove', docId: mark.docId, id: mark.id })
      const rows = answer.rows
      if (viewRef.current.still(from)) {
        setView((v) => (v.kind === 'annotations'
          ? { ...v, anns: replaceScopedRows(v.anns, mark.docId, rows) }
          : v))
      }
      // The change signal refreshes the export menu's copy on its own clock;
      // asking for it here as well keeps a coalesced read from being missed.
      refreshAnns()
      const remoteId = answer.removed?.remoteId
      if (remoteId) {
        await boundedCloudFollowUp(
          () => window.api.deleteRemoteAnnotation(remoteId),
          {
            timeoutMs: IPC_CLOUD_ACTION_TIMEOUT_MS,
            onFailure: (e) => reportFailure(FAILURE.cloudHighlightRemoval, e)
          }
        )
      }
    } catch (e) {
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] delete annotation:', failureDetail(e))
      setErr(friendlyError(e, translator('删除标注失败'), translator))
      const mine = annEpoch.current.claim()
      void readAnnotationTable()
        .then((fresh) => {
          if (!annEpoch.current.isCurrent(mine)) return
          setAnns(annsLive.current.publish(fresh))
          setView((v) => (v.kind === 'annotations' ? { ...v, anns: fresh } : v))
        })
        .catch((e2) => ignoreFailure(FAILURE.annotationCacheOptional, e2))
    } finally {
      deletingAnnRef.current = false
      setDeletingAnn(false)
    }
  }

  return { notes, noteMap, reloadNotes, anns, deletingAnn, openNotes, deleteAnnotation }
}
