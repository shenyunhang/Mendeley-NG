/** A canvas backing store's two dimensions. */
export interface BitmapSize {
  width: number
  height: number
}

/**
 * A byte ceiling for the neighbour bitmaps on top of the six-entry LRU.
 *
 * `PrefetchCache` used to count canvases only. A canvas is not a fixed-size
 * thing: `MAX_SCALE = 6` and a high device pixel ratio turn one letter page
 * into roughly seventy million device pixels, about 279 MB of RGBA, and six
 * of those are close to 1.6 GB in the renderer. The window has no memory
 * metric of its own, so this is a rule about the two numbers a canvas does
 * have, not an attempt to measure V8's heap.
 *
 * Two decisions, both pure: an entry bigger than the whole budget is never
 * cached (but its canvas still goes to whoever joined the warm flight, so a
 * page turn paints instead of going blank), and a cache whose entries add up
 * to more than the budget drops least-recently-used entries first. Generic
 * values with no cost function keep the old entry-count-only behaviour, so
 * the ordering rules stay testable in a process with no document.
 */

/** Four channels of one byte per device pixel. */
export const BITMAP_BYTES_PER_PIXEL = 4

/** Ceiling for the whole neighbour-bitmap cache, not for one canvas. */
export const BITMAP_CACHE_MAX_BYTES = 256 * 1024 * 1024

/** Cost of one RGBA canvas. Non-finite or empty sizes are untracked (0). */
export function bitmapBytes(size: BitmapSize): number {
  const { width, height } = size
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0
  return Math.floor(width) * Math.floor(height) * BITMAP_BYTES_PER_PIXEL
}

/**
 * Whether a finished bitmap may enter the cache at all. A single canvas that
 * costs more than the budget cannot be made to fit by evicting its neighbours;
 * caching it would immediately evict itself and stamp the table twice.
 * An untracked cost (0), a missing budget (0) and a negative or NaN cost all
 * mean "this value has no byte rule", and keep the old behaviour.
 */
export function bitmapCacheDecision(
  cost: number,
  maxBytes: number
): 'cache' | 'skip' {
  if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    return 'cache'
  }
  return cost > maxBytes ? 'skip' : 'cache'
}

/**
 * How many least-recently-used entries have to go for `used` to fit. The
 * caller walks insertion order; a pure count keeps the cache and the tests
 * on the same rule. Unbudgeted caches never drop for bytes.
 */
export function bitmapBudgetDropCount(
  costs: readonly number[],
  used: number,
  maxBytes: number
): number {
  if (maxBytes <= 0 || used <= maxBytes) return 0
  let left = used
  let dropped = 0
  for (const c of costs) {
    if (left <= maxBytes) break
    left -= c
    dropped += 1
  }
  return dropped
}
