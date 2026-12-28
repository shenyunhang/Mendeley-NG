/**
 * What a failed action says to the reader.
 *
 * Both ends of an IPC call can fail: the main process answers with an
 * `{ error }` object, or the call itself rejects with a Node error, a pdf.js
 * exception, or a bare `fetch failed`. Showing that string was the quick way
 * to be honest, but it put `ENOENT`, `InvalidPasswordException` and the names
 * of internal files into the one line a reader looks at to decide what to do
 * next. The advice was also wrong half the time: a network failure invited
 * them to re-authorise, and a file failure invited them to check the network.
 *
 * So the cause is classified, and the reader gets a short sentence with one
 * thing they can actually try. The original text is still available through
 * `failureDetail` for the console, a `title` attribute, or the smoke log —
 * just not as the message itself.
 *
 * Nothing here changes application state; callers still decide whether the
 * local work stands.
 */

import { errorDetail } from '../../shared/errorDetail'
import { MAX_IPC_ERROR_TEXT } from '../../shared/errorAnswer'
import { makeTranslator, type Translator } from './i18n'

export type ActionFailureKind = 'auth' | 'network' | 'file' | 'other'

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
  'offline',
  // AbortSignal.timeout rejects with a TimeoutError; a request the cloud
  // never answered is a network failure, so it has to get the "check your
  // connection" advice rather than the generic "try again later".
  'timeout',
  'timed out',
  'aborted'
]

const AUTH = /\b(?:no_token|401|403|invalid_grant|invalid_client|re-authorisation|unauthori[sz]ed)\b/i

const FILE = [
  'enoent',
  'eacces',
  'eperm',
  'enospc',
  'eisdir',
  'enotempty',
  'ebusy',
  'exdev',
  'erofs'
]

const zh = makeTranslator('zh')

/** The technical text, for logs and tooltips only. Never the visible line.
 *  The shared rule is also what the two IPC size gates read, so a wrapped
 *  verdict is classified the same way on both sides of the boundary. */
export function failureDetail(error: unknown): string {
  // `{ error }` answers are capped by `ipcErrorText` on the main side, but a
  // handler that throws reaches the renderer as an ipcRenderer-wrapped
  // rejection, and `errorDetail` peels the whole message out of it. That
  // string then feeds `.toLowerCase()`, the AUTH regex, eighteen `includes`
  // scans, a tooltip, React state and every console line below. Bound it
  // with the same ceiling the main process uses, before any of that work:
  // every classifier marker and every real one-line diagnostic is far below
  // 300 characters. [推断] No telemetry behind the room.
  return errorDetail(error).slice(0, MAX_IPC_ERROR_TEXT)
}

export function classifyActionFailure(error: unknown): ActionFailureKind {
  const low = failureDetail(error).toLowerCase()
  if (!low) return 'other'
  if (AUTH.test(low)) return 'auth'
  if (NETWORK.some((k) => low.includes(k))) return 'network'
  if (FILE.some((k) => low.includes(k))) return 'file'
  return 'other'
}

/** One actionable sentence for a failed action, in the interface language. */
export function describeActionFailure(error: unknown, t: Translator = zh): string {
  switch (classifyActionFailure(error)) {
    case 'auth':
      return t('账号授权已失效，请重新授权后再试。')
    case 'network':
      return t('连不上网络，请检查连接后重试。')
    case 'file':
      return t('文件读写失败，请检查文件权限或磁盘空间后重试。')
    default:
      return t('操作没能完成，请稍后重试。')
  }
}

/** `setErr` and friends take a string; this keeps the raw detail out of it.
 *  The separator follows the language of the finished line: an English
 *  failure used to read "Export failed：Check the connection", with a
 *  full-width colon left over from the Chinese sentence shape. */
export function friendlyError(error: unknown, what: string, t: Translator = zh): string {
  const description = describeActionFailure(error, t)
  const cjk = /[\u3400-\u9fff]/
  const colon = cjk.test(what) || cjk.test(description) ? '：' : ': '
  return `${what}${colon}${description}`
}
