/**
 * Resolve which of a template rename's target names may be claimed at all.
 *
 * The apply phase used to be one serial loop where `stat(to)` immediately
 * preceded `rename(from, to)`. That pairing was the only thing keeping two
 * papers that want the same file name from overwriting each other, and it
 * also made the answer depend on the order of the rows: if the paper sitting
 * on the wanted name had already been renamed away, the name looked free.
 *
 * Deciding the claims before any IO starts gives the same answer every time
 * and lets the renames run on a bounded pool. A target is refused when an
 * earlier row claimed it, or when it is still another paper's current name.
 * The latter also covers a chain such as A->B, B->C: A is left alone and B
 * can still move, which is what the old loop did when the rows came in that
 * order, without making the result depend on getting that order.
 *
 * Nothing here touches the filesystem. `normalize` is supplied by the caller
 * so the comparison uses the platform's own path rules.
 */
export type RenameClaim<T> = { doc: T; from: string; to: string }

export function claimRenameTargets<T>(
  plan: readonly RenameClaim<T>[],
  normalize: (p: string) => string
): { claims: RenameClaim<T>[]; skipped: number } {
  // Windows and macOS compare file names case-insensitively by default, so
  // two papers asking for "Smith.pdf" and "smith.pdf" are asking for one name.
  const key = (p: string) => normalize(p).toLowerCase()
  const occupied = new Set(plan.map((p) => key(p.from)))
  const claimed = new Set<string>()
  const claims: RenameClaim<T>[] = []
  let skipped = 0
  for (const p of plan) {
    const k = key(p.to)
    if (claimed.has(k) || occupied.has(k)) {
      skipped++
      continue
    }
    claimed.add(k)
    claims.push(p)
  }
  return { claims, skipped }
}
