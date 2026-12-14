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

/** Hoisted so the object branch allocates nothing at all, not even a helper. */
const hasOwnProperty = (o: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, key)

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
  // A whole-table write gate calls this once per row, and a row's rects and
  // pos arrays call it once per box. Filtering each side's key list on both
  // objects allocated two temporary arrays per object — thousands of
  // short-lived arrays for a table that was deliberately compared without
  // allocating the JSON string. Counting and walking own keys in place keeps
  // the same answer for the same shapes with no intermediate list.
  const hasOwn = hasOwnProperty
  let leftCount = 0
  for (const key in left) if (hasOwn(left, key) && left[key] !== undefined) leftCount++
  let rightCount = 0
  for (const key in right) if (hasOwn(right, key) && right[key] !== undefined) rightCount++
  if (leftCount !== rightCount) return false
  for (const key in left) {
    if (!hasOwn(left, key) || left[key] === undefined) continue
    if (!hasOwn(right, key)) return false
    if (!equal(left[key], right[key], depth - 1)) return false
  }
  return true
}
