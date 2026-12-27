import type { UpdateState } from '../../shared/types'
import { classifyActionFailure } from './actionFailure'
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
type UpdatePhase = UpdateState['phase']

/** A dictionary key and the values for its `{name}` placeholders. */
interface UpdateLine {
  key: string
  vars?: Record<string, string | number>
}

type LineFn = (upd: UpdateState, current: string) => UpdateLine | null

/** One actionable sentence per cause, shared by the status row and settings. */
const UPDATE_ERROR_LINE: Record<ReturnType<typeof classifyActionFailure>, string> = {
  auth: '更新失败：账号授权已失效，请重新授权后再试。',
  network: '更新失败：连不上网络，请检查连接后重试。',
  file: '更新失败：文件读写失败，请检查磁盘空间或权限后重试。',
  other: '更新失败，请稍后重试。'
}

/** Wording for every phase, once.  `idle` says nothing, which both views
 *  honour by rendering no update line at all. */
const UPDATE_LINE: Record<UpdatePhase, LineFn> = {
  idle: () => null,
  checking: (_upd, current) =>
    current
      ? { key: '检查更新…（当前 {current}）', vars: { current } }
      : { key: '检查更新…' },
  // 'available' only means a version was found.  Main starts the download
  // from that same event, so the line has to say a transfer is under way:
  // "go and download it" would send the reader looking for a button that no
  // longer does anything.
  available: (upd, current): UpdateLine =>
    current && upd.version
      ? {
          key: '新版本 {version}（当前 {current}），正在后台下载',
          vars: { version: upd.version, current }
        }
      : {
          key: '发现新版本 {version}，正在后台下载',
          vars: { version: upd.version ?? '' }
        },
  'not-available': (_upd, current) =>
    current
      ? { key: '已是最新版本（当前 {current}）', vars: { current } }
      : { key: '已是最新版本' },
  downloading: (upd): UpdateLine =>
    upd.version
      ? {
          key: '正在后台下载 {version} {percent}%',
          vars: { version: upd.version, percent: upd.percent ?? 0 }
        }
      : { key: '正在后台下载 {percent}%', vars: { percent: upd.percent ?? 0 } },
  downloaded: (upd, current): UpdateLine =>
    upd.version && current
      ? {
          key: '{version} 已就绪（当前 {current}），重启安装',
          vars: { version: upd.version, current }
        }
      : upd.version
        ? { key: '{version} 已就绪，重启安装', vars: { version: upd.version } }
        : { key: '安装并重启…' },
  // An updater exception is a Node/electron-updater string: `ENOTFOUND`, a
  // stack fragment, a path into the app bundle. Printing it used to make the
  // one line a reader acts on unreadable (and impossible to translate). The
  // cause is classified instead, so the line names one thing to try; the raw
  // message stays in `title` for whoever needs it.
  error: (upd) => ({ key: UPDATE_ERROR_LINE[classifyActionFailure(upd.message)] }),
  // The main-process explanation carries a version and the reason, both of
  // which are worth keeping in the tooltip. The line itself is one short
  // answer in the interface language.
  unsupported: () => ({ key: '当前版本不支持自动更新' })
}

/**
 * The one extra sentence the accessibility tree may hear about an update.
 *
 * `upd.message` is written by the main process for the log and the smoke
 * run: an electron-updater exception (`ENOTFOUND`, a stack fragment, a path
 * inside the app bundle) or a Chinese note about why this build cannot
 * update. It belongs in the diagnostic tooltip, not in `aria-describedby` --
 * a screen reader used to announce that raw text in whichever language the
 * reader had not chosen. The `error` phase needs no description at all:
 * `UPDATE_ERROR_LINE` has already classified the cause into the visible
 * sentence, so repeating it would be the second announcement of one line.
 */
export function updateDetailKey(upd: UpdateState | null | undefined): string | null {
  if (!upd?.message) return null
  if (upd.phase === 'unsupported') {
    return '自动更新只在打包安装后的版本可用，开发模式与演示模式不支持。'
  }
  return null
}

/** The line to show, or null when the phase has nothing to say. */
export function updateLine(
  upd: UpdateState | null | undefined,
  current: string
): UpdateLine | null {
  if (!upd) return null
  return UPDATE_LINE[upd.phase](upd, current)
}

/** The sentence a live region may announce once per phase.
 *
 *  `downloading` pushes `percent` on every progress event while the phase
 *  does not move. A region that carries the visible line re-announces the
 *  whole sentence (and any button inside it) dozens of times during one
 *  background download. The percent stays on the visible row, where a
 *  progressbar-like counter belongs; the announced line says the stage in
 *  a key the dictionary already translates. Every other phase keeps the
 *  visible wording, so the spoken and shown answers cannot drift.
 */
export function updateSpokenLine(
  upd: UpdateState | null | undefined,
  current: string
): UpdateLine | null {
  if (!upd) return null
  if (upd.phase === 'downloading') return { key: '正在后台下载' }
  return updateLine(upd, current)
}

/**
 * The two phases during which the update button is disabled. The settings
 * sheet and the toolbar's "more" item each had their own copy of the test;
 * the label changes in both, so `aria-busy` has to use the same enumeration
 * or a screen reader hears "checking" while the button claims to be idle.
 */
export function updateBusy(upd: UpdateState | null | undefined): boolean {
  return upd?.phase === 'checking' || upd?.phase === 'downloading'
}

/** Which update lines retire on their own.  Only the answer to a manual
 * "check for updates" press is prose with nothing left to do; a download, an
 * error or an installer waiting to be run has to stay until the reader acts.
 * A named rule rather than a condition buried in an effect, so the phases
 * that must persist are testable.
 */
export function updateIdleDelayMs(phase: UpdatePhase | undefined): number | null {
  return phase === 'not-available' ? UPDATE_NOT_AVAILABLE_VISIBLE_MS : null
}
