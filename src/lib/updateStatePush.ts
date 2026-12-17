import type { UpdateState } from '../../shared/types'

/**
 * How often a background download is allowed to repaint the whole window.
 *
 * `download-progress` sends an integer percent for every chunk electron-updater
 * receives. Each one reaches `setUpd` in App: the whole tree, the setup menu's
 * memo in `Toolbar`, five memoised status lines and their translations run
 * again for 「正在后台下载 0.1.146 37%」 → 「… 38%」. A reader cannot act on
 * a percentage change of one, so the ceiling belongs at the receiving end,
 * as it does for `sync:status`, `refs:progress` and `ft:progress`.
 *
 * Everything but the number is published as before. A phase change carries
 * the question that ends in 「重启安装」, and `downloaded` must never be
 * quantised away because it sets the deferral answer and the retirement
 * timer. Version, running version, message and the deferral flag are answers
 * in their own right. Within `downloading` the first percent, a restarted
 * download and the final 100 always land; the rest cross a five-point step.
 *
 * The publisher remembers only the state that actually reached React, so a
 * suppressed push cannot shift the next boundary, and `reset()` runs when
 * the idle timer takes the status line away.
 *
 * Pure: no React, no IPC, no clock.
 */

export const UPDATE_PERCENT_STEP = 5

function percent(value: number | null | undefined): number {
  if (!Number.isFinite(value)) return -1
  return Math.min(100, Math.max(0, Math.floor(value as number)))
}

/** Whether `next` says something the reader has not already been shown. */
export function updateStateShouldPublish(
  previous: UpdateState | null,
  next: UpdateState,
  step: number = UPDATE_PERCENT_STEP
): boolean {
  if (previous === null) return true
  if (previous.phase !== next.phase) return true
  if ((previous.version ?? '') !== (next.version ?? '')) return true
  if ((previous.current ?? '') !== (next.current ?? '')) return true
  if ((previous.message ?? '') !== (next.message ?? '')) return true
  if ((previous.deferred ?? false) !== (next.deferred ?? false)) return true
  if (next.phase !== 'downloading') return true
  // A beat with no number cannot say more than the number on screen.
  if (!Number.isFinite(next.percent)) return false
  const before = percent(previous.percent)
  const after = percent(next.percent)
  if (before < 0 || after < before || after >= 100) return true
  if (after === before) return false
  const boundary = Number.isFinite(step) && step > 0 ? Math.max(1, Math.floor(step)) : 1
  return Math.floor(after / boundary) > Math.floor(before / boundary)
}

export interface UpdateStatePublisher {
  shouldPublish: (next: UpdateState) => boolean
  reset: () => void
}

export function createUpdateStatePublisher(): UpdateStatePublisher {
  let last: UpdateState | null = null
  return {
    shouldPublish: (next) => {
      if (!updateStateShouldPublish(last, next)) return false
      last = next
      return true
    },
    reset: () => { last = null }
  }
}
