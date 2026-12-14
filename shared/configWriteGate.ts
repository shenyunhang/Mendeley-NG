import { sameJsonValue } from './jsonValue'

/**
 * Which preference writes are worth a synchronous disk write.
 *
 * `config:set` is answered on the main process and `saveConfig` writes the
 * whole settings file with `writeFileSync` + `renameSync`, then drops the
 * parse cache so the next reader has to read and parse the file again. Twenty
 * odd call sites write one key each, and several of them can be reached
 * without that key having changed: a theme button pressed on the theme that
 * is already on, a restored column width, a font step held against its limit,
 * a smoke run putting back the value it just read. Every one of those used to
 * cost a temp file, a rename and a cache miss for bytes identical to the ones
 * already on disk.
 *
 * The comparison is by value with JSON semantics, not by reference: the
 * renderer's patch may hold freshly spread arrays and objects that are
 * equal to what the last read parsed. The depth limit matches the shapes the
 * config whitelist admits; an unexpectedly deep or exotic value answers
 * "changed" and takes the old, always-write path rather than skipping a real
 * edit. A missing file is still created, and a file whose top level is not an
 * object still reaches `saveConfig`'s own guard and throws as before.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

/** Every admitted config shape is at most three levels deep: an array of
 *  saved searches holding an array of filter keys, or a window rectangle.
 *  One spare level keeps the answer conservative. */
export const CONFIG_VALUE_MAX_DEPTH = 4

/** Is the file we are about to replace already exactly `next`? */
export function configWriteNeeded(raw: unknown, next: unknown): boolean {
  if (raw === undefined) return true
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true
  return !sameJsonValue(raw, next, CONFIG_VALUE_MAX_DEPTH)
}

/**
 * The keys whose value a patch would actually change.
 *
 * Answering this once lets `config:set` drive its two side effects from the
 * change rather than from the patch's presence: re-sending the current theme
 * used to recolour the native title bar, and re-sending the current page
 * budget used to ask the full-text index whether it should invalidate its
 * corpus. Neither side effect is itself a write, but both belong to a real
 * change and not to a replay of one.
 */
export function changedConfigKeys(
  current: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>
): string[] {
  const changed: string[] = []
  for (const key of Object.keys(patch)) {
    const value = patch[key]
    const has = Object.prototype.hasOwnProperty.call(current, key)
    // `undefined` is absent from JSON.stringify's answer. A patch key whose
    // value is undefined has already been dropped by safeConfigPatch, but
    // the rule keeps this door honest when it is called from elsewhere.
    if (value === undefined) {
      if (has && current[key] !== undefined) changed.push(key)
      continue
    }
    if (!has || !sameJsonValue(current[key], value, CONFIG_VALUE_MAX_DEPTH)) changed.push(key)
  }
  return changed
}
