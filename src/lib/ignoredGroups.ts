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

/**
 * "Restore" means forgetting exactly the decision whose ids are these ids.
 *
 * The duplicate pane already answers classification with the sorted-key set
 * above. Restoring a dismissed group had kept its own copy of the identity
 * rule, with a different separator, and re-sorted every saved decision on
 * every press. Sharing the key makes the two screens unable to disagree
 * about what a decision is, and the length check keeps the common case from
 * sorting anything at all.
 */
export function withoutIgnoredGroup<T extends readonly string[]>(
  ignored: readonly T[],
  ids: readonly string[]
): T[] {
  const key = ignoredGroupKey(ids)
  const out: T[] = []
  for (const group of ignored) {
    if (group.length === ids.length && ignoredGroupKey(group) === key) continue
    out.push(group)
  }
  return out
}
