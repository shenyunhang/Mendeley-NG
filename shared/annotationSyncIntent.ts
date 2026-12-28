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
import {
  MAX_ANNOTATION_ROWS,
  MAX_ANNOTATION_TOTAL_TEXT,
  MAX_CLOUD_BODY_ARRAY,
  MAX_CLOUD_BODY_KEYS,
  MAX_CLOUD_BODY_STRING,
  isCloudIdAllowed,
  isDocIdAllowed,
  isWithinLength
} from './ipcInputCaps'
import { isDestinationPageAllowed } from './readingPage'

/** A cloud answer for one paper is bounded by the same shape cap as an
 *  ordinary table write. Getting more than that is a broken endpoint, not a
 *  reader with twenty thousand highlights on one page. */
export const MAX_ANNOTATION_SYNC_CLOUD = MAX_ANNOTATION_ROWS
/** `syncCloudRow` writes cloud.text into both `text` and `note`, so the
 *  merge's stringify sees about twice the cloud text. The ceiling is the
 *  same whole-write budget the table door uses: a cloud answer that would
 *  exceed it is not one paper's highlights. */
export const MAX_ANNOTATION_SYNC_TOTAL_TEXT = MAX_ANNOTATION_TOTAL_TEXT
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

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/** The bytes of every string inside one unmodelled nested value, or -1 when
 *  that value is out of shape. A cloud `positions` entry, an uploaded row's
 *  extra fields and a corner pair are all allowed to carry endpoint fields
 *  this client does not model; refusing them would break a legitimate cloud
 *  answer, but counting only their *keys* still left each one able to hold a
 *  string of arbitrary length. The walk itself is bounded so a single extra
 *  field cannot turn one IPC answer into a deep traversal. */
function nestedTextBytes(value: unknown): number {
  let nodes = 0
  let bytes = 0
  const walk = (v: unknown, depth: number): boolean => {
    if (typeof v === 'string') {
      if (v.length > MAX_CLOUD_BODY_STRING) return false
      bytes += v.length
      return bytes <= MAX_ANNOTATION_SYNC_TOTAL_TEXT
    }
    if (v == null || typeof v !== 'object') return true
    // Refuse rather than stop walking: ignoring anything past a depth would
    // leave the same unbounded-string hole one level further down.
    if (depth > 3) return false
    if (++nodes > MAX_CLOUD_BODY_KEYS) return false
    if (Array.isArray(v)) {
      if (v.length > MAX_CLOUD_BODY_ARRAY) return false
      for (const item of v) if (!walk(item, depth + 1)) return false
      return true
    }
    const keys = Object.keys(v as Record<string, unknown>)
    if (keys.length > MAX_CLOUD_BODY_KEYS) return false
    for (const key of keys) {
      if (!walk((v as Record<string, unknown>)[key], depth + 1)) return false
    }
    return true
  }
  return walk(value, 0) ? bytes : -1
}

/** One whole-write budget for the intent, not one per arm: `cloudAllowed`
 *  and `uploadedAllowed` are two halves of the same IPC answer and both end
 *  up in the chain head's mutator closure, so charging them separately would
 *  let the pair carry twice the ceiling. */
interface SyncTextBudget { used: number }

/** Cloud positions are corner pairs, not the PDF-point boxes the local
 *  table stores. `fromCloudPositions` does no validation of its own, so a
 *  NaN here would be written into a highlight that can never be drawn. */
function cloudPositionsAllowed(value: unknown): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_EDIT_BOXES) return false
  for (const p of value) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    const box = p as Record<string, unknown>
    // A position is a flat corner pair plus a page. The five finite numbers
    // are the shape we model; extra endpoint keys are allowed but their count
    // is capped here and their bytes by `nestedTextBytes` on the row.
    if (Object.keys(box).length > MAX_CLOUD_BODY_KEYS) return false
    const tl = box.top_left
    const br = box.bottom_right
    if (!tl || typeof tl !== 'object' || Array.isArray(tl)) return false
    if (!br || typeof br !== 'object' || Array.isArray(br)) return false
    const a = tl as Record<string, unknown>
    const b = br as Record<string, unknown>
    if (!finite(a.x) || !finite(a.y) || !finite(b.x) || !finite(b.y)) return false
    // `fromCloudPositions` derives the box from the difference of the two
    // corners. Both 1e308 and -1e308 are finite, but their difference is
    // Infinity, and JSON.stringify writes that as null in annotations.json;
    // the intent's own box door would then refuse the very row it produced.
    if (!finite(b.x - a.x) || !finite(b.y - a.y)) return false
    // The page is a whole number in the reader's destination domain, not
    // merely a finite number: a fractional or astronomical page becomes a
    // key no size table and no page walker can ever reach.
    if (!finite(box.page) || !Number.isInteger(box.page)) return false
    if (!isDestinationPageAllowed(box.page)) return false
  }
  return true
}

function cloudAllowed(value: unknown, budget: SyncTextBudget): boolean {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_SYNC_CLOUD) return false
  let totalText = budget.used
  for (const c of value) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false
    const row = c as Record<string, unknown>
    // `syncCloudRow` writes this id straight into `remoteId`, so it is the
    // same value domain as `uploaded` and as the delete channel's door.
    if (!isCloudIdAllowed(row.id)) return false
    if (!CLOUD_TYPES.includes(row.type as string)) return false
    if (row.text !== undefined && !isWithinLength(row.text, MAX_ANNOTATION_EDIT_TEXT)) return false
    // `created` is a timestamp string, not prose. The other id-shaped fields
    // on this door are all bounded by the same constant; this one was not, so
    // a cloud row could still carry an unbounded string into the JSON file.
    if (row.created !== undefined && !isWithinLength(row.created, MAX_ANNOTATION_EDIT_ID_LENGTH)) return false
    if (!cloudPositionsAllowed(row.positions)) return false
    // Count what `syncCloudRow` actually writes: text twice (text + note)
    // and the id-shaped strings once. Per-row caps alone still accepted
    // 20,000 x 64 KB of legal cloud rows into one chain-head stringify.
    for (const key of ['id', 'created'] as const) {
      if (typeof row[key] === 'string') totalText += (row[key] as string).length
    }
    if (typeof row.text === 'string') totalText += 2 * row.text.length
    // The endpoint may send fields this client does not model. They do not
    // reach `annotations.json` today, but they do cross IPC and stay in the
    // sync closure, so bound their count and their bytes with the same whole
    // write budget instead of refusing a legitimate cloud answer outright.
    const keys = Object.keys(row)
    if (keys.length > MAX_CLOUD_BODY_KEYS) return false
    for (const key of keys) {
      if (key === 'id' || key === 'created' || key === 'text') continue
      const value = row[key]
      if (typeof value === 'string' && value.length > MAX_CLOUD_BODY_STRING) return false
      if (typeof value === 'string') totalText += value.length
      else if (value && typeof value === 'object') {
        // `positions` is the important one: it is an array, so it never
        // reached the byte count above. Its shape was validated, but the
        // strings in its unmodelled keys are still cloned into the chain
        // head's closure and never read by `fromCloudPositions`.
        const nested = nestedTextBytes(value)
        if (nested < 0) return false
        totalText += nested
      }
    }
    if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false
  }
  budget.used = totalText
  return true
}

function uploadedAllowed(value: unknown, budget: SyncTextBudget): boolean {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATION_SYNC_UPLOADED) return false
  let totalText = budget.used
  for (const u of value) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) return false
    const row = u as Record<string, unknown>
    const keys = Object.keys(row)
    if (keys.length > MAX_CLOUD_BODY_KEYS) return false
    if (!isWithinLength(row.id, MAX_ANNOTATION_EDIT_ID_LENGTH) || !row.id) return false
    // The id here came back from POST /annotations and is later handed to
    // `annotations:deleteRemote`, whose door is `isCloudIdAllowed`. The
    // generic length bound accepted a 4096-character id with `/`, `?` or `#`
    // that could be written but never deleted, and that would address a
    // different endpoint. One domain owns both the write and the delete.
    if (!isCloudIdAllowed(row.remoteId)) return false
    if (!annotationBoxesAllowed(row.pos)) return false
    for (const key of keys) {
      if (key === 'id' || key === 'remoteId') continue
      const value = row[key]
      if (typeof value === 'string' && value.length > MAX_CLOUD_BODY_STRING) return false
      if (typeof value === 'string') totalText += value.length
      else if (value && typeof value === 'object') {
        const nested = nestedTextBytes(value)
        if (nested < 0) return false
        totalText += nested
      }
    }
    if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false
  }
  budget.used = totalText
  return true
}

/** The envelope has exactly three fields. Its two arrays have their own row,
 *  key and text budgets, but extra top-level keys were never counted at all:
 *  they still crossed IPC and stayed in the 180-second sync closure. */
const INTENT_KEYS: readonly string[] = ['docId', 'cloud', 'uploaded']

export function isAnnotationSyncIntentAllowed(value: unknown): value is AnnotationSyncIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const intent = value as Record<string, unknown>
  const keys = Object.keys(intent)
  if (keys.length > INTENT_KEYS.length || !keys.every((k) => INTENT_KEYS.includes(k))) return false
  // The local write doors and the cloud doors both own document-id shape
  // rules; this id ends up in `annotations.json` rows, so a length check
  // alone left prototype keys and path-shaped ids legitimate here.
  if (!isDocIdAllowed(intent.docId, MAX_ANNOTATION_EDIT_ID_LENGTH) || !intent.docId) return false
  const budget: SyncTextBudget = { used: 0 }
  return cloudAllowed(intent.cloud, budget) && uploadedAllowed(intent.uploaded, budget)
}
