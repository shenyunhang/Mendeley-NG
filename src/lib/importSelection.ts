/**
 * The two bulk answers the import preview can give its checkbox column.
 *
 * A BibTeX file can hold thousands of entries and the pane deliberately draws
 * only one window of them. Every non-duplicate is preselected, so importing
 * just two papers used to mean unticking rows one by one through every page.
 * `全选` and `取消选择` make the two extremes one press each; the per-row
 * checkbox remains the only way to change one entry.
 *
 * `全选` keeps the same rule as the initial selection: a row already judged a
 * duplicate stays unticked, and one whose document has landed is disabled in
 * the row component, so it must not be silently queued for a second write.
 * The returned array is in index order, which is the order the bounded import
 * pool consumes and the order the "only the failures stay selected" answer
 * relies on.
 *
 * Pure: no React, no IPC, no clock.
 */
export function allImportable(
  length: number,
  skip: ReadonlySet<number>,
  imported: ReadonlySet<number>
): number[] {
  const out: number[] = []
  for (let i = 0; i < length; i++) {
    if (!skip.has(i) && !imported.has(i)) out.push(i)
  }
  return out
}

/** A press that changes nothing must not hand the row list a new selection. */
export function sameImportSelection(
  a: readonly number[],
  b: readonly number[]
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
