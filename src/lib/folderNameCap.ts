import { MAX_DIALOG_TEXT } from '../../shared/ipcInputCaps'
import type { Translator } from './i18n'
import { atInputCap, clipInputText, inputCapMessage, type ClippedInput } from './inputCeiling'

/**
 * The F2 rename box knows the same ceiling as the name dialogs.
 *
 * `folder:create` and the naming dialogs clamp a name to MAX_DIALOG_TEXT,
 * but the inline rename input had no ceiling at all. Pasting a page of text
 * into it sent the value to `folder:patch`, where `isCloudPatchAllowed`
 * refused it with a generic "operation could not be completed" line and the
 * folder name silently stayed as it was. The box now stops the value at the
 * same ceiling as its siblings and says what it did, in the interface
 * language, on a status line that does not shift the tree row.
 */

export const FOLDER_NAME_CAP = MAX_DIALOG_TEXT

/** The description target for the inline input's status line. */
export const FOLDER_RENAME_CAP_HINT_ID = 'folder-rename-cap-hint'

/** `maxLength` handles typing; this handles a restored or IME-composed value. */
export function clipFolderName(value: unknown): ClippedInput {
  return clipInputText(value, FOLDER_NAME_CAP)
}

/** Reaching the ceiling is worth saying even when nothing was cut. */
export function folderNameAtCap(value: unknown): boolean {
  return atInputCap(value, FOLDER_NAME_CAP)
}

/** One whole dictionary sentence, shared with every other capped input. */
export function folderNameCapMessage(t: Translator): string {
  return inputCapMessage(t, t('文件夹名'), FOLDER_NAME_CAP)
}
