/**
 * The rules that turn a cloud answer into the list a sync proposes to write.
 *
 * They used to sit inline in `pull`, between the network calls and the
 * three-way reconcile, so the only way to check them was to read the pull or
 * run a smoke test against a real library. They are pure: the file existence
 * check is injected, nothing here reads a disk, opens a window or calls the
 * network. The reconcile itself stays in libraryReconcile.ts.
 */

import { normalizedLaneLimit } from './workQueueCeiling'

type Identified = { id: string }

/**
 * Full pull: the cloud answer is authoritative and the old cache is dropped.
 * Incremental: the cache is the corpus and `changed` only updates the rows it
 * names, so a paper that was not modified since the watermark survives.
 */
export function mergeChangedIntoCache<T extends Identified>(
  previous: T[],
  changed: T[],
  incremental: boolean
): T[] {
  if (!incremental) return changed
  const byId = new Map(previous.map((d) => [d.id, d]))
  for (const d of changed) byId.set(d.id, d)
  return [...byId.values()]
}

/**
 * Mendeley occasionally omits `folder_uuids` from an incremental change.
 * Losing a folder membership is far worse than redundantly keeping one, so a
 * known value restores that **omitted** field.
 *
 * An explicit empty array means the opposite: the paper really was moved out
 * of its last folder. Restoring it there used to make mergeDocFields see
 * "the cloud did not change this field", and the pull advanced its watermark
 * anyway — the deletion intent was lost for good. Only ever called on an
 * incremental pull: a full pull is authoritative.
 *
 * The incoming rows are updated before the proposed working list is built;
 * any copies used for PDF matching must include these restored memberships.
 */
export function keepKnownFolderMemberships<
  T extends Identified & { folder_uuids?: string[] }
>(previous: T[], changed: T[]): void {
  const known = new Map(previous.map((d) => [d.id, d.folder_uuids]))
  for (const d of changed) {
    if (d.folder_uuids === undefined) {
      const value = known.get(d.id)
      // A known empty list is restored too: the whole point is that an
      // omission says nothing, so the shape of the row must not change
      // between increments. The explicit [] is left alone.
      if (value !== undefined) d.folder_uuids = [...value]
    }
  }
}

/**
 * A cloud row has no idea where the PDF was saved on this machine. Keep the
 * resolved path across a resync when the file is still there, so an
 * incremental pull does not turn a paper that opens offline into one that
 * needs a download. Rows that already name a path keep their own answer.
 */
export function keepLocalPdfPaths<
  T extends Identified & { localPdf?: string | null }
>(previous: T[], docs: T[], exists: (path: string) => boolean): void {
  const oldById = new Map(previous.map((d) => [d.id, d]))
  for (const d of docs) {
    const old = oldById.get(d.id)
    if (old && !d.localPdf && old.localPdf && exists(old.localPdf)) {
      d.localPdf = old.localPdf
    }
  }
}

/** Distinct paths the existence question has to be asked about, using the
 *  same condition `keepLocalPdfPaths` applies its answer to. Two papers can
 *  point at one file; asking twice costs a disk round trip for nothing. */
export function localPdfPathsToCheck<
  T extends Identified & { localPdf?: string | null }
>(previous: T[], docs: T[]): string[] {
  const oldById = new Map(previous.map((d) => [d.id, d.localPdf]))
  const paths = new Set<string>()
  for (const d of docs) {
    const old = oldById.get(d.id)
    if (!d.localPdf && old) paths.add(old)
  }
  return [...paths]
}

/** A run of already-resolved `exists` answers is still a run of microtasks:
 *  without a macrotask they all finish before any queued IPC, progress event
 *  or config write can get through. The rename and export pools use the same
 *  rhythm, so one sync on a warm cache cannot stall the main process. */
export const LOCAL_PDF_YIELD_EVERY = 16

/**
 * The same rule with the disk question asked off the main thread.
 *
 * A pull can have hundreds of papers whose cached PDF path no longer matches
 * a file name in the folder. `fs.existsSync` on every one of them used to
 * stall the main process for seconds on a cold disk. The questions are now
 * asked by an injected async check through a small bounded pool, and the
 * answer is applied by the one synchronous rule above.
 */
export async function keepLocalPdfPathsAsync<
  T extends Identified & { localPdf?: string | null }
>(
  previous: T[],
  docs: T[],
  exists: (path: string) => Promise<boolean>,
  lanes = 8
): Promise<void> {
  const paths = localPdfPathsToCheck(previous, docs)
  if (!paths.length) return
  const alive = new Set<string>()
  let cursor = 0
  let checked = 0
  /** One macrotask shared by every lane. If each lane yielded on its own,
   *  the other lanes would keep claiming paths in the same microtask drain
   *  and the whole batch would finish before the event loop got a turn. */
  let gate: Promise<void> | null = null
  // `lanes` is a public parameter used as an Array.from length. NaN makes
  // that length 0, so no check ever runs and every old path is reported as
  // missing; a finite-but-absurd value would open one promise per path. The
  // two network lane pools already clamp their active width to the same rule,
  // so this local `exists` pool answers an injected value identically.
  const width = Math.min(normalizedLaneLimit(lanes), paths.length)
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (cursor < paths.length) {
        if (gate) {
          await gate
          continue
        }
        const p = paths[cursor++]
        try {
          if (await exists(p)) alive.add(p)
        } catch {
          /* a path the OS refuses to stat counts as a missing file */
        }
        // Yield on checks, not on hits: a folder where every path is gone
        // must let the event loop through just as much as a healthy one.
        if (++checked % LOCAL_PDF_YIELD_EVERY === 0) {
          gate = new Promise<void>((resolve) =>
            setImmediate(() => {
              gate = null
              resolve()
            })
          )
        }
      }
    })
  )
  keepLocalPdfPaths(previous, docs, (p) => alive.has(p))
}
