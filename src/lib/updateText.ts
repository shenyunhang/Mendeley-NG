import type { UpdateState } from '../../shared/types'
import { UPDATE_NOT_AVAILABLE_VISIBLE_MS } from './timing'

/**
 * The one place that turns an UpdateState into the line the reader sees.  The
 * toolbar and the settings panel used to keep two copies of this mapping and
 * they drifted apart ("检查更新…" here, "正在检查…" there; "更新失败" here,
 * "检查更新失败" there).  One copy means a phase added to the type has one
 * wording to write, and both views always say the same thing about the same
 * state.
 *
 * The result is a translation key plus its variables, not a finished sentence:
 * the caller renders it with `t(key, vars)`.  Interpolating here used to hand
 * `t()` a whole Chinese sentence that was never a dictionary key, so every
 * update line stayed Chinese in English mode.  Chinese mode still returns the
 * key verbatim, so the two views (and the Chinese DOM) are unchanged.
 *
 * `current` is the version that is running.  It is a plain argument rather
 * than read off `upd.current`, so the toolbar (which takes the number from the
 * state) and the settings panel (which is handed the app version) can each
 * supply the number they already had.  Nothing here imports React: it is a
 * pure function of its two inputs, and the caller owns the colour.
 */

/** The single phase enumeration, taken from shared/types.ts. */
export type UpdatePhase = UpdateState['phase']

/** A dictionary key and the values for its `{name}` placeholders. */
export interface UpdateLine {
  key: string
  vars?: Record<string, string | number>
}

type LineFn = (upd: UpdateState, current: string) => UpdateLine | null

/** Wording for every phase, once.  `idle` says nothing, which both views
 *  honour by rendering no update line at all. */
const UPDATE_LINE: Record<UpdatePhase, LineFn> = {
  idle: () => null,
  checking: (_upd, current) =>
    current
      ? { key: '检查更新…（当前 {current}）', vars: { current } }
      : { key: '检查更新…' },
  // 'available' only means a version was found.  autoDownload is off, so
  // nothing is transferred until the reader picks the download command in
  // 更多 or the settings sheet; wording that says otherwise reads as a
  // download that never happened.
  available: (upd, current): UpdateLine =>
    current && upd.version
      ? {
          key: '新版本 {version}（当前 {current}），在「更多」或设置里下载',
          vars: { version: upd.version, current }
        }
      : {
          key: '发现新版本 {version}，在「更多」或设置里下载',
          vars: { version: upd.version ?? '' }
        },
  'not-available': (_upd, current) =>
    current
      ? { key: '已是最新版本（当前 {current}）', vars: { current } }
      : { key: '已是最新版本' },
  downloading: (upd): UpdateLine =>
    upd.version
      ? {
          key: '下载 {version} {percent}%',
          vars: { version: upd.version, percent: upd.percent ?? 0 }
        }
      : { key: '下载中 {percent}%', vars: { percent: upd.percent ?? 0 } },
  downloaded: (upd, current): UpdateLine =>
    upd.version && current
      ? {
          key: '{version} 已就绪（当前 {current}），重启安装',
          vars: { version: upd.version, current }
        }
      : upd.version
        ? { key: '{version} 已就绪，重启安装', vars: { version: upd.version } }
        : { key: '安装并重启…' },
  error: (upd) => ({
    key: '更新失败：{message}',
    vars: { message: upd.message ?? '未知错误' }
  }),
  // The raw message is the whole line here, so it is the key itself; a
  // runtime string has no dictionary entry and falls back to itself.
  unsupported: (upd) =>
    upd.message
      ? { key: '{message}', vars: { message: upd.message } }
      : { key: '当前环境不支持更新' }
}

/** The line to show, or null when the phase has nothing to say. */
export function updateLine(
  upd: UpdateState | null | undefined,
  current: string
): UpdateLine | null {
  if (!upd) return null
  return UPDATE_LINE[upd.phase](upd, current)
}

/**
 * Which update lines retire on their own.  Only the answer to a manual
 * "check for updates" press is prose with nothing left to do; a download, an
 * error or an installer waiting to be run has to stay until the reader acts.
 * A named rule rather than a condition buried in an effect, so the phases
 * that must persist are testable.
 */
export function updateIdleDelayMs(phase: UpdatePhase | undefined): number | null {
  return phase === 'not-available' ? UPDATE_NOT_AVAILABLE_VISIBLE_MS : null
}
