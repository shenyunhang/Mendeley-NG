/**
 * A ceiling for the one export that can copy thousands of PDFs.
 *
 * `export:leave` answers with a progress event every fifty copies, a stop
 * channel with its own ceiling, and a bounded failure sample. The main
 * invoke itself had none: a lost channel left `leaveBusy` held for the rest
 * of the session, the menu item disabled and the stop button without a run
 * to stop. A fixed short ceiling would be worse, because a real library
 * export legitimately takes minutes; a ceiling with no cap would be a
 * promise that never really ends.
 *
 * The budget follows the work: one wave of copies per allowance, a floor
 * equal to a full manual sync, and an absolute cap so even the largest
 * permitted plan has a definite end. It is a pure rule so both the shape and
 * the wiring can be tested without an Electron window.
 */
import {
  EXPORT_LEAVE_MAX_TIMEOUT_MS,
  EXPORT_LEAVE_MIN_TIMEOUT_MS,
  EXPORT_LEAVE_WAVE_TIMEOUT_MS
} from './timing'

/** The main process copies PDFs in batches of this many. Shared so the
 *  renderer's clock and the worker batches cannot drift apart. */
export const LEAVE_COPY_LANES = 4

export function exportLeaveBudgetMs(copies: number): number {
  const n = Number.isFinite(copies) ? Math.max(0, Math.floor(copies)) : 0
  const waves = Math.ceil(n / LEAVE_COPY_LANES)
  return Math.min(
    EXPORT_LEAVE_MAX_TIMEOUT_MS,
    Math.max(EXPORT_LEAVE_MIN_TIMEOUT_MS, waves * EXPORT_LEAVE_WAVE_TIMEOUT_MS)
  )
}
