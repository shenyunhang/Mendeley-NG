/**
 * One in-flight answer per pasted identifier, and no answer cache at all.
 *
 * `meta:resolve` does the Crossref / arXiv / catalogue chain for a DOI, an
 * arXiv id or a title pasted into the add-by-identifier pane. It had no
 * coalescing door: a second press, a double-click, or "retry this row" while
 * the first chain was still running started a second complete copy of the
 * same anonymous Crossref requests. The renderer's wait ceiling only stops
 * waiting; it cannot cancel the fetch behind an `invoke` that already left.
 *
 * The key is the exact value plus whether a bearer token was available. The
 * catalogue takes the token and Crossref is the anonymous fallback, so the
 * two answers are not interchangeable; a key without the credential state
 * would let an anonymous answer poison an authorised one. The value stays
 * verbatim because a title is case sensitive and two different pastes must
 * never share a flight. `isWithinLength` bounds the value before this door.
 *
 * There is deliberately no LRU here. `resolveIdentifier` answers an empty
 * array when a source refuses, the token is missing or the network is down,
 * and `[]` is the retryable "nothing found" answer as well. Caching it would
 * freeze the first offline paste's verdict for the rest of the session and
 * take the reader's retry away. Coalescing in-flight work is the whole
 * ceiling: once a promise settles, the next press asks the network again.
 * A rejected lookup is removed from the flight map by the shared rule, so a
 * failure is retryable too.
 *
 * Pure: no Electron, no network, no clock.
 */
import { createLookupFlights, LOOKUP_FLIGHT_LANES, type LookupFlights } from './lookupFlights'

/** The identifier pane shares the three-lane pool with the catalogue and the
 *  metadata lookup, rather than opening a fourth set of sockets. */
export const RESOLVE_FLIGHT_LANES = LOOKUP_FLIGHT_LANES

/** Zero answers held: an empty result is a state of the network, not a fact
 *  about the identifier. */
export const RESOLVE_ANSWER_CACHE_LIMIT = 0

export function resolveAnswerKey(value: string, hasBearer: boolean): string {
  return JSON.stringify([value, hasBearer ? 'auth' : 'anon'])
}

export function createResolveFlights<T>(): LookupFlights<T> {
  return createLookupFlights<T>(RESOLVE_FLIGHT_LANES, RESOLVE_ANSWER_CACHE_LIMIT)
}
