/**
 * The small "open this for me" commands that answer with a verdict.
 *
 * `openExternal`, `revealPdf` and `openPdfExternally` resolve to
 * `{ ok, error? }`: the main process catches its own failure so the window
 * never sees a rejected IPC call. A click wired as `void window.api.*` was
 * therefore silent in *both* failure modes — a resolved `ok: false` with an
 * `ENOENT` in it, and a genuine rejection — and the reader could not tell a
 * file that had moved from a button that did nothing. The same shape covers
 * `copyText`, whose `false` means the clipboard refused the write.
 *
 * One boundary turns either outcome into a single actionable sentence in the
 * interface language. The raw Node text goes to the console, never into the
 * visible line. Nothing here knows about React or Electron: the action and
 * the reporter are injected so the rule can be tested without a window.
 */
import { failureDetail, friendlyError } from './actionFailure'
import { FAILURE, ignoreFailure } from '../../shared/failures'
import type { Translator } from './i18n'

/** What the IPC channel answers with. A missing answer is a failure too, so
 *  an older or broken channel cannot look like a success. */
export interface AcknowledgedResult {
  ok: boolean
  error?: string
}

export type ReportOpenFailure = (message: string) => void

/** The visible line for a failed verdict, or null when it succeeded.
 *  `what` is a dictionary key, not a finished sentence: the caller must not
 *  interpolate it first, or an English interface would answer in Chinese. */
export function openFailureMessage(
  result: AcknowledgedResult | boolean | null | undefined,
  what: string,
  t: Translator
): string | null {
  const name = t(what)
  if (typeof result === 'boolean') {
    return result ? null : friendlyError(null, name, t)
  }
  if (!result || !result.ok) {
    return friendlyError(result?.error ?? null, name, t)
  }
  return null
}

/** Run one command and report both kinds of failure. Resolves to whether it
 *  worked, so a caller can also show a short success confirmation.
 *
 *  Every call site is a bare `void` (a click, a menu item, an unmount
 *  cleanup), so this promise is the last owner of its own answer. Both the
 *  reporter and the translator are injected: if either throws while composing
 *  the very line that explains a failure, the `catch` arm itself rejects and
 *  the window's `unhandledrejection` handler puts up a second, unrelated
 *  banner. The named tail keeps the command's verdict and its diagnostic
 *  separate from the reporter's own failure. */
export async function runAcknowledgedAction(
  action: () => Promise<AcknowledgedResult | boolean>,
  what: string,
  t: Translator,
  report?: ReportOpenFailure,
  log: (what: string, detail: string) => void = console.error
): Promise<boolean> {
  try {
    try {
      const result = await action()
      const message = openFailureMessage(result, what, t)
      if (!message) return true
      log(what, result && typeof result === 'object' ? failureDetail(result.error) : '')
      report?.(message)
      return false
    } catch (error) {
      log(what, failureDetail(error))
      report?.(friendlyError(error, t(what), t))
      return false
    }
  } catch (e: unknown) {
    ignoreFailure(FAILURE.settledAnswerTail, e)
    return false
  }
}
