/**
 * Whether two JSON-shaped values would write the same bytes.
 *
 * Three write gates need this answer without building the string they are
 * trying to avoid: the queued library draft, the queued annotation chain and
 * the cloud PATCH handler. All three hold flat JSON rows whose only nested
 * values are arrays of small objects (authors, identifiers, rects, pos), so
 * a bounded structural comparison is enough. The depth limit is a safety
 * valve: an unexpectedly deep or exotic shape answers "changed" and takes
 * the old, always-write path instead of silently skipping a real edit.
 *
 * A key whose value is `undefined` is absent from `JSON.stringify`'s answer,
 * so it is absent here too. The comparison is by value, not by reference:
 * two freshly spread rows with identical fields are the same row on disk.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

export function sameJsonValue(a: unknown, b: unknown, maxDepth = 4): boolean {
  return equal(a, b, maxDepth)
}

function equal(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true
  if (depth <= 0 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!equal(a[i], b[i], depth - 1)) return false
    }
    return true
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined)
  const leftKeys = keys(left)
  const rightKeys = keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!equal(left[key], right[key], depth - 1)) return false
  }
  return true
}
