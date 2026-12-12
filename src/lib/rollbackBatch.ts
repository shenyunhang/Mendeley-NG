/**
 * How an undo that touches several papers reports what it actually did.
 *
 * Undoing a batch delete or an unfinished merge used to be a serial `for`
 * loop of cloud restores. A hundred papers meant a hundred round trips end
 * to end, no progress line while the toolbar said 「撤销中…」, and a failure
 * was only the last error line written by the last paper — the ninety-nine
 * before it were invisible, so a partial undo looked exactly like a clean
 * one. The loop now goes through the same bounded pool as every other batch;
 * these are the sentences the pool's answer has to be turned into.
 *
 * Free of React and of the dictionary so the Node-only suite can check the
 * wording keys and counts without mounting a component. A whole sentence
 * stays one key: joining a translated verb to Chinese quantifiers gives a
 * string that is not a key in either language.
 */
export interface RollbackSummary {
  key: string
  vars: Record<string, string | number>
  clean: boolean
}

/** The progress line uses the same key whether the undo was a delete or a
 *  merge: what the reader is waiting for is papers coming back. */
export const RESTORE_PROGRESS = '正在恢复文献'

/** The reason a paper did not come back belongs on the banner that stays,
 *  with the actionable part first and the raw detail out of the sentence. */
export const ROLLBACK_REASON_LINE = '{reason}，可到回收站里手动恢复。'

export const ROLLBACK_CLEAN = '已恢复 {n} 条'
export const ROLLBACK_PARTIAL = '已恢复 {n} 条，{m} 条没成功'
export const ROLLBACK_FAILED_LINE = '恢复时有 {m} 条没成功（其余 {n} 条已生效）：'

export function rollbackSummary(ok: number, failed: number): RollbackSummary {
  const clean = failed === 0
  return {
    clean,
    key: clean ? ROLLBACK_CLEAN : ROLLBACK_PARTIAL,
    vars: clean ? { n: ok } : { n: ok, m: failed }
  }
}

/** Both callers must say the same thing about a partial run. Keeping the
 *  banner's count in the same place as the flash line stops one of them from
 *  quietly using the number of attempted papers instead of the number that
 *  actually came back. */
export function rollbackFailedVars(ok: number, failed: number): Record<string, number> {
  return { n: ok, m: failed }
}
