/**
 * What to do before there is anything to look at.
 *
 * The toolbar has an "import token" button and a "sync" button, and for a
 * while that was thought to be enough.  It is not: getting a token means
 * registering an application at dev.mendeley.com, and none of that is
 * discoverable from a button called 导入 token.
 *
 * It used to continue "running a script and pasting a code back into a
 * terminal".  Those two steps are gone: the app opens the authorization
 * window itself and catches the code on the way back, so what is left for
 * the reader to do is register an application, paste the two values it hands
 * out, and sign in once.  Registration cannot be removed — Mendeley has no
 * PKCE, and its implicit flow returns no refresh token — but that is one trip
 * to a web page rather than a trip to a terminal.
 *
 * The page is translated like the rest of the interface, and the protocol
 * details live behind a disclosure: they explain why the trip exists, but
 * they are not part of doing it.
 */
import { useEffect, useRef, useState } from 'react'
import { OAUTH_REDIRECT } from '../../shared/types'
import { COPIED_FEEDBACK_VISIBLE_MS } from '../lib/timing'
import { describeActionFailure } from '../lib/actionFailure'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import { useI18n } from '../lib/i18nContext'
import { MAX_CLOUD_CREDENTIAL_LENGTH } from '../../shared/ipcInputCaps'
import { clipInputText, inputCapMessage } from '../lib/inputCeiling'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { ignoreFailure, FAILURE } from '../../shared/failures'

interface Props {
  /** which thing is missing; one at a time, because three problems at once
   *  is not an instruction */
  step: 'token' | 'sync'
  busy: boolean
  /** resolves to a message to show next to the fields, or null on success */
  onAuthorize: (clientId: string, clientSecret: string) => Promise<string | null>
  onImportToken: () => void
  onSync: () => void
  onDismiss: () => void
}

export default function SetupGuide({
  step,
  busy,
  onAuthorize,
  onImportToken,
  onSync,
  onDismiss
}: Props) {
  const t = useI18n()
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [running, setRunning] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  /** A ref, not just state: two Enter presses in one frame share the render's
   *  `running` value, and each authorization call opens its own sign-in
   *  window. A second window left behind the first reads as a hang. */
  const runningRef = useRef(false)
  /** The same gap for the Redirect URL copy: two presses in one frame share
   *  no state, and whichever `copyText` lands last owns both the tooltip and
   *  the error line. The guide can also unmount as soon as the token arrives,
   *  so a late answer must not write into the next screen. */
  const copyingRef = useRef(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [copied])

  /** The two inputs share the main process's cap. Reaching it means a whole
   *  page was pasted instead of one token: say so under the fields rather
   *  than silently authorizing a truncated value. */
  const atCap =
    id.length >= MAX_CLOUD_CREDENTIAL_LENGTH ||
    secret.length >= MAX_CLOUD_CREDENTIAL_LENGTH

  const run = async () => {
    if (runningRef.current || busy || atCap || !id.trim() || !secret.trim()) return
    runningRef.current = true
    setErr(null)
    setRunning(true)
    try {
      const msg = await onAuthorize(id, secret)
      // The guide can unmount as soon as the token arrives, while the
      // authorization chain is still settling its first sync. A late
      // failure (or an offline-use press during the sign-in window) must
      // not write an error line onto the next screen.
      if (aliveRef.current && msg) setErr(msg)
    } catch (e) {
      if (aliveRef.current) setErr(describeActionFailure(e, t))
    } finally {
      runningRef.current = false
      if (aliveRef.current) setRunning(false)
    }
  }

  return (
    <div className="pane pane-mid">
      <div className="setup">
        {step === 'token' ? (
          <>
            <h2>{t('先接入你的 Mendeley 账号')}</h2>
            <p className="setup-once">
              {t('通常授权后会自动续期。若之前注册过应用，可以使用原来的 Client ID 和 Secret，不需要重新注册。')}
            </p>
            <p className="lede">
              {t('这个程序要一把能读你库的钥匙，而 Mendeley 没有「给某个应用授权」这种按钮：它的做法是让你在 dev.mendeley.com 上登记一个名字。')}
              <b>{t('这不是注册开发者账号，也不用写任何代码')}</b>
              {t('——页面上只有两个框要填，填完它给你两串字符，粘到下面就行。')}
            </p>
            <ol className="steps">
              <li>
                {t('到 dev.mendeley.com/myapps.html 注册一个应用，Redirect URL 填')}
                <button
                  type="button"
                  className="copyable"
                  title={copied ? t('已复制') : t('点击复制')}
                  aria-label={t('复制 Redirect URL')}
                  onClick={() => {
                    // The URL is the one thing the reader has to carry to a
                    // browser. A failed clipboard write must not claim 已复制
                    // and send them to the registration page empty-handed.
                    if (copyingRef.current) return
                    copyingRef.current = true
                    // A clipboard channel that never answered used to keep
                    // copyingRef closed for the rest of the guide with no
                    // failure line; the shared ceiling turns that into a
                    // retryable press like every other short local command.
                    void runBoundAcknowledgedAction(
                      () => window.api.copyText(OAUTH_REDIRECT),
                      '复制失败', t,
                      (message) => { if (aliveRef.current) setErr(message) }
                    ).then((ok) => {
                      if (aliveRef.current && ok) setCopied(true)
                    }).finally(() => { copyingRef.current = false }).catch((e: unknown) => {
                      // The finally arm releases the guard on every exit,
                      // but the promise it returns is a derived answer: a
                      // throwing reporter or the receipt state write would
                      // otherwise reach the app's unhandled-rejection banner
                      // for a copy that has already been reported.
                      ignoreFailure(FAILURE.redirectCopyTail, e)
                    })
                  }}
                >
                  {OAUTH_REDIRECT}
                </button>
                {/* The `aria-label` above wins over `title` as the accessible
                    name, so 「已复制」 in the tooltip was silent. An announced
                    status gives keyboard and screen-reader users the same
                    receipt the tooltip gives the mouse. */}
                <span className="sr-only" role="status">
                  {copied ? t('已复制') : ''}
                </span>
                {t('。注册完会拿到应用编号和应用密钥两串字符。')}
              </li>
              <li>
                {t('把这两个值填进下面，点「授权并接入」或按 Enter。会弹一个窗口让你登录并同意，同意完就好了——授权文件会自动放好，不用再回命令行。')}
              </li>
            </ol>
            {/* A real form so Enter in either field authorizes. Two pasted
                values then a keystroke is the natural end of this step;
                making the reader reach for the button with the mouse was one
                unnecessary move on the first screen they ever see. */}
            <form
              className="setup-auth"
              onSubmit={(e) => {
                e.preventDefault()
                void run()
              }}
            >
              <input
                className="setup-id"
                placeholder={t('应用编号')}
                aria-label={t('应用编号')}
                aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}
                title={t('注册应用页面上 Client ID 那一行')}
                spellCheck={false}
                autoComplete="off"
                maxLength={MAX_CLOUD_CREDENTIAL_LENGTH}
                aria-describedby={atCap ? 'setup-cred-cap-hint' : undefined}
                value={id}
                onChange={(e) => setId(clipInputText(e.target.value, MAX_CLOUD_CREDENTIAL_LENGTH).text)}
              />
              <input
                className="setup-id"
                type="password"
                placeholder={t('应用密钥')}
                aria-label={t('应用密钥')}
                aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}
                title={t('注册应用页面上 Secret 那一行')}
                spellCheck={false}
                autoComplete="off"
                maxLength={MAX_CLOUD_CREDENTIAL_LENGTH}
                aria-describedby={atCap ? 'setup-cred-cap-hint' : undefined}
                value={secret}
                onChange={(e) => setSecret(clipInputText(e.target.value, MAX_CLOUD_CREDENTIAL_LENGTH).text)}
              />
              <button
                type="submit"
                className="primary"
                disabled={busy || running || atCap || !id.trim() || !secret.trim()}
                aria-busy={running || busy || undefined}
              >
                {running || busy ? t('授权中…') : t('授权并接入')}
              </button>
            </form>
            {atCap && (
              <p id="setup-cred-cap-hint" className="setup-err" aria-live="off">
                {t('输入框只收这两个值本身。如果粘贴了整页内容，请只保留对应的那一串字符。')}
                {/* The visible line explains what went wrong; the described
                    value names the ceiling itself for a screen reader that
                    has reached either of the two fields. */}
                <span className="sr-only">
                  {inputCapMessage(t, t('这段内容'), MAX_CLOUD_CREDENTIAL_LENGTH)}
                </span>
              </p>
            )}
            {err && <p className="setup-err" role="alert">{err}</p>}
            <div className="setup-actions">
              <button
                disabled={busy || running}
                aria-busy={running || busy || undefined}
                onClick={onImportToken}
              >
                {t('选择已有的授权文件')}
              </button>
              <button onClick={onDismiss}>{t('先离线使用（可以导入 PDF）')}</button>
            </div>
            <details className="setup-tech">
              <summary>{t('技术细节（不接入账号也可以先看）')}</summary>
              <p className="foot">
                {t('为什么非要这一步：Mendeley 的 OAuth 没有 PKCE，implicit 流程又不给 refresh token（access token 约一小时就过期），所以只有这条路能拿到一把不会一小时就失效的钥匙。')}
                <br />
                {t('不想把应用密钥粘进输入框，也可以在项目目录里跑')}
                <code>node scripts/get-token.mjs &lt;client_id&gt; &lt;client_secret&gt;</code>
                {t('——那条路会写出一个 token.json，用上面的按钮选中它就行。已经放好的 token 不用导入：应用会自动在')}
                <code>&lt;userData&gt;/token.json</code>
                {t('、')}
                <code>&lt;userData&gt;/mendeley-token.json</code>
                {t('，以及环境变量')}
                <code>MENDELEY_TOKEN_PATH</code>
                {t('指向的位置找。')}
              </p>
            </details>
          </>
        ) : (
          <>
            <h2>{t('库还是空的')}</h2>
            <p className="lede">
              {t('授权文件已经有了。同步一次，把云端的文献拉到本地缓存——之后每次启动只要几秒，只有第一次要把整个库搬过来。')}
            </p>
            <div className="setup-actions">
              <button className="primary" disabled={busy} aria-busy={busy || undefined} onClick={onSync}>
                {busy ? t('同步中…') : t('同步云端')}
              </button>
              <button onClick={onDismiss}>{t('以后再说')}</button>
            </div>
            <p className="foot">
              {t('也可以先拖几个 PDF 进来，或者用「按标识符添加」按 DOI / arXiv id 建条目——这些不需要先同步。')}
            </p>
          </>
        )}
      </div>
    </div>
  )
}
