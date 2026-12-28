/**
 * One reader edit of one paper's marks, described as data instead of as a
 * whole table.
 *
 * `annotations.json` is a single flat table for the entire library. Every
 * highlight, recolour, note or delete in the reader used to ask for the whole
 * file over IPC, transform one row in the renderer, then send the whole file
 * back to be stringified and renamed. On a table of a few thousand marks that
 * is two multi-megabyte structured-clone payloads and a full stringify for
 * one gesture, plus a renderer-sized copy of every other paper's highlights.
 *
 * The main process already owns a scoped read-modify-write door:
 * `electron/main/store.ts` `queueAnnotationsTransform()` builds a docId ->
 * row positions index at the chain head and hands a mutator only that paper's
 * rows. Sending the *intent* rather than the *answer* lets the edit join that
 * door, so the payload is one small object and the answer is one paper's rows.
 *
 * The mutator is deliberately pure and deliberately identical in shape to the
 * old renderer transform. A scoped answer that drops or reorders rows makes
 * the door fall back to the whole-table call, so this rule also has to be
 * correct on the entire table, not just on one paper's slice.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation } from './types'
import {
  annotationBoxesAllowed,
  annotationRowKeysAllowed,
  isCloudIdAllowed,
  isDocIdAllowed,
  isWithinLength,
  MAX_ANNOTATION_ROW_BOXES,
  MAX_ANNOTATION_ROW_COLOR,
  MAX_ANNOTATION_ROW_ID_LENGTH,
  MAX_ANNOTATION_ROW_TEXT,
  MAX_NOTE_TEXT
} from './ipcInputCaps'

/** The scoped edit door and the whole-table door read the very same caps:
 *  a row accepted by one must be accepted by the other. Aliases keep the
 *  names the edit tests and callers already use. */
export const MAX_ANNOTATION_EDIT_ID_LENGTH = MAX_ANNOTATION_ROW_ID_LENGTH
export const MAX_ANNOTATION_EDIT_COLOR = MAX_ANNOTATION_ROW_COLOR
export const MAX_ANNOTATION_EDIT_TEXT = MAX_ANNOTATION_ROW_TEXT
export const MAX_ANNOTATION_EDIT_BOXES = MAX_ANNOTATION_ROW_BOXES
/** Keep the edit door's public name: `annotationSyncIntent.ts` and the edit
 *  tests import the box rule from here. The rule itself now lives beside the
 *  caps it reads, so the whole-table door cannot drift away from it. */
export { annotationBoxesAllowed, annotationRowKeysAllowed }

export type AnnotationEdit =
  | { kind: 'add'; docId: string; annotation: Annotation }
  | { kind: 'remove'; docId: string; id: string }
  | { kind: 'color'; docId: string; id: string; color: string }
  | { kind: 'note'; docId: string; id: string; text: string }

/** What the channel answers: the paper's rows after the edit, and the row a
 *  `remove` took out so the caller can still delete its cloud copy. */
export interface AnnotationEditAnswer {
  rows: Annotation[]
  removed: Annotation | null
}

const EDIT_KINDS = ['add', 'remove', 'color', 'note']
/** The intent envelope, like the sync intent beside it: extra keys still
 *  crossed IPC and stayed in the scoped write's mutator closure. Every other
 *  object door in this family counts keys before looking at values. */
const EDIT_KEYS: readonly string[] = ['kind', 'docId', 'annotation', 'id', 'color', 'text']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function finite(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * Shape-and-length check at the IPC boundary. Refuse rather than truncate:
 * a truncated note would silently shorten what somebody wrote, and a
 * truncated rectangle list would silently shorten a highlight.
 */
export function isAnnotationEditAllowed(value: unknown): value is AnnotationEdit {
  if (!isPlainObject(value)) return false
  const edit = value as Record<string, unknown>
  const keys = Object.keys(edit)
  if (keys.length > EDIT_KEYS.length || !keys.every((k) => EDIT_KEYS.includes(k))) return false
  if (!EDIT_KINDS.includes(edit.kind as string)) return false
  if (!isDocIdAllowed(edit.docId, MAX_ANNOTATION_EDIT_ID_LENGTH)) return false
  if (edit.kind === 'add') {
    const a = edit.annotation
    if (!isPlainObject(a)) return false
    // `applyAnnotationEdit` appends this very object to the table, so this
    // door never reaches `isAnnotationTableAllowed`. Read the whole-table
    // key rule here too: an extra key would carry an unbounded string past
    // both the per-field caps and the whole-write text budget.
    if (!annotationRowKeysAllowed(a)) return false
    if (!isWithinLength(a.id, MAX_ANNOTATION_EDIT_ID_LENGTH) || !a.id) return false
    if (a.docId !== edit.docId) return false
    if (typeof a.type !== 'string' || a.type.length > MAX_ANNOTATION_EDIT_COLOR) return false
    if (!finite(a.page)) return false
    if (!annotationBoxesAllowed(a.rects)) return false
    if (a.pos !== undefined && !annotationBoxesAllowed(a.pos)) return false
    if (a.color !== undefined && !isWithinLength(a.color, MAX_ANNOTATION_EDIT_COLOR)) return false
    if (a.text !== undefined && !isWithinLength(a.text, MAX_ANNOTATION_EDIT_TEXT)) return false
    if (a.note !== undefined && !isWithinLength(a.note, MAX_NOTE_TEXT)) return false
    // Both doors read the very same caps. A `typeof` check alone let an
    // arbitrarily long created/remoteId into the chain-head stringify,
    // while the whole-table door already refused the same row at 4096.
    if (a.created !== undefined && !isWithinLength(a.created, MAX_ANNOTATION_EDIT_ID_LENGTH)) return false
    if (a.remoteId !== undefined && !isWithinLength(a.remoteId, MAX_ANNOTATION_EDIT_ID_LENGTH)) return false
    // The scoped `add` arm appends this row to annotations.json without
    // passing through the whole-table door. Its `remoteId` is later handed
    // to `annotations:deleteRemote`, so the same cloud id shape the sync
    // intent and the POST answer use has to hold here too; a length cap
    // alone accepted an id that could be written but never deleted.
    if (a.remoteId !== undefined && !isCloudIdAllowed(a.remoteId)) return false
    return true
  }
  if (!isDocIdAllowed(edit.id, MAX_ANNOTATION_EDIT_ID_LENGTH) || !edit.id) return false
  if (edit.kind === 'color') return isWithinLength(edit.color, MAX_ANNOTATION_EDIT_COLOR)
  if (edit.kind === 'note') return isWithinLength(edit.text, MAX_NOTE_TEXT)
  return true
}

/** A no-op answer must keep the very same array. The chain head compares
 *  identity first, so an unchanged colour or note costs no stringify, no
 *  rename, no cache drop and no renderer refresh broadcast. */
function mapOne(
  before: Annotation[],
  id: string,
  field: 'color' | 'note',
  value: string
): Annotation[] {
  let out: Annotation[] | null = null
  for (let i = 0; i < before.length; i++) {
    const a = before[i]!
    if (a.id !== id || a[field] === value) continue
    if (!out) out = before.slice()
    out[i] = { ...a, [field]: value }
  }
  return out ?? before
}

/** Apply one edit to the rows the chain head handed us. Pure, and valid on
 *  either the scoped slice or the whole table. */
export function applyAnnotationEdit(before: Annotation[], edit: AnnotationEdit): Annotation[] {
  switch (edit.kind) {
    case 'add':
      return [...before, edit.annotation]
    case 'remove':
      return before.filter((a) => a.id !== edit.id)
    case 'color':
      return mapOne(before, edit.id, 'color', edit.color)
    case 'note':
      return mapOne(before, edit.id, 'note', edit.text)
  }
}

/** The row an `edit` would take out of `rows`, for the cloud follow-up. The
 *  answer is either the fresh scoped slice or the fresh whole table, so an
 *  old renderer snapshot can never name the wrong cloud id. */
export function annotationEditRemoved(rows: readonly Annotation[], edit: AnnotationEdit): Annotation | null {
  return edit.kind === 'remove' ? rows.find((a) => a.id === edit.id) ?? null : null
}

/** Only this paper's rows go back across IPC, however the chain head chose
 *  to call the mutator. */
export function scopedAnnotationRows(answer: readonly Annotation[], docId: string): Annotation[] {
  return answer.filter((a) => a && a.docId === docId)
}
