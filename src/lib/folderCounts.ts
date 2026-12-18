/**
 * Folder badges are a number, not a reason to repaint the whole sidebar.
 *
 * `FolderTree` is memoised, but its `counts` prop used to be a fresh Map on
 * every `docs` identity change. A star toggle, a read flag, a folder batch or
 * a download flush replaces exactly one `Doc` object; the useMemo then walked
 * the whole library again and handed `memo(FolderTree)` a new Map with exactly
 * the same numbers, repainting the folder tree, the saved searches and every
 * pane boundary behind one click.
 *
 * Two things stop that without changing an answer:
 *  - a row-level WeakMap remembers one Doc's contribution, so a replaced row
 *    is recomputed and the other few thousand are looked up;
 *  - the finished rollup is compared entry by entry with the last one. An
 *    unchanged answer returns the *same Map object*, so React's memo holds.
 *
 * `folderCountReference` is the old useMemo body verbatim. Tests compare the
 * cached counter against it, so the two cannot drift on duplicate folder ids,
 * orphan folders, an empty library or a subtree list with repeats.
 *
 * Pure: no React, no Electron, no window.
 */

interface DocLike {
  folder_uuids?: readonly string[] | null
}

interface FolderLike {
  id: string
}

export interface FolderCountInput<T extends DocLike, F extends FolderLike> {
  docs: readonly T[]
  folders: readonly F[]
  /** `tree.subtree`: a folder id plus everything nested under it. */
  subtree: Map<string, string[]>
}

export interface FolderCountCounter {
  counts<T extends DocLike, F extends FolderLike>(
    input: FolderCountInput<T, F>
  ): Map<string, number>
}

/** The byte-for-byte reference walk the cached counter must agree with. */
export function folderCountReference<T extends DocLike, F extends FolderLike>(
  input: FolderCountInput<T, F>
): Map<string, number> {
  const m = new Map<string, number>()
  for (const d of input.docs) {
    for (const f of d.folder_uuids ?? []) m.set(f, (m.get(f) ?? 0) + 1)
  }
  const rolled = new Map<string, number>()
  for (const f of input.folders) {
    const ids = input.subtree.get(f.id) ?? [f.id]
    let n = 0
    for (const i of ids) n += m.get(i) ?? 0
    rolled.set(f.id, n)
  }
  return rolled
}

interface RowContribution {
  /** Identity of the membership array, not a copy of its contents. */
  ids: readonly string[] | null
  add: Map<string, number>
}

function contributionFor<T extends DocLike>(d: T, hit: RowContribution | undefined): RowContribution {
  const ids = d.folder_uuids ?? null
  if (hit && hit.ids === ids) return hit
  const add = new Map<string, number>()
  for (const f of ids ?? []) add.set(f, (add.get(f) ?? 0) + 1)
  return { ids, add }
}

function sameRollup(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  const bKeys = b.keys()
  for (const [key, value] of a) {
    // Map iteration order is insertion order. Folder order comes from the
    // sorted folder list, so an out-of-order answer is a different answer.
    if (bKeys.next().value !== key || b.get(key) !== value) return false
  }
  return true
}

export function createFolderCountCounter(): FolderCountCounter {
  const rows = new WeakMap<object, RowContribution>()
  let last: Map<string, number> | null = null
  return {
    counts<T extends DocLike, F extends FolderLike>(
      input: FolderCountInput<T, F>
    ): Map<string, number> {
      const m = new Map<string, number>()
      for (const d of input.docs) {
        const hit = contributionFor(d, rows.get(d))
        rows.set(d, hit)
        for (const [id, n] of hit.add) m.set(id, (m.get(id) ?? 0) + n)
      }
      const rolled = new Map<string, number>()
      for (const f of input.folders) {
        const ids = input.subtree.get(f.id) ?? [f.id]
        let n = 0
        for (const i of ids) n += m.get(i) ?? 0
        rolled.set(f.id, n)
      }
      if (last && sameRollup(last, rolled)) return last
      last = rolled
      return rolled
    }
  }
}
