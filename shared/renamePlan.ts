/**
 * The shape of a template rename that both processes can agree on.
 *
 * Before this rule existed, `pdf:rename`'s stat pass was a silent black box:
 * it walked every local PDF on four lanes with no progress event, no stop
 * target and no ceiling on the invoke that held the confirmation path open.
 * On a library-sized directory the reader pressed "改名", saw nothing at all
 * for as long as the disk took, and the only button on screen belonged to the
 * step that had not started yet. The apply pass had a stop and a bar; the
 * pass that decided whether to show the confirmation had neither.
 *
 * Two numbers keep the progress honest without turning the stat pool into an
 * event storm: at most `RENAME_PROGRESS_STEPS` pushes for a whole run, and a
 * shared event-loop yield every few attempted stats. The renderer's ceiling
 * follows the work in the same way as the library export's does, so a slow
 * disk is not mistaken for a lost channel while a lost channel still has a
 * definite end. Pure rule, no Electron and no React.
 */
import { progressEvery, shouldPublishProgress } from './progressSteps'

/** Both pools use this many workers; the budget below counts waves of it. */
export const RENAME_CHECK_LANES = 4

/** One `setImmediate` per this many attempted stats, shared by the pool. */
export const RENAME_YIELD_EVERY = 16

/** Cap on progress pushes for a run of any size. */
export const RENAME_PROGRESS_STEPS = 64

/** One status-read's worth of room per wave of local stats. */
export const RENAME_PREVIEW_WAVE_MS = 8000

/** A tiny library's preview still has to survive a cold disk. */
export const RENAME_PREVIEW_MIN_TIMEOUT_MS = 30000

/** Even the largest permitted plan has a definite end. */
export const RENAME_PREVIEW_MAX_TIMEOUT_MS = 180000

/** A stat pass and a rename pass say which one they are, so the bar can use
 *  reader-facing words instead of showing a count with no subject. */
export interface RenameProgress {
  phase: 'check' | 'rename'
  done: number
  total: number
}

/** How many results between pushes. At most 64 pushes, and never zero.
 *  The step and the publication test are the same ones every other bounded
 *  batch uses; only the 64-step budget belongs to the rename pass, whose
 *  stat pool is much cheaper per row than a cloud call. */
export function renameProgressEvery(total: number): number {
  return progressEvery(total, RENAME_PROGRESS_STEPS)
}

/** The last push always lands, so the bar cannot retire on a stale count. */
export function shouldReportRenameProgress(done: number, total: number, every: number): boolean {
  return shouldPublishProgress(done, total, every)
}

/** Ceiling for one `pdf:rename` invoke. `rows` is the number of papers it
 *  walks, which the renderer knows from the library it already holds; the
 *  stat pass does one IO per row and the apply pass does two. Non-finite or
 *  negative input is an empty plan, not Infinity. */
export function renameBudgetMs(rows: number, ioPerRow = 1): number {
  const n = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : 0
  const per = Number.isFinite(ioPerRow) ? Math.max(1, ioPerRow) : 1
  const waves = Math.ceil((n * per) / RENAME_CHECK_LANES)
  return Math.min(
    RENAME_PREVIEW_MAX_TIMEOUT_MS,
    Math.max(RENAME_PREVIEW_MIN_TIMEOUT_MS, waves * RENAME_PREVIEW_WAVE_MS)
  )
}
