/**
 * What one manual cloud sync of one paper actually changed, as data.
 *
 * The reader used to read the entire `annotations.json` table over IPC,
 * hold that snapshot in a closure for the whole 180-second cloud run, and
 * send the entire table back to be stringified and renamed. A library with
 * a few thousand highlights paid two multi-megabyte structured clones and
 * one full-file write for an answer about three rows on one page. Worse,
 * the snapshot was taken before the cloud answered, so anything the quiet
 * start-up pass attached during those round trips was erased by the rename.
 *
 * The main process already owns a scoped read-modify-write door: the chain
 * head indexes row positions by docId and hands a mutator only that paper's
 * rows. This intent is small enough to cross that door at its head: the raw
 * cloud answer, the ids the upload pool actually created, and the paper id.
 * The merge then runs against the freshest rows on disk and the answer back
 * to the reader is only this paper's rows.
 *
 * Bounds live here because the payload crosses an IPC boundary and every
 * coordinate below goes into a JSON file. Refuse rather than truncate: a
 * truncated cloud list would look like "those marks were deleted elsewhere".
 *
 * Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation, CloudAnnotation, PdfPos } from './types'
import {
  MAX_ANNOTATION_EDIT_BOXES,
  MAX_ANNOTATION_EDIT_ID_LENGTH,
  MAX_ANNOTATION_EDIT_TEXT,
  annotationBoxesAllowed
} from './annotationEdit'
import { MAX_ANNOTATION_ROWS, isWithinLength } from './ipcInputCaps'

/** A cloud answer for one paper is bounded by the same shape cap as an
 *  ordinary table write. Getting more than that is a broken endpoint, not a
 *  reader with twenty thousand highlights on one page. */
export const MAX_ANNOTATION_SYNC_CLOUD = MAX_ANNOTATION_ROWS
/** The upload pool starts at most one request per local-only mark of this
 *  paper; the same ceiling as the push batch keeps the intent small. */
export const MAX_ANNOTATION_SYNC_UPLOADED = 200

/** One successful upload, as the chain head needs it: which local row won
 *  a cloud id, and the positions that were actually sent for it. */
export interface AnnotationSyncUpload {
  id: string
  remoteId: string
  pos: PdfPos[]
}

export interface AnnotationSyncIntent {
  docId: string
  cloud: CloudAnnotation[]
  uploaded: AnnotationSyncUpload[]
}

export interface AnnotationSyncAnswer {
  rows: Annotation[]
}

const CLOUD_TYPES = ['highlight', 'sticky_note', 'note']

function finite(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v)
}

/** Cloud positions are corner pairs, not the PDF-point boxes the local
 *  table stores. `fromCloudPositions` does no validation of its own, so a
 *  NaN here would be written into a highlight that can never be drawn. */
function cloudPositionsAllowed(value: unknown): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_EDIT_BOXES) return false
  for (const p of value) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    const box = p as Record<string, unknown>
    const tl = box.top_left
    const br = box.bottom_right
    if (!tl || typeof tl !== 'object' || Array.isArray(tl)) return false
    if (!br || typeof br !== 'object' || Array.isArray(br)) return false
    const a = tl as Record<string, unknown>
    const b = br as Record<string, unknown>
    if (!finite(a.x) || !finite(a.y) || !finite(b.x) || !finite(b.y)) return false
    if (!finite(box.page)) return false
  }
  return true
}

function cloudAllowed(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_SYNC_CLOUD) return false
  for (const c of value) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false
    const row = c as Record<string, unknown>
    if (!isWithinLength(row.id, MAX_ANNOTATION_EDIT_ID_LENGTH) || !row.id) return false
    if (!CLOUD_TYPES.includes(row.type as string)) return false
    if (row.text !== undefined && !isWithinLength(row.text, MAX_ANNOTATION_EDIT_TEXT)) return false
    if (row.created !== undefined && typeof row.created !== 'string') return false
    if (!cloudPositionsAllowed(row.positions)) return false
  }
  return true
}

function uploadedAllowed(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_SYNC_UPLOADED) return false
  for (const u of value) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) return false
    const row = u as Record<string, unknown>
    if (!isWithinLength(row.id, MAX_ANNOTATION_EDIT_ID_LENGTH) || !row.id) return false
    if (!isWithinLength(row.remoteId, MAX_ANNOTATION_EDIT_ID_LENGTH) || !row.remoteId) return false
    if (!annotationBoxesAllowed(row.pos)) return false
  }
  return true
}

export function isAnnotationSyncIntentAllowed(value: unknown): value is AnnotationSyncIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const intent = value as Record<string, unknown>
  if (!isWithinLength(intent.docId, MAX_ANNOTATION_EDIT_ID_LENGTH) || !intent.docId) return false
  return cloudAllowed(intent.cloud) && uploadedAllowed(intent.uploaded)
}
