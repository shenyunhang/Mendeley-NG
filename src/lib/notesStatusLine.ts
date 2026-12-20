import type { Translator } from './i18n'

/**
 * What to announce when the local-notes box changes state.
 *
 * A failed read swaps the textarea's placeholder for an error sentence and
 * makes a retry button appear; a failed save makes another button appear.
 * A placeholder is not an announcement, and neither is a button that shows
 * up without a live region, so a reader who is not watching that exact field
 * gets no signal that their notes were not read or not written. The buttons
 * stay outside the live region: the sentence is the whole announcement.
 *
 * Priority matches what the box shows: a read error disables the textarea,
 * so a pending save is not the thing to say first. Loading is last, and a
 * ready or idle box says nothing at all.
 */

export type NotesStatus = 'idle' | 'loading' | 'ready' | 'error'

export function notesStatusAnnouncement(
  status: NotesStatus,
  failed: boolean,
  t: Translator
): string {
  if (status === 'error') return t('笔记读取失败，未改动原文件')
  if (failed) return t('笔记未保存，重试')
  if (status === 'loading') return t('正在读取本地笔记…')
  return ''
}
