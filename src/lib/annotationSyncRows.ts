/**
 * Put one manual cloud sync's answer into one paper's rows.
 *
 * This is the rule the reader used to run inline against the whole
 * annotation table: match the cloud's ids against the local remote ids,
 * keep the local colour / text / note / rectangles, take the cloud's PDF
 * point positions, append brand-new cloud marks, drop the cloud marks the
 * cloud no longer lists, keep local-only marks, and attach the ids the
 * upload pool just created. Moving it to the head of the main-process write
 * chain means it runs against the freshest rows on disk instead of a
 * renderer snapshot taken before the network answered.
 *
 * The one deliberate difference is order. The old rule put this paper's
 * rows at the very end of the table, so it also counted as a real write
 * (and moved the marks the reader sees) on a clean sync. Here surviving
 * rows stay at their file positions and only brand-new cloud marks are
 * appended, which is what the scoped chain head needs to splice the
 * answer back in place. The rows themselves are value-identical.
 *
 * Valid on either the paper's slice or the whole table, because a scoped
 * answer that breaks the chain head's contract falls back to a whole-table
 * mutator call. Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation, CloudAnnotation } from '../../shared/types'
import type { AnnotationSyncUpload } from '../../shared/annotationSyncIntent'
import { sameJsonValue } from '../../shared/jsonValue'
import { scopedAnswerIsSame } from '../../shared/annotationScope'
import { DEFAULT_HIGHLIGHT_COLOR, fromCloudPositions } from './pdfgeom'

/** Same depth bound as the chain head's own write guard: row -> boxes ->
 *  box -> number. An unexpectedly deep shape answers "changed" and takes
 *  the safe old path. */
const MAX_ROW_COMPARE_DEPTH = 4

/** The merged row for one cloud answer. Copied field-for-field from the
 *  reader's old inline rule; `now` is injected so the clock stays out of
 *  this module. */
export function syncCloudRow(
  docId: string,
  prev: Annotation | undefined,
  cloud: CloudAnnotation,
  now: string
): Annotation {
  const pos = fromCloudPositions(cloud)
  return {
    id: prev?.id ?? 'cloud-' + cloud.id,
    docId,
    page: pos[0]?.page ?? prev?.page ?? 1,
    type: cloud.type === 'sticky_note' ? 'note' : 'highlight',
    color: prev?.color ?? DEFAULT_HIGHLIGHT_COLOR,
    rects: prev?.rects ?? [],
    // Mendeley keeps the rectangles and not the words, so its copy of a
    // highlight made here has no text; taking it would throw away the only
    // record of what was marked.
    text: prev?.text ?? cloud.text,
    note: prev?.note ?? cloud.text,
    created: prev?.created ?? cloud.created ?? now,
    remoteId: cloud.id,
    pos
  }
}

export function syncScopedRows(
  before: Annotation[],
  docId: string,
  cloud: readonly CloudAnnotation[],
  uploaded: readonly AnnotationSyncUpload[],
  now: string
): Annotation[] {
  const mineAt: number[] = []
  for (let i = 0; i < before.length; i++) {
    if (before[i] && before[i]!.docId === docId) mineAt.push(i)
  }
  const mine = mineAt.map((at) => before[at]!)

  // Last local row with a given remote id wins, exactly like the Map the
  // reader built. Only that row's position survives, so two damaged local
  // rows sharing a cloud id still collapse to the one row the old rule
  // produced, and the surviving id matches the position it sits at.
  const byRemote = new Map<string, Annotation>()
  const lastPositionByRemote = new Map<string, number>()
  for (let j = 0; j < mine.length; j++) {
    const a = mine[j]!
    if (a.remoteId) {
      byRemote.set(a.remoteId, a)
      lastPositionByRemote.set(a.remoteId, j)
    }
  }

  const mergedByRemote = new Map<string, Annotation>()
  const appended: Annotation[] = []
  for (const c of cloud) {
    const pos = fromCloudPositions(c)
    if (!pos.length && c.type !== 'sticky_note') continue
    const prev = byRemote.get(c.id)
    byRemote.delete(c.id)
    const row = syncCloudRow(docId, prev, c, now)
    if (prev) mergedByRemote.set(c.id, row)
    else appended.push(row)
  }

  const uploadedById = new Map<string, AnnotationSyncUpload>()
  for (const u of uploaded) uploadedById.set(u.id, u)

  const replacements = new Map<number, Annotation>()
  const minePositions = new Set(mineAt)
  for (let j = 0; j < mine.length; j++) {
    const a = mine[j]!
    const at = mineAt[j]!
    if (a.remoteId) {
      if (lastPositionByRemote.get(a.remoteId) !== j) continue
      const m = mergedByRemote.get(a.remoteId)
      if (m) replacements.set(at, sameJsonValue(a, m, MAX_ROW_COMPARE_DEPTH) ? a : m)
      continue
    }
    const u = uploadedById.get(a.id)
    const row = u ? { ...a, remoteId: u.remoteId, pos: u.pos } : a
    replacements.set(at, sameJsonValue(a, row, MAX_ROW_COMPARE_DEPTH) ? a : row)
  }

  const out: Annotation[] = []
  for (let i = 0; i < before.length; i++) {
    if (!minePositions.has(i)) {
      out.push(before[i]!)
      continue
    }
    const row = replacements.get(i)
    if (row) out.push(row)
  }
  for (const row of appended) out.push(row)
  // A clean sync must answer with the very same array: the write door then
  // skips its comparison, the stringify, the rename and the refresh.
  return scopedAnswerIsSame(before, out) ? before : out
}
