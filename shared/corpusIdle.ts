/**
 * An idle clock for the one resident full-text corpus string.
 *
 * `fulltext.dat` is read whole on the first query and kept until a build or a
 * page-budget change voids it. On the measured library that is 728 MB of V8
 * heap held for the lifetime of the window, even when the user has not
 * searched for an hour. There is no byte budget for a single string, so the
 * only safe release is to drop the whole answer after a named period of no
 * use and read it again on the next query.
 *
 * The host owns exactly one timer; this rule owns only the decision. `touch`
 * is called both when the cache answers and when an async read fills it, so
 * an active search pushes the deadline forward rather than losing its corpus
 * mid-walk. A build or an in-flight read still owns the generation the reader
 * captured, so neither may be interrupted by an eviction.
 *
 * Pure: the clock is injected, nothing here knows Electron, Node or pdf.js.
 */

import { normalizedInjectedRoom } from './workQueueCeiling'

/** Ten minutes of no corpus use. Long enough that a reading session with
 *  occasional searches never pays a second 367 MB read, short enough that
 *  the heap is back before the window has been idle for a coffee break. */
export const CORPUS_IDLE_MS = 10 * 60 * 1000

/** The decision behind `expired`, split out so the grid can be tested without
 *  a fake clock moving under the factory. */
export function corpusIdleShouldEvict(
  armed: boolean,
  lastUse: number,
  now: number,
  idleMs: number,
  busy: boolean,
  inFlight: boolean
): boolean {
  return armed && !busy && !inFlight && now - lastUse >= idleMs
}

export function createCorpusIdle(now: () => number, idleMs = CORPUS_IDLE_MS) {
  // `idleMs` is an injected duration that decides whether a 728 MB resident
  // string is ever dropped. A finite-but-absurd value (or a bad config read)
  // would silently disable the only eviction door. Normalise it once with the
  // same rule every other injected room uses; the pure decision stays pure.
  const budget = normalizedInjectedRoom(idleMs, CORPUS_IDLE_MS, CORPUS_IDLE_MS)
  let lastUse = 0
  let armed = false
  return {
    /** The corpus was read or filled just now. The returned delay is the one
     *  the host arms its single timer with, so a hit cannot leave an older
     *  timer in place. */
    touch(): number {
      armed = true
      lastUse = now()
      return budget
    },
    /** The one invalidation door, a build, or a repointed data directory. */
    retire(): void {
      armed = false
      lastUse = 0
    },
    expired(busy: boolean, inFlight: boolean): boolean {
      return corpusIdleShouldEvict(armed, lastUse, now(), budget, busy, inFlight)
    },
    idleMs: budget
  }
}
