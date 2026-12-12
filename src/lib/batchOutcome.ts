/**
 * Which rows of a partially failed batch really landed.
 *
 * `runBatch` answers with two shapes for the same event: `failed`, the names
 * for a message, and `failedItems`, the very objects that were asked for.
 * An action that then needs an identity — which ids to move out of local
 * state, which rows to register as undoable, how large the inverse batch is —
 * must read the second one. Titles repeat in a real catalogue, so a set of
 * failed names drops every successful namesake along with the failed row:
 * the screen keeps showing a paper the cloud actually changed, and the undo
 * silently loses it. The opposite error is just as common: registering the
 * whole selection as undoable after `reportBatch` already said "N failed"
 * sends one PATCH per row that never changed, and reports failures for them.
 *
 * The rule is deliberately small so the two call sites share one answer and
 * a test can prove the names-based version is wrong on duplicate titles.
 */

/** Ids of the rows that succeeded, in the order they were asked for. */
export function succeededIds<T extends { id: string }>(
  items: readonly T[],
  failedItems: readonly T[]
): string[] {
  return succeededRows(items, failedItems).map((d) => d.id)
}

/** The successful rows themselves, in the order they were asked for. */
export function succeededRows<T extends { id: string }>(
  items: readonly T[],
  failedItems: readonly T[]
): T[] {
  if (!failedItems.length) return [...items]
  const failed = new Set(failedItems.map((d) => d.id))
  return items.filter((d) => !failed.has(d.id))
}
