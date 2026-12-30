/**
 * One F2 request, one answer — even when the folder list arrives later.
 *
 * App keeps `renameReq` as a monotonic counter rather than a plain id: F2
 * twice in a row has to be two requests, and the state is never cleared after
 * it is consumed. `FolderTree` therefore needs both `folders` in its effect
 * dependencies (a press made before the list arrived must still be answered)
 * and a way to know that the current press has already opened the box.
 *
 * Without that second half, every folder answer, sync, create or delete
 * changes the `folders` identity, the effect runs again on the stale request
 * and `setEditing` reopens the box the reader just closed with Escape or a
 * blur — overwriting the draft they were typing with the old name.
 *
 * Only a strictly newer sequence is an answer: the counter is owned by App
 * and is monotonic, so a lower or malformed value is a stale request, not a
 * reason to reopen the box. The caller advances its remembered number only
 * after it actually found the folder and drew the row, so the early-exit
 * arms keep the "answer it when the list catches up" behaviour.
 *
 * Pure: no React, no DOM, no IPC, no clock.
 */
export interface RenameRequestSequence {
  id: string
  n: number
}

export function shouldAnswerRenameRequest(
  answered: number,
  request: RenameRequestSequence | null | undefined
): boolean {
  if (!request) return false
  if (!Number.isSafeInteger(request.n)) return false
  return request.n > answered
}
