/**
 * The "these are two different papers" decisions are sets, not lists.
 *
 * A dismissed duplicate group is remembered as the ids it held. Order does
 * not matter and neither does the reason the papers were grouped, so the
 * stable identity of a decision is its sorted ids. Building that identity
 * once per group and once per saved decision turns the duplicate browser's
 * classification from groups × dismissals comparisons into two set lookups
 * per group; with thousands of same-title groups and a few hundred dismissed
 * pairs the old rule copied and sorted arrays hundreds of thousands of times
 * just to open the pane.
 */

/** Must stay the same separator as `samePapers` used, so saved decisions
 *  keep meaning exactly what they meant before the index existed. */
export function ignoredGroupKey(ids: readonly string[]): string {
  return [...ids].sort().join('\0')
}

export function ignoredGroupKeys(
  ignored: readonly (readonly string[])[]
): Set<string> {
  const keys = new Set<string>()
  for (const ids of ignored) keys.add(ignoredGroupKey(ids))
  return keys
}
