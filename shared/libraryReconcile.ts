/**
 * What a sync is allowed to write back to the local library.
 *
 * A pull can run for minutes. While it is talking to Mendeley the reader may
 * trash a paper, import a PDF, or edit a field — all of which write the same
 * `library.json` the pull is about to overwrite. The old sync wrote the
 * snapshot it had taken at the start straight back to disk, so a paper
 * trashed during a pull came back, and because an incremental merge keeps
 * everything already in the cache, it then stayed there until a full pull.
 *
 * This is a three-way decision rather than a "cloud wins" one:
 *  - `started` is the cache as it was when the pull began;
 *  - `proposed` is what the pull computed (full pull: the cloud's answer;
 *    incremental: the cache plus the changed documents);
 *  - `current` is the same file re-read immediately before writing.
 *
 * `trashedIds` comes from `GET /trash`. `/deleted_documents` is a 404, so
 * this is the only deletion channel the API has; checking it on every pull
 * is what makes an incremental sync able to remove something that a previous
 * race had already written back.
 *
 * Nothing here touches the disk, the network, Electron or React.
 */
import {
  MAX_CLOUD_BODY_ARRAY, MAX_CLOUD_BODY_KEYS, MAX_CLOUD_BODY_STRING, MAX_EXPORT_PATH_LENGTH
} from './ipcInputCaps'

interface SyncReconcile<T extends { id: string }> {
  started: T[]
  proposed: T[]
  current: T[] | null
  trashedIds: Set<string>
}

/**
 * A key-order-independent structural comparison, still cheap enough for a
 * whole library merge. JSON.stringify used to decide which side won, but it
 * spells objects in insertion order: a cloud answer whose `identifiers` keys
 * arrived in another order looked "changed" even when it was not, so the
 * three-way merge silently picked the wrong winner.
 *
 * Only objects that are not already the same reference are canonicalised,
 * once, into a string whose object keys are sorted; the result is cached by
 * reference (these rows come from the immutable store snapshot). This is one
 * serialisation per object, as before, rather than a field-by-field deep
 * comparison on every document. Scalars keep the Object.is fast path, and a
 * depth valve stops an unexpectedly deep value before the recursion does.
 */
const canonicalCache = new WeakMap<object, string>()
/** The same safety valve `sameJsonValue` uses for the write gates: a document
 *  field is normally a scalar, an array of small objects or a shallow object.
 *  A cloud or library.json value that is deeper than this is not worth a
 *  stack overflow in the middle of a pull's three-way merge. */
export const MAX_CANONICAL_DEPTH = 4

/** The depth valve stops recursion, not breadth or bytes. A cloud or
 *  `library.json` value can be one flat array of a hundred thousand scalars:
 *  `.map().join()` would build, and the WeakMap above would keep, a
 *  multi-megabyte string for every row `mergeDocFields` walks on a pull.
 *  These are the same three ceilings `isCloudPatchAllowed` applies to a
 *  write body, so a field accepted there can always be compared here. A
 *  refused value takes the conservative fresh-token path of the depth valve
 *  ("changed / always write"), never an equality shortcut. [推断] */
export const MAX_CANONICAL_WIDTH = MAX_CLOUD_BODY_ARRAY
export const MAX_CANONICAL_KEYS = MAX_CLOUD_BODY_KEYS
export const MAX_CANONICAL_TEXT = MAX_CLOUD_BODY_STRING
let canonicalWidthRefusals = 0
let canonicalDepthRefusals = 0
const canonical = (v: unknown, depth = 0): string => {
  if (v === null || typeof v !== 'object') return typeof v + ':' + String(JSON.stringify(v))
  if (depth > MAX_CANONICAL_DEPTH) {
    // A refused subtree must never look equal to another refused subtree, or
    // `same()` would skip a real edit. A fresh, uncached token takes the
    // conservative "changed / always write" path, just like the depth valve
    // in shared/jsonValue.ts.
    return '\u0000depth:' + (++canonicalDepthRefusals)
  }
  const hit = canonicalCache.get(v)
  if (hit !== undefined) return hit
  let out: string
  if (Array.isArray(v)) {
    if (v.length > MAX_CANONICAL_WIDTH) return '\u0000width:' + (++canonicalWidthRefusals)
    out = '[' + v.map((x) => canonical(x, depth + 1)).join(',') + ']'
  } else {
    const o = v as Record<string, unknown>
    if (Object.keys(o).length > MAX_CANONICAL_KEYS) {
      return '\u0000width:' + (++canonicalWidthRefusals)
    }
    out = '{' +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(o[k], depth + 1))
        .join(',') +
      '}'
  }
  if (out.length > MAX_CANONICAL_TEXT) return '\u0000width:' + (++canonicalWidthRefusals)
  canonicalCache.set(v, out)
  return out
}

const same = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null &&
    canonical(a) === canonical(b))

/**
 * A three-way merge at the **field** level for one document that survives the
 * pull. The first version of this module only decided whether a whole row
 * should exist, so a star, a tag, a folder membership or a freshly downloaded
 * `localPdf` written while the pull was in flight was silently replaced by the
 * snapshot taken at the start. A field that the local side changed and the
 * cloud did not belongs to the local side; everything else stays with the
 * cloud answer.
 */
export function mergeDocFields<T extends { id: string }>(
  base: T | undefined,
  ours: T | undefined,
  theirs: T
): T {
  // A stamp-checked cache returns the same row when no local write occurred.
  // No local field can win in that case: skip copying and walking the row.
  if (!ours || base === ours) return theirs
  if (!base) {
    // 同 ID 在拉取期间两边同时新增。只有导入路径属于本机，不能把本地元数据混入云端行。
    const localPdf = 'localPdf' in ours ? ours.localPdf : undefined
    if (typeof localPdf !== 'string' || localPdf.length > MAX_EXPORT_PATH_LENGTH ||
        !localPdf.trim() || localPdf.includes('\0')) return theirs
    return { ...theirs, localPdf }
  }
  const out = { ...theirs } as Record<string, unknown>
  // `out` starts from the cloud answer, which also carries every key the
  // local side deleted relative to base. A deletion is a local change like
  // any other: when the cloud left that key alone it must stay absent. When
  // the cloud changed the same key its answer wins, as it does for a field
  // both sides edited.
  for (const key of Object.keys(base)) {
    if (Object.prototype.hasOwnProperty.call(ours, key)) continue
    if (same(theirs[key as keyof T], base[key as keyof T])) delete out[key]
  }
  for (const key of Object.keys(ours) as string[]) {
    const ov = ours[key as keyof T]
    const bv = base[key as keyof T]
    const tv = theirs[key as keyof T]
    if (!same(ov, bv) && same(tv, bv)) out[key] = ov
  }
  return out as T
}

/**
 * A GET /trash answer taken before the network calls can name a paper that
 * was restored (or created) locally while the pull ran: `current` has it and
 * `started` does not. For that id the answer is stale, and filtering local
 * additions by it would drop the paper again. Remove exactly those ids from
 * the deletion set, and use the result for both the main reconcile and the
 * answer handed to the renderer, so the two sides cannot disagree.
 *
 * Returns a new set; the caller's set is never mutated.
 */
export function protectLocalAdditions<T extends { id: string }>(
  trashedIds: ReadonlySet<string>,
  started: readonly T[],
  current: readonly T[] | null
): Set<string> {
  const protectedIds = new Set(trashedIds)
  if (current === null) return protectedIds
  const startedIds = new Set(started.map((d) => d.id))
  for (const d of current) {
    if (!startedIds.has(d.id)) protectedIds.delete(d.id)
  }
  return protectedIds
}

/**
 * The deletion set a renderer-side reconcile needs to match the main
 * process's answer. `proposed` is that answer (already filtered by the cloud
 * trash and by local deletions), `started` is the renderer's snapshot when
 * the pull began, and `cloudTrash` is the same GET /trash id set the main
 * reconcile used. Both live in the same module as reconcileSyncWrite so the
 * two sides of the IPC boundary cannot drift apart in their input rules.
 *
 * An id that was in the snapshot but is gone from the answer was dropped
 * there too; without it in the set reconcileSyncWrite appends the stale
 * in-memory row as a "local addition" and the screen disagrees with
 * library.json after every incremental pull.
 */
export function reconcileTrashIds(
  proposed: readonly { id: string }[],
  started: readonly { id: string }[],
  cloudTrash: readonly string[] = []
): Set<string> {
  const proposedIds = new Set(proposed.map((d) => d.id))
  const ids = new Set(cloudTrash)
  for (const d of started) {
    if (!proposedIds.has(d.id)) ids.add(d.id)
  }
  return ids
}

export function reconcileSyncWrite<T extends { id: string }>(
  input: SyncReconcile<T>
): T[] {
  const { started, proposed, current, trashedIds } = input
  const startedIds = new Set(started.map((d) => d.id))
  const currentIds = new Set((current ?? []).map((d) => d.id))

  // A document that was in the starting snapshot but is gone from the file
  // now was removed locally while the pull was in flight. Do not resurrect
  // it. When there is no file to re-read, there is no local edit to protect.
  const locallyDeleted = new Set(
    current === null
      ? []
      : started.filter((d) => !currentIds.has(d.id)).map((d) => d.id)
  )

  const startedById = new Map(started.map((d) => [d.id, d]))
  const currentById = new Map((current ?? []).map((d) => [d.id, d]))
  const kept = proposed
    .filter((d) => !trashedIds.has(d.id) && !locallyDeleted.has(d.id))
    .map((d) => mergeDocFields(startedById.get(d.id), currentById.get(d.id), d))
  const keptIds = new Set(kept.map((d) => d.id))

  // Something added locally during the pull (a dropped PDF, a new folder
  // entry's document) is not in the starting snapshot and is not in the
  // cloud answer; keep it. An id that was in the starting snapshot but is
  // absent from `proposed` is a cloud deletion on a full pull and must stay
  // deleted, which is why `startedIds` excludes it here.
  const localAdditions = (current ?? []).filter(
    (d) => !keptIds.has(d.id) && !startedIds.has(d.id) && !trashedIds.has(d.id)
  )

  return [...kept, ...localAdditions]
}
