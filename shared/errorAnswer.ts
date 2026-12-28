/**
 * The text cap of the `{ error }` answers that cross IPC.
 *
 * A handler's catch is not a local diagnostic: the string is handed back to
 * the renderer and put in a visible failure line. Errors from an index build
 * carry file paths, pdf.js fragments and stack text, so `String(e)` is an
 * unbounded external answer on the same boundary where query lengths, table
 * sizes and cloud bodies all have named ceilings.
 *
 * The cap matches the one the updater already applies to its own `{ error }`
 * answer (`MAX_UPDATE_ERROR_TEXT = 300`). Keeping `String(value)` rather than
 * `value.message` preserves the `Error: ` prefix the callers show. Pure: no
 * Electron, no clock, no state. [推断] The value has no telemetry behind it;
 * 300 is far above any real one-line diagnostic.
 */

export const MAX_IPC_ERROR_TEXT = 300

/** One formatter for every `{ error }` answer, so the four reference channels
 *  and any later handler cannot drift to a different slice width. */
export function ipcErrorText(value: unknown): string {
  return String(value).slice(0, MAX_IPC_ERROR_TEXT)
}
