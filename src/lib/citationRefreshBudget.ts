import {
  BATCH_ITEM_TIMEOUT_MS,
  CITATION_REFRESH_MAX_TIMEOUT_MS,
  CITATION_REFRESH_MIN_TIMEOUT_MS
} from './timing'
import { CITATION_REFRESH_LANES } from '../../shared/citationRefreshPlan'

/**
 * A ceiling for the last long invoke that had none.
 *
 * A full-library citation-count refresh has its own three-lane pool, one
 * ceiling per paper, a bounded target list, a progress stream and a stop
 * channel. But the invoke the press awaits had no clock: every other bounded
 * run releases its busy flag from a `finally` attached to a promise that can
 * settle, while a lost `refreshCitationCounts` channel kept
 * `citationRefreshActive`, the disabled 更多 entry and the progress bar for
 * the rest of the session, with no failure line and no retry.
 *
 * A fixed short ceiling would be worse, because a real pass over thousands of
 * papers legitimately takes a long time. The budget follows the same work the
 * main process was given: one allowance per wave of the three-lane pool, a
 * floor as long as a full manual sync, and an absolute cap so even the
 * largest permitted plan has a definite end. On that ceiling the caller asks
 * the main process to stop, so the one in-flight slot is retired too.
 *
 * Pure: no clock, no IPC, no Electron.
 */
export function citationRefreshBudgetMs(documents: number): number {
  const n = Number.isFinite(documents) ? Math.max(0, Math.floor(documents)) : 0
  const waves = Math.ceil(n / CITATION_REFRESH_LANES)
  return Math.min(
    CITATION_REFRESH_MAX_TIMEOUT_MS,
    Math.max(CITATION_REFRESH_MIN_TIMEOUT_MS, waves * BATCH_ITEM_TIMEOUT_MS)
  )
}
