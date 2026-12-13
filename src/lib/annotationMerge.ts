import type { Annotation, CloudAnnotation, PdfPos } from '../../shared/types'
import { DEFAULT_HIGHLIGHT_COLOR, fromCloudPositions } from './pdfgeom'

/**
 * The rules for bringing one paper's marks into step with the cloud.
 *
 * A start-up sync has to work without an open PDF. It cannot measure a page,
 * so it must never invent coordinates: a local mark with `pos` (PDF points,
 * stored by `commitHighlight` when it was drawn) can be pushed, one without
 * it waits until the paper is opened and the manual sync runs. Cloud marks
 * arrive in the same unit and can be merged at once.
 *
 * Writing back is deliberately additive. A background sync must not overwrite
 * a mark the reader drew while it was talking to the network, so the file is
 * re-read before every write and only the fields the cloud actually owns are
 * updated. Nothing here touches the DOM, React, Electron or the network.
 */

interface MergedAnnotations {
  merged: Annotation[]
  /** Local-only marks that are safe to upload because they carry positions. */
  toPush: { id: string; pos: PdfPos[] }[]
}

/**
 * Merge the cloud's answer for one paper into the marks we already hold.
 *
 * A cloud id we know keeps the local id, colour, text, note and rectangles:
 * Mendeley stores the boxes but not the words, so taking its copy would throw
 * away the only record of what was marked. Its positions are authoritative,
 * though, because they are in PDF points rather than a 0..1 box measured at
 * one particular zoom.
 *
 * A remote id the cloud no longer lists is kept here. Dropping it on the
 * word of a background request might be a partial response, while the manual
 * sync can still prune it with the reader watching.
 */
export function mergeCloudAnnotations(
  docId: string,
  local: Annotation[],
  cloud: CloudAnnotation[],
  now: string
): MergedAnnotations {
  const byRemote = new Map(
    local.filter((a) => a.remoteId).map((a) => [a.remoteId!, a] as const)
  )
  const merged: Annotation[] = []
  for (const c of cloud) {
    const pos = fromCloudPositions(c)
    if (!pos.length && c.type !== 'sticky_note') continue
    const prev = byRemote.get(c.id)
    byRemote.delete(c.id)
    merged.push(
      prev
        ? { ...prev, pos, remoteId: c.id }
        : {
            id: 'cloud-' + c.id,
            docId,
            page: pos[0]?.page ?? 1,
            type: c.type === 'sticky_note' ? 'note' : 'highlight',
            color: DEFAULT_HIGHLIGHT_COLOR,
            rects: [],
            text: c.text,
            note: c.text,
            created: c.created ?? now,
            remoteId: c.id,
            pos
          }
    )
  }
  // What remains in the map was known from the cloud but is absent from this
  // answer; the rest are local-only. Both stay.
  const untouched = local.filter((a) => !a.remoteId || byRemote.has(a.remoteId!))
  const toPush = untouched
    .filter((a): a is Annotation & { pos: PdfPos[] } => !a.remoteId && !!a.pos?.length)
    .map((a) => ({ id: a.id, pos: a.pos }))
  return { merged: [...merged, ...untouched], toPush }
}

/**
 * Re-read the file and apply a merge without losing anything drawn meanwhile.
 * Marks for other papers pass through untouched; for this paper, only the
 * cloud-owned fields are taken from `merged`, and ids that appeared locally
 * in the meantime are appended rather than replaced.
 */
export function applyMergedAnnotations(
  current: Annotation[],
  docId: string,
  merged: Annotation[]
): Annotation[] {
  const mine = current.filter((a) => a.docId === docId)
  const byId = new Map(mine.map((a) => [a.id, a] as const))
  // `merged.find` inside the row map made one paper's merge quadratic in
  // its own highlights, and a start-up pass repeats that for every paper.
  // First occurrence wins, exactly like `find`, so repeated ids in an
  // unusual answer keep the old winner.
  const mergedById = new Map<string, Annotation>()
  for (const m of merged) if (!mergedById.has(m.id)) mergedById.set(m.id, m)
  const out: Annotation[] = []
  let same = true
  for (const a of current) {
    if (a.docId !== docId) {
      out.push(a)
      continue
    }
    const m = mergedById.get(a.id)
    if (!m) {
      out.push(a)
      continue
    }
    const pos = m.pos ?? a.pos
    // The cloud sends fresh position objects every time. Reusing the row
    // when those values already agree keeps the untouched rows of a busy
    // table as the very objects the read cache handed out, so a quiet
    // merge allocates nothing that the whole-table write would have to
    // stringify again.
    if (a.remoteId === m.remoteId && samePos(a.pos, pos)) {
      out.push(a)
      continue
    }
    same = false
    out.push({ ...a, remoteId: m.remoteId, pos })
  }
  // Walking `current` in file order instead of collecting the other papers
  // first also stops a background merge from moving one paper's marks to
  // the end of the table. That reordering was a real write on every paper
  // of a quiet launch, and it changed the order the reader sees the marks.
  let appended = 0
  for (const m of merged) if (!byId.has(m.id)) { out.push(m); appended++ }
  // The steady-state answer is "this paper is already in step". Handing the
  // very same array back lets the write door short-circuit on identity and
  // skip both its whole-table comparison and the array we just built.
  return same && appended === 0 ? current : out
}

/** Only the fields the cloud owns are compared: the rest of the row is
 *  local (colour, text, note, rectangles) and must never be touched here. */
function samePos(a: PdfPos[] | undefined, b: PdfPos[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (x.page !== y.page || x.x !== y.x || x.y !== y.y || x.w !== y.w || x.h !== y.h) {
      return false
    }
  }
  return true
}

/** A successful upload is recorded by id, again against a fresh read. */
export function markPushed(
  current: Annotation[],
  id: string,
  remoteId: string,
  pos: PdfPos[]
): Annotation[] {
  return current.map((a) => (a.id === id ? { ...a, remoteId, pos } : a))
}

/**
 * The same rule for a whole paper's uploads, against one fresh read.
 *
 * `annotations:syncAtStart` used to call `markPushed` after every single
 * `createAnnotation`. Each call re-read the annotation table, rewrote the
 * whole file synchronously and invalidated the read cache, so a page with
 * twenty highlights did twenty full-file writes while the main process was
 * already busy starting the window. Collecting the successes and applying
 * them once keeps the answer identical: a mark deleted while the uploads
 * were in flight is absent from `current` and simply stays absent, and a
 * mark that gained a remote id another way is still overwritten by the id
 * this pass actually created, exactly as repeated `markPushed` calls did.
 */
export function markPushedMany(
  current: Annotation[],
  pushed: readonly { id: string; remoteId: string; pos: PdfPos[] }[]
): Annotation[] {
  if (!pushed.length) return current
  const byId = new Map<string, { remoteId: string; pos: PdfPos[] }>()
  for (const p of pushed) byId.set(p.id, { remoteId: p.remoteId, pos: p.pos })
  // An upload that only repeats what is already on the table is still the
  // old array: the write door can then answer "nothing changed" without
  // walking every row of every other paper.
  let same = true
  const out = current.map((a) => {
    const hit = byId.get(a.id)
    if (!hit) return a
    if (a.remoteId === hit.remoteId && samePos(a.pos, hit.pos)) return a
    same = false
    return { ...a, remoteId: hit.remoteId, pos: hit.pos }
  })
  return same ? current : out
}
