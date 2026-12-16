import type { Translator } from './i18n'

/**
 * The renderer's half of the IPC input caps.
 *
 * `shared/ipcInputCaps.ts` owns the door: a search phrase longer than
 * MAX_SEARCH_QUERY is refused by four main-process channels, a note longer
 * than MAX_NOTE_TEXT by the local write door, and a cloud field longer than
 * MAX_CLOUD_BODY_STRING by the PATCH door. Those rules protect the main
 * thread, but until now the box that produced the value knew nothing about
 * them. A pasted abstract became a full-text query that answered `[]` — the
 * same visible words as "this word is not in your library" — and an oversized
 * note was rejected on blur with a generic "not saved, retry" button.
 *
 * Three facts belong together: the usable ceiling, the prefix of a value
 * that reaches it, and the sentence that explains why the rest is gone. Pure
 * so the guards can be tested without a window; the caps themselves stay in
 * `shared/` so the renderer cannot drift away from the door it feeds.
 */

export interface ClippedInput {
  /** The value to put in React state. Identical to the input when under cap. */
  text: string
  /** Whether anything was dropped, for a status line or an announcement. */
  clipped: boolean
}

/** A non-finite or non-positive cap is not a ceiling: no value is clipped
 *  and no "at the limit" hint is shown. Callers always pass a shared constant,
 *  but a bad one must fail open rather than blank a field. */
export function usableInputCap(cap: number): number {
  return Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0
}

/** `maxLength` on the DOM node already stops ordinary typing and pasting,
 *  so this is the second line of defence for programmatic values, a restored
 *  config query, or a value assembled by an input method that bypasses it. */
export function clipInputText(value: unknown, cap: number): ClippedInput {
  const text = typeof value === 'string' ? value : ''
  const room = usableInputCap(cap)
  if (room <= 0 || text.length <= room) return { text, clipped: false }
  return { text: text.slice(0, room), clipped: true }
}

/** Reaching the ceiling is worth saying in words. `>=` rather than `>` because
 *  a value that is exactly at the cap can no longer grow, even though nothing
 *  has been cut yet; the same convention is used by `pasteAtCap` in the
 *  identifier pane and by the credential inputs in the setup guide. */
export function atInputCap(value: unknown, cap: number): boolean {
  const room = usableInputCap(cap)
  return room > 0 && typeof value === 'string' && value.length >= room
}

/** One whole dictionary key, so the English sentence reads as a sentence and
 *  the number is interpolated rather than concatenated into a fragment. */
export function inputCapMessage(t: Translator, what: string, cap: number): string {
  return t('{what}最多 {n} 个字符，超出的部分已省略', {
    what,
    n: usableInputCap(cap)
  })
}
