import { createAnswerSurface } from './answerScope'

/**
 * One answer for the native "pick a token file" dialog.
 *
 * The picker is opened from two places, the setup menu in the toolbar and the
 * first-run guide, and its answer is not a harmless string: on success both
 * places start a full cloud sync, and on failure both raise a global error
 * banner. A picker that resolves after the reader has gone to another view
 * used to start that sync behind a PDF and hang 「导入授权文件失败」 over a
 * screen that had nothing to do with importing anything.
 *
 * The surface rule lives in `answerScope.ts`; this module only names the
 * three shapes the dialog can answer with, so the two callers cannot disagree
 * about whether a missing `error` field deserves a failure line.
 */

export interface TokenAnswer {
  ok: boolean
  error?: string
}

export type TokenAnswerIntent = 'sync' | 'report' | 'silent'

/** A cancelled dialog answers `null`; a refused file answers `ok: false`. */
export function tokenAnswerIntent(r: TokenAnswer | null | undefined): TokenAnswerIntent {
  if (r?.ok) return 'sync'
  return r ? 'report' : 'silent'
}

/** The toolbar menu is reachable from any view, the guide only while shown. */
export function createTokenAnswerScope(initial: string) {
  return createAnswerSurface(initial)
}
