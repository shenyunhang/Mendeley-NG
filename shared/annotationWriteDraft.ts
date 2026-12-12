/**
 * Did a queued annotation transform actually change the table?
 *
 * `annotations.json` holds every highlight of every paper. The quiet
 * start-up pass asks the cloud about one paper at a time and, for each
 * answer, calls `applyMergedAnnotations` at the head of the write chain.
 * In the steady state the answer is "these marks are already in step":
 * the merge still builds a fresh array of fresh row objects, so the chain
 * stringified the whole table, wrote `<file>.queue.tmp`, renamed it,
 * dropped the read cache and broadcast `annotations:changed` once per
 * paper. Two thousand annotated papers on a five-megabyte table meant
 * gigabytes of disk writes and two thousand renderer refreshes on an
 * otherwise quiet launch.
 *
 * The rule has to compare values, not references. Both mutators used by
 * the start-up pass spread rows they did not intend to change, so identity
 * alone would still call a no-op a write. Rows are flat JSON objects whose
 * only nested values are the `rects` and `pos` arrays of plain objects;
 * the recursion is bounded so an unexpected shape is answered as "changed"
 * and takes the old, safe path instead of silently skipping a real edit.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

/** Depth of a row's known shape: row -> rects/pos array -> box -> number. */
const MAX_COMPARE_DEPTH = 4

function sameValue(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true
  if (depth <= 0 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i], depth - 1)) return false
    }
    return true
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  // A key whose value is undefined is absent from JSON.stringify's answer,
  // so it is absent when deciding whether the file needs a new answer too.
  const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined)
  const leftKeys = keys(left)
  const rightKeys = keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!sameValue(left[key], right[key], depth - 1)) return false
  }
  return true
}

/**
 * Same answer as `JSON.stringify(before) !== JSON.stringify(next)` for the
 * shapes the annotation table can hold, without allocating that string.
 * A different length, a different row order, an added or removed key and
 * a changed nested coordinate all count as a write.
 */
export function annotationTableChanged(
  before: readonly unknown[],
  next: readonly unknown[]
): boolean {
  if (before === next) return false
  if (before.length !== next.length) return true
  for (let i = 0; i < before.length; i++) {
    if (!sameValue(before[i], next[i], MAX_COMPARE_DEPTH)) return true
  }
  return false
}
