/**
 * One ceiling for the whole download pool.
 *
 * Every file in `batchDownload` already has its own `raceWithTimeout`, and
 * three lanes share the queue. Bounding one step is not bounding the run:
 * with a 5.5-minute per-file ceiling, a library of six thousand missing PDFs
 * has a natural ceiling of about eight days, all of it holding the global
 * action gate and every other `actionGuard.run` answer. A run whose channel
 * keeps answering just before that per-file ceiling never shows a failure at
 * all, so neither the stop button nor a retry message has anything to say.
 *
 * The budget follows the number of waves the queue actually needs, with one
 * whole file's ceiling as the floor and an absolute cap for a run that would
 * otherwise outlive the session. The clock lives in `createActionDeadline`:
 * `check()` stops new work and `race()` releases the caller at the same
 * instant, with an ASCII `timeout` marker so the failure line tells the
 * reader to check the connection rather than to try again later.
 *
 * Pure: no Electron, no clock, no state.
 */
export const DOWNLOAD_RUN_MAX_MS = 30 * 60 * 1000

export function downloadRunBudgetMs(items: number, lanes: number, itemMs: number): number {
  const unit = Number.isFinite(itemMs) && itemMs > 0 ? itemMs : 0
  const count = Number.isFinite(items) ? Math.max(0, items) : 0
  const width = Number.isFinite(lanes) ? Math.max(1, lanes) : 1
  const waves = Math.ceil(count / width)
  const natural = Math.max(unit, waves * unit)
  return Math.max(unit, Math.min(DOWNLOAD_RUN_MAX_MS, natural))
}
