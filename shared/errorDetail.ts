/**
 * One way to read the technical text out of an unknown thrown value.
 *
 * An Electron `invoke` rejection arrives as an `Error` with an ipcRenderer
 * prefix; a main-process verdict arrives as `{ error: 'ASCII_MARKER' }`; a
 * wrapped verdict can be `{ error: { error: new Error(...) } }`. Both the
 * visible-line classifier in `actionFailure` and the two ASCII size gates in
 * `ipcInputCaps` need the innermost string. The gates used to peel only one
 * layer and, when that layer was an `Error`, ended up with a non-string and
 * answered `false` — so a refused import showed the raw verdict instead of
 * 「文件太大，已跳过」. Keeping one rule stops those three answers drifting.
 *
 * The depth limit is deliberate: a value that wraps itself cannot be walked
 * forever, and the last layer still produces a short honest string.
 */

const MAX_DEPTH = 8

export function errorDetail(error: unknown, depth = 0): string {
  if (error === null || error === undefined) return ''
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  if (typeof error === 'object' && 'error' in error) {
    if (depth >= MAX_DEPTH) return String(error)
    return errorDetail((error as { error: unknown }).error, depth + 1)
  }
  return String(error)
}
