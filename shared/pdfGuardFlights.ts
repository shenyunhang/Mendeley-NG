/**
 * One rebuild of an identity-keyed answer per snapshot.
 *
 * `mendeley://pdf` asks for the normalised set of every `localPdf` path on
 * every range request. `loadLibrarySnapshotAsync()` already coalesces the
 * cold *parse* with one in-flight promise, and `identityCacheHit()` makes the
 * normal case free. But the moment the snapshot object changes, pdf.js wakes
 * several range requests on the same tick: they all receive the same `lib`,
 * all miss the identity cache and each one used to walk thousands of paths
 * through `path.resolve` on the main process before answering the first byte.
 *
 * Keying the in-flight build by the snapshot's identity shares that walk the
 * same way the parse is shared. There is deliberately no answer cache and no
 * TTL here: by the time the flight settles, `identityCacheHit()` has the
 * answer, and a newer snapshot is a different key that must build again.
 * A failed build releases the flight so the next request can retry.
 *
 * Pure: no Electron, no filesystem, no clock. The caller owns the snapshot
 * identity, the trust boundary and the cache refill.
 */

interface IdentityFlight<A> {
  lib: unknown
  promise: Promise<A>
}

export interface IdentityAnswerFlights<A> {
  /** The in-flight build for this exact snapshot, or a fresh one. */
  answer: (lib: unknown, build: () => A | Promise<A>) => Promise<A>
  /** Whether a build is currently in flight. */
  pending: () => number
}

export function createIdentityAnswerFlights<A>(): IdentityAnswerFlights<A> {
  let held: IdentityFlight<A> | null = null
  return {
    answer: (lib, build) => {
      if (held && held.lib === lib) return held.promise
      // An async wrapper turns a synchronous throw into a rejection without
      // losing the identity key, so `release` is the only cleanup path.
      const promise = (async () => build())()
      const flight: IdentityFlight<A> = { lib, promise }
      held = flight
      const release = () => {
        if (held === flight) held = null
      }
      // `then` with both branches, not `finally`: a refused build must not
      // leave an unhandled rejection on a derived promise.
      void promise.then(release, release)
      return promise
    },
    pending: () => (held ? 1 : 0)
  }
}
