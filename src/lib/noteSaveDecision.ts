/**
 * Whether a note draft is already the text that was saved.
 *
 * `notes.edit()` runs on every keystroke, so typing one character and
 * deleting it again leaves a draft whose text equals the saved snapshot;
 * losing focus then called `notes:set`, started a bounded-write timer and
 * made the main process read the whole notes file before `tableEntryChanged`
 * answered `SKIP_JSON_WRITE`. The main-process door is still needed because a
 * second window can replay the same value, but the renderer can answer the
 * much more common case without crossing the process boundary at all.
 *
 * A draft that previously failed keeps its retry: the disk may have landed
 * the write while the answer was lost, and the visible 「笔记未保存，重试」
 * button is the reader's way out of that state. Only an ordinary draft whose
 * trimmed text equals the trimmed saved text is a no-change answer.
 *
 * Pure: no IPC, no clock, no React.
 */
export function noteSaveIsNoChange(
  saved: string,
  draftText: string,
  failed: boolean
): boolean {
  return !failed && saved.trim() === draftText.trim()
}
