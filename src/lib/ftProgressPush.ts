import type { FtStatus } from '../../shared/types'
import { progressEvery } from '../../shared/progressSteps'

/**
 * How often an index build is allowed to repaint the whole window.
 *
 * `fulltext.ts` throttles `ft:progress` to one beat every 300 ms, but a build
 * over a few thousand PDFs runs for minutes: three beats a second, each a
 * fresh `FtStatus` whose `done`, `indexed`, `bytes` and `current` all moved.
 * `sameFtStatus` is right to call that a new shape, so `publishFtStat` in
 * `useFullText` writes it into App and the entire five-thousand-line tree
 * renders for a number on a bar. `sync:status` and `refs:progress` already
 * have a ceiling at the receiving end; this is the same answer for the one
 * channel that still had none.
 *
 * The ceiling belongs here rather than in the main process because the beat
 * also owns three things the reader cannot lose: the command epoch, the
 * `building` edge that re-runs a search which came back empty, and the final
 * idle status that retires the bar. Every beat still reaches those; only the
 * state write is gated. A publisher remembers the last status that actually
 * reached React, including statuses arriving through the command answers,
 * the startup polls and Settings, so a suppressed beat cannot shift the next
 * boundary.
 *
 * Pure: no React, no IPC, no clock.
 */

/** Twenty steps over the run, the same budget `refsProgressShouldRender` uses. */
export const FT_PROGRESS_STEPS = 20

/** A status with no known total still gets a ceiling instead of every beat. */
export const FT_PROGRESS_FALLBACK_STEP = 25

const or = <T>(value: T | null | undefined, fallback: T): T =>
  value === null || value === undefined ? fallback : value

function count(value: number | null | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0
}

function sameSkippedSample(
  a: FtStatus['skipped'], b: FtStatus['skipped']
): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i].name !== right[i].name || left[i].why !== right[i].why) return false
  }
  return true
}

/**
 * A change to anything the interface reads as an answer, rather than as a
 * moving bar. `current` is deliberately absent: it is the file being read,
 * no pane renders it, and it changes on almost every beat. `done`, `indexed`
 * and `bytes` are the bar's three counters and travel together.
 */
export function ftProgressAnswerChanged(a: FtStatus, b: FtStatus): boolean {
  return (
    a.building !== b.building ||
    count(a.total) !== count(b.total) ||
    count(a.pages) !== count(b.pages) ||
    count(a.skippedTotal) !== count(b.skippedTotal) ||
    count(a.voidedPages) !== count(b.voidedPages) ||
    or(a.reader, null) !== or(b.reader, null) ||
    or(a.legacy, false) !== or(b.legacy, false) ||
    or(a.voided, null) !== or(b.voided, null) ||
    !sameSkippedSample(a.skipped, b.skipped)
  )
}

/** How many papers between two bar updates. */
export function ftProgressEvery(
  total: number, steps: number = FT_PROGRESS_STEPS
): number {
  const n = count(total)
  return n > 0 ? progressEvery(n, steps) : FT_PROGRESS_FALLBACK_STEP
}

/** Whether `next` says something the bar has not already shown. */
export function ftProgressShouldPublish(
  previous: FtStatus | null,
  next: FtStatus,
  steps: number = FT_PROGRESS_STEPS
): boolean {
  if (previous === null) return true
  if (ftProgressAnswerChanged(previous, next)) return true
  // An idle status is the answer that retires the bar, and the first beat of
  // a new run is the answer that puts it up. Neither can be quantised.
  if (!next.building || !previous.building) return true
  // A beat with no count cannot say anything a real count has not said.
  if (!Number.isFinite(next.done)) return false
  const before = count(previous.done)
  const after = count(next.done)
  if (after === before) return false
  // A restarted run and the first positive count change the sentence, not
  // just the number; an incremental index may be shorter than one step.
  if (before === 0 || after < before) return true
  const total = count(next.total)
  const every = ftProgressEvery(total, steps)
  if (total > 0 && after >= total) return true
  return Math.floor(after / every) > Math.floor(before / every)
}

export interface FtProgressPublisher {
  /** Answers once, and only remembers a status it allowed through. */
  shouldPublish: (next: FtStatus) => boolean
  /** A status that reached React through another door is the new baseline. */
  accept: (next: FtStatus) => void
  /** A new subscription starts with no earlier status to compare against. */
  reset: () => void
}

export function createFtProgressPublisher(): FtProgressPublisher {
  let last: FtStatus | null = null
  return {
    shouldPublish: (next) => {
      if (!ftProgressShouldPublish(last, next)) return false
      last = next
      return true
    },
    accept: (next) => { last = next },
    reset: () => { last = null }
  }
}
