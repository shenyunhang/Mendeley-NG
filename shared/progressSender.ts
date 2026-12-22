/**
 * The sending half of a long run's progress ceiling.
 *
 * The renderer already owns one publisher per long-running channel: it is
 * the state write that has to be capped, because a fresh answer object
 * repaints the whole window. But a suppressed beat has still crossed the
 * process boundary. `sync:status` is emitted once per API page and
 * `ft:progress` once every 300 ms for minutes, so a six-minute build paid
 * for more than a thousand structured clones and subscription callbacks
 * that the receiving-end publisher then threw away.
 *
 * The two halves must not drift: the sender uses the *same* predicate the
 * receiver uses, so a beat that would have reached React is never dropped
 * and a beat the receiver would have dropped never leaves the main process.
 * A sender remembers only the beats it let through; statuses written
 * through another door can be handed to `accept`, and a new run calls
 * `reset`. Phase changes, terminal answers, restarts and backwards counts
 * are the predicate's business, not this module's.
 *
 * Not every channel belongs here. `refs:progress` deliberately still sends
 * every beat because the renderer's stall heartbeat has to see each one;
 * gating that sender would starve the very clock that protects the run.
 *
 * Pure: no Electron, no React, no clock.
 */

export interface ProgressSender<T> {
  /** Answers once, and only remembers a beat it allowed through. */
  shouldSend: (next: T) => boolean
  /** A status that reached the window through another door is the baseline. */
  accept: (next: T) => void
  /** A new run, or a new window, starts with nothing to compare against. */
  reset: () => void
}

export function createProgressSender<T>(
  shouldPublish: (previous: T | null, next: T) => boolean
): ProgressSender<T> {
  let last: T | null = null
  return {
    shouldSend: (next) => {
      if (!shouldPublish(last, next)) return false
      last = next
      return true
    },
    accept: (next) => { last = next },
    reset: () => { last = null }
  }
}
