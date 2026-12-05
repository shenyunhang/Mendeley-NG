/**
 * What a failed sync means.
 *
 * The app is local-first on purpose: reading, searching, marking and
 * exporting never touch the network, and only three things ever do.  But the
 * message shown when one of those three failed used to be the same for every
 * cause, and it advised importing a token — which is wrong advice for the one
 * failure a reader is most likely to meet, and which says nothing about the
 * library still sitting on the screen, fully usable, in front of them.
 *
 * So the failure is read before it is reported.  The distinction that matters
 * is not technical but practical: is this something the reader can fix (their
 * credential expired, so go and authorise again), something they cannot (the
 * network, or Mendeley's API, is not answering), or something neither.  And
 * in all three cases the second half of the message is the same, because it
 * is the half the reader is actually worried about: their papers are still
 * here, and this program was built so that they would be.
 */

import type { Library } from '../../shared/types'
import { makeTranslator } from './i18n'

export type LocalLibraryRead =
  | { phase: 'loading' | 'unavailable' | 'failed' }
  | { phase: 'ready'; library: Library }

/** null 只表示这次没读到快照，不能断定是首次启动，更不能据此写一个空库。 */
export function createLocalLibraryReader(
  load: () => Promise<Library | { error: string } | null>,
  publish: (result: LocalLibraryRead) => void
) {
  let generation = 0
  return {
    async read() {
      const mine = ++generation
      publish({ phase: 'loading' })
      let reply: Library | { error: string } | null
      try {
        reply = await load()
      } catch {
        if (mine === generation) publish({ phase: 'failed' })
        return
      }
      if (mine !== generation) return
      if (reply === null) publish({ phase: 'unavailable' })
      else if ('error' in reply) publish({ phase: 'failed' })
      else publish({ phase: 'ready', library: reply })
    },
    cancel() { generation++ }
  }
}

/** 有文献就直接显示；没有可读快照时优先提供本地重试，不强制接入账号。 */
export function libraryStartView(
  phase: LocalLibraryRead['phase'], count: number, hasToken: boolean | null, showSetup: boolean | null
) {
  if (count > 0) return 'list'
  if (phase === 'loading' || phase === 'failed') return phase
  if (hasToken !== null && (showSetup ?? (hasToken && phase === 'ready'))) {
    return hasToken ? 'sync' : 'token'
  }
  return phase === 'ready' ? 'empty' : 'unavailable'
}

export type SyncFailureKind = 'auth' | 'network' | 'other'

/** Node reports an unreachable host as a bare `fetch failed`, with the real
 *  reason one level down in `cause`; the string that reaches the renderer is
 *  whichever of the two survived being turned into a message. */
const NETWORK = [
  'fetch failed',
  'getaddrinfo',
  'enotfound',
  'eai_again',
  'econnrefused',
  'econnreset',
  'etimedout',
  'ehostunreach',
  'enetunreach',
  'network',
  'socket',
  'offline'
]

const AUTH = /\b(?:no_token|401|403|invalid_grant|invalid_client|re-authorisation|unauthori[sz]ed)\b/i
const zh = makeTranslator('zh')

export interface ManualSyncError { reason: string; full: boolean }

/**
 * The message to show when a sync did not happen.
 *
 * `docs` is how many papers are on screen either way — the number that turns
 * "同步失败" from a verdict on the program into a fact about one of its three
 * network calls.
 */
export function describeSyncFailure(
  msg: string,
  docs: number,
  t = zh
): { kind: SyncFailureKind; text: string } {
  const low = String(msg ?? '').toLowerCase()
  const here = docs > 0
    ? t('本地这 {n} 篇照常能用，浏览条目和阅读已下载的 PDF 不经过网络。', { n: docs })
    : t('当前没有已加载的本地文献。')
  const kind = AUTH.test(low) ? 'auth' : NETWORK.some((k) => low.includes(k)) ? 'network' : 'other'
  const reason = kind === 'auth' ? t('账号未授权或授权已失效。请重新授权后再同步。')
    : kind === 'network' ? t('连不上 Mendeley，请检查网络后重试。')
    : t('同步失败：{reason}。', { reason: msg })
  return { kind, text: `${reason} ${here}` }
}
