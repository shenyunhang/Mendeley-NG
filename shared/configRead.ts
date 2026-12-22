/**
 * The read half of the config trust boundary.
 *
 * `loadConfig()` stays deliberately tolerant because the main process calls
 * it from PDF guards, dialogs and handlers that only want one key. That
 * tolerance is not safe for the renderer: `config:get` hands the whole
 * object to a hydration chain that slices `openPaperIds`, maps `views`,
 * filters `dupeIgnores` and reads `sort` as an object. A hand-edited or
 * half-written `config.json` with `views: {}` used to throw inside that
 * chain, which the catch turned into a console warning while `finally`
 * still opened every persistence effect, so the rest of the session wrote
 * defaults back over the reader's settings.
 *
 * The write path already owns a whitelist plus a value-shape check for every
 * declared key. Applying the same rule on the way out costs one pass over
 * about thirty small keys, reads no file and changes no main-process caller.
 * The two defaults always have to survive, even when a hand-edited value
 * fails its shape check, because `path.join` and the root font size assume
 * they exist.
 */
import { safeConfigPatch } from './pathPolicy'
import type { AppConfig } from './types'

export type ConfigFallback = Pick<AppConfig, 'pdfDir'> & { fontSize: number }

/** One answer for `config:get` and for the base `config:set` merges. */
export function restoreConfigAnswer(raw: unknown, fallback: ConfigFallback): AppConfig {
  const clean = safeConfigPatch(raw)
  return {
    ...clean,
    pdfDir: typeof clean.pdfDir === 'string' ? clean.pdfDir : fallback.pdfDir,
    fontSize: typeof clean.fontSize === 'number' ? clean.fontSize : fallback.fontSize
  } as AppConfig
}
