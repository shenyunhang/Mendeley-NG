import type { ManualSyncError } from './offline'

/**
 * The line a failure banner lets the reader carry away.
 *
 * Most failures put a plain string in the banner. A sync failure is a
 * structured `{ reason, full }` instead: the visible sentence is the friendly
 * translation of `reason`, while `reason` itself is the technical detail a
 * bug report needs. The string branch had one bounded copy press; the sync
 * branch, the one most often pasted into an issue or sent to a colleague,
 * had none.
 *
 * The visible sentence wins so the copied text matches what is on screen;
 * the raw reason is the fallback when the description has not been produced.
 * Nothing is copied for a banner that is not there or has no text at all.
 *
 * Pure: no React, no clipboard, no clock.
 */
export function failureCopyValue(
  err: string | ManualSyncError | null,
  friendlyText?: string | null
): string | null {
  if (err === null) return null
  if (typeof err === 'string') return err.length ? err : null
  const line = friendlyText || err.reason
  return line.length ? line : null
}
