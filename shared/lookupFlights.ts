/**
 * One answer per key, a bounded number of concurrent lookups, and a small
 * LRU of answers.
 *
 * `meta:lookup` is fired every time a details pane opens or a row is
 * selected. It used to ask Crossref and arXiv three times and OpenAlex and
 * Semantic Scholar twice for every single press, so clicking through a
 * shortlist sent dozens of requests at the anonymous Crossref pool, and a
 * second press on the paper already being looked up started a second copy of
 * the same five requests. Each answer also wrote the whole citation-count
 * table and pushed a `citationCounts:changed` even when nothing changed.
 *
 * The key is the document id plus the three fields the lookup actually reads:
 * DOI, title and year. Crossref's title query filters by publication year and
 * drops candidates more than a year away, so editing only the year through
 * `doc:patch` used to keep serving the old year's candidate list. Any edit to
 * one of the three gets a different key, so no invalidation hook has to be
 * threaded into the write queue. Only the candidate list is cached: the
 * timestamp, the anonymous counts, the disk write and the push stay outside
 * the cached answer and run on every call that reaches it, because `fetchedAt`
 * takes part in the citation-count equality rule, the pane says when the
 * number was read, and a failed first write has to stay retryable.
 *
 * Excess distinct keys wait in a FIFO queue instead of starting more
 * requests; the renderer already owns a wait ceiling, and a bounded pool is
 * what keeps a fast reader from opening unbounded sockets. The FIFO has a
 * ceiling of its own (`shared/workQueueCeiling.ts`), so a burst cannot leave
 * an unbounded number of pending closures alive on a weak network. A refused
 * lookup is removed from both maps, and one turned away at the ceiling never
 * enters them, so the next press can retry rather than being stuck with a
 * rejected promise.
 *
 * Pure: no Electron, no network, no clock.
 */

import {
  DEFAULT_WORK_QUEUE_LIMIT,
  normalizedAnswerCacheLimit,
  normalizedLaneLimit,
  normalizedQueueLimit,
  queueAtCeiling,
  queueOverflowError
} from './workQueueCeiling'

/** Crossref's anonymous pool is rate limited; three lanes match the other
 *  catalogue pools in this app (`src/lib/catalogLanes.ts`). */
export const LOOKUP_FLIGHT_LANES = 3

/** Details panes are opened in short bursts. Twenty-four answers are enough
 *  for a whole shortlist without holding a candidate list per library row. */
export const LOOKUP_ANSWER_CACHE_LIMIT = 24

/** The LRU caps the *number* of answers, not the size of a key. `doc.title`
 *  comes from the local library table, where the cloud patch gate allows a
 *  256 KiB string field; without a ceiling that one title becomes a 256 KiB
 *  stringified key held by the 24-entry answer LRU, the 32-entry counts LRU
 *  and the in-flight map at the same time. Real titles and DOIs are far below
 *  this, so clamping only changes the identity of pathological rows. */
export const MAX_LOOKUP_KEY_FIELD = 512

/** The cached answer belongs to a document *as it read when it was looked
 *  up*. JSON keeps a title containing the separator from colliding with a
 *  different (doi, title) pair, and an edited DOI, title or year simply
 *  misses. The year is last so an existing two-field caller still gets a
 *  stable shape and only the answer identity changes. */
export function lookupAnswerKey(
  docId: string,
  doi?: string,
  title?: string,
  year?: number | null
): string {
  // A hand-edited library.json can hold a non-string `title` or `doi`; the
  // read-side shape check only guards the top-level arrays. Treat such a
  // field as absent instead of calling `.slice` on a number and rejecting
  // the whole metadata invoke with a native TypeError.
  const keyField = (v: unknown) => typeof v === 'string' ? v.slice(0, MAX_LOOKUP_KEY_FIELD) : ''
  // The same cap owns the id: `docs.ts` passes a cloud id off the library
  // row, and a hand-edited library.json can hold a 256 KiB field there too.
  // A year is a small integer (`isCrossrefYear` uses 1500..2100); anything
  // else becomes `null` in JSON.stringify or an unbounded stringified value
  // in the 24-entry answer LRU, the 32-entry counts LRU and the flights Map.
  const keyYear = typeof year === 'number' && Number.isFinite(year) ? year : ''
  return JSON.stringify([keyField(docId), keyField(doi), keyField(title), keyYear])
}

interface LookupJob<T> {
  key: string
  work: () => Promise<T>
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export interface LookupFlights<T> {
  /** The cached answer, a coalesced in-flight answer, or a queued lookup. */
  answer: (key: string, work: () => Promise<T>) => Promise<T>
  /** A cache read only. Hits become the most recently used answer. */
  cached: (key: string) => T | undefined
  /** How many lookups are currently talking to the network. */
  active: () => number
  /** How many distinct keys are waiting for a lane. */
  waiting: () => number
  /** How many answers are held. */
  size: () => number
}

export function createLookupFlights<T>(
  lanes: number = LOOKUP_FLIGHT_LANES,
  cacheLimit: number = LOOKUP_ANSWER_CACHE_LIMIT,
  queueLimit: number = DEFAULT_WORK_QUEUE_LIMIT
): LookupFlights<T> {
  // The same named lane ceiling as the download pool: `drain()` uses this
  // as its while-condition, so a finite-but-absurd injected value used to
  // remove the only limit on concurrent catalogue requests.
  const maxActive = normalizedLaneLimit(lanes)
  // The LRU is an allocation bound too, so it takes the same named ceiling as
  // the two pools rather than trusting an injected finite number.
  const limit = normalizedAnswerCacheLimit(cacheLimit, 0)
  const maxWaiting = normalizedQueueLimit(queueLimit)
  // Map iteration order is insertion order: delete-and-reinsert on a hit is
  // the whole LRU rule, with no timestamps or second index to maintain.
  const answers = new Map<string, T>()
  const flights = new Map<string, LookupJob<T>>()
  const queued: LookupJob<T>[] = []
  let active = 0

  const settle = (job: LookupJob<T>, value: T | unknown, ok: boolean) => {
    active--
    if (flights.get(job.key) === job) flights.delete(job.key)
    if (ok) job.resolve(value as T)
    else job.reject(value)
    drain()
  }

  const drain = () => {
    while (active < maxActive && queued.length) {
      const job = queued.shift()!
      active++
      let running: Promise<T>
      try {
        running = Promise.resolve(job.work())
      } catch (e) {
        running = Promise.reject(e)
      }
      // `then` with both branches, not `finally`: a refused lookup must not
      // leave an unhandled rejection on a derived promise.
      void running.then(
        (value) => {
          if (limit > 0) {
            answers.delete(job.key)
            answers.set(job.key, value)
            while (answers.size > limit) {
              const oldest = answers.keys().next()
              if (oldest.done) break
              answers.delete(oldest.value)
            }
          }
          settle(job, value, true)
        },
        (error) => settle(job, error, false)
      )
    }
  }

  return {
    answer: (key, work) => {
      const hit = answers.get(key)
      if (limit > 0 && hit !== undefined) {
        answers.delete(key)
        answers.set(key, hit)
        return Promise.resolve(hit)
      }
      const held = flights.get(key)
      if (held) return held.promise
      // Refuse before creating the job: neither `queued` nor `flights` learns
      // about this key, so the next press is a fresh lookup rather than a
      // replay of the same rejection.
      if (queueAtCeiling(queued.length, maxWaiting)) {
        return Promise.reject(queueOverflowError('lookup'))
      }
      let job!: LookupJob<T>
      const promise = new Promise<T>((resolve, reject) => {
        // The executor must not touch `promise`: it is still in its TDZ.
        job = { key, work, promise: undefined as unknown as Promise<T>, resolve, reject }
        queued.push(job)
      })
      job.promise = promise
      flights.set(key, job)
      drain()
      return promise
    },
    cached: (key) => {
      const hit = answers.get(key)
      if (hit === undefined) return undefined
      answers.delete(key)
      answers.set(key, hit)
      return hit
    },
    active: () => active,
    waiting: () => queued.length,
    size: () => answers.size
  }
}
