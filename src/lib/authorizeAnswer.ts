/**
 * What the last native window is allowed to do when its answer arrives.
 *
 * `auth:authorize` opens a BrowserWindow and waits for a human to sign in.
 * Main has its own ten-minute timer and answers with a verdict object, never
 * a rejection, so the invoke itself can still be lost: the channel stops,
 * the timer in main is no longer speaking to anyone who is listening, and
 * `SetupGuide`'s `runningRef` stays true with 「授权并接入」 disabled and no
 * line under the fields until the app is restarted. `userDialogAnswer` turns
 * that into a neutral, retryable failure like the other native dialogs.
 *
 * The answer also owns global side effects: a success starts a whole cloud
 * sync and can switch the view away from the reauthorize sheet. The guide can
 * be dismissed while the browser window is open, so the decision is paired
 * with `createAnswerSurface`'s `mayReport(from)` before any of that runs.
 * A deliberate close of the window is still silence, not a red failure.
 *
 * Pure: no Electron, no React, no clock. The two sentinels are passed in so
 * the caller stays the single place that imports the shared constants.
 */
export interface AuthorizeAnswer {
  ok: boolean
  error?: string
}

export type AuthorizeIntent = 'sync' | 'timeout' | 'report' | 'silent'

export interface AuthorizeDecision {
  intent: AuthorizeIntent
  /** The technical cause, for `describeActionFailure` only. Never the line. */
  failure: unknown
}

/** A ceiling failure is passed separately because `r` is then undefined and
 *  must not be confused with a cancelled dialog, which also has no verdict. */
export function authorizeDecision(
  r: AuthorizeAnswer | null | undefined,
  ceilingFailure?: unknown,
  timeoutMessage: string = '',
  cancelledMessage: string = ''
): AuthorizeDecision {
  if (ceilingFailure !== undefined) {
    return { intent: 'report', failure: ceilingFailure }
  }
  if (r?.ok) return { intent: 'sync', failure: null }
  if (r?.error === timeoutMessage && timeoutMessage) {
    return { intent: 'timeout', failure: r.error }
  }
  if (r?.error && r.error !== cancelledMessage) {
    return { intent: 'report', failure: r.error }
  }
  return { intent: 'silent', failure: null }
}

/** A success that belongs to a dismissed guide must not start a sync behind
 *  whatever view the reader moved to in the meantime. */
export function authorizeShouldSync(
  decision: AuthorizeDecision,
  mayReport: boolean
): boolean {
  return decision.intent === 'sync' && mayReport
}

/** The named timeout sentence and the classified failure are the only two
 *  shapes that produce a line under the fields; both are scoped to the guide
 *  that opened the window, so a late answer cannot put a stale error on a
 *  screen that has nothing to do with authorizing. */
export function authorizeShouldShowLine(decision: AuthorizeDecision, mayReport: boolean): boolean {
  return (decision.intent === 'timeout' || decision.intent === 'report') && mayReport
}
