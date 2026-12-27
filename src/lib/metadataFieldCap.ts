import { MAX_CLOUD_BODY_STRING } from '../../shared/ipcInputCaps'
import { atInputCap, clipInputText, type ClippedInput } from './inputCeiling'

/**
 * The details pane's metadata inputs know the ceiling their PATCH door uses.
 *
 * `isCloudPatchAllowed` refuses any single string past
 * MAX_CLOUD_BODY_STRING, and `save()` sends thirteen controlled fields plus
 * a keyword list in one body. Until now only the abstract, the note and the
 * "all fields" editor knew that number: pasting a page into 标题, 作者 or
 * 链接 was accepted by the input, remembered in `form`, and then refused at
 * save with a generic failure line that named no field. The box that produced
 * the value now stops at exactly the door's ceiling, so the reader can see
 * what happened instead of guessing which field to shorten.
 */

/** One ceiling for every editable metadata string, shared with the IPC door. */
export const METADATA_FIELD_CAP = MAX_CLOUD_BODY_STRING
/** One status line for the whole form, not one per field. */
export const METADATA_CAP_HINT_ID = 'metadata-cap-hint'

/** `maxLength` handles typing; this handles a restored or IME-composed value. */
export function clipMetadataField(value: unknown): ClippedInput {
  return clipInputText(value, METADATA_FIELD_CAP)
}

/** Reaching the ceiling is worth saying even when nothing was cut. */
export function metadataFieldAtCap(value: unknown): boolean {
  return atInputCap(value, METADATA_FIELD_CAP)
}

/** Whether any field (including the tags box) needs the shared hint on screen.
 *  The id has to exist exactly when an input's `aria-describedby` names it. */
export function metadataFieldsAtCap(form: Record<string, string>, tags: string): boolean {
  return metadataFieldAtCap(tags) ||
    Object.values(form).some(metadataFieldAtCap)
}
