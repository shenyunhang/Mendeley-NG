import type { UpdateState } from '../../shared/types'
import { updateBusy } from './updateText'

/**
 * What one update button says, and whether a press on it does anything.
 *
 * `available` only means a version was found: main starts the transfer from
 * that same `update-available` event, and `updater:download` answers
 * `{ ok: true }` immediately because `startDownload()` sees the transfer
 * already in flight. The settings sheet nevertheless offered 「重试下载」 as
 * an enabled button while its own status line said 「正在后台下载」. A press
 * therefore did nothing at all, and the toolbar's comment had to explain why
 * its copy of the button was not disabled either.
 *
 * The rule returns a dictionary key and its placeholder values rather than a
 * finished sentence, so `t()` owns the wording in both interface languages.
 * `updateBusy` still names the two phases that were already busy; adding
 * `available` here keeps that enumeration untouched while making the third
 * phase's transfer visible on the control itself.
 */

export type UpdateIntent = 'install' | 'check' | 'wait'

export interface UpdateAction {
  intent: UpdateIntent
  labelKey: string
  labelVars?: Record<string, string | number>
  disabled: boolean
}

export function updateActionFor(upd: UpdateState | null | undefined): UpdateAction {
  const phase = upd?.phase
  const disabled = updateBusy(upd) || phase === 'available'
  if (phase === 'downloaded') {
    return { intent: 'install', labelKey: '重启并安装', disabled }
  }
  if (phase === 'checking') {
    return { intent: 'wait', labelKey: '检查中…', disabled }
  }
  if (phase === 'downloading') {
    return {
      intent: 'wait',
      labelKey: '下载中 {percent}%',
      labelVars: { percent: upd?.percent ?? 0 },
      disabled
    }
  }
  // A version was found and its download is already under way. There is no
  // second transfer to start, so the button says so and does not offer a
  // press that would answer `{ ok: true }` without doing anything.
  if (phase === 'available') {
    return { intent: 'wait', labelKey: '正在后台下载', disabled }
  }
  return { intent: 'check', labelKey: '检查更新', disabled }
}
