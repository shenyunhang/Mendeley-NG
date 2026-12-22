/**
 * When a finished import offers the way back to the list.
 *
 * A successful batch is the one result that used to have no next step: the
 * papers were already in the library, but the pane still showed only a grey
 * 「已导入 N 条」 line and the reader had to find 关闭 in the pane head and
 * then go looking for the new rows. A stopped, failed or empty run is not a
 * success — those already have a retry, a stop notice or the list itself —
 * so the exit belongs only to a clean run that actually created something.
 *
 * Pure: no state, no clock, no renderer.
 */
export interface ImportRunDone {
  n: number
  failed: number
  stopped: boolean
}

export function importDoneAllowsBackToList(done: ImportRunDone | null): boolean {
  return !!done && done.n > 0 && done.failed === 0 && !done.stopped
}
