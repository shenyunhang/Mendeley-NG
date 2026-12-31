/**
 * The authorization-code flow, done inside the app.
 *
 * Getting a token used to be three pieces of manual carrying: copy a URL out
 * of a terminal into a browser, copy the `code` out of the address bar back
 * into the terminal, then go and find the file the script wrote.  Two of
 * those three are pure carrying, and the third is only work because the file
 * is not where the app looks.
 *
 * What cannot be avoided is the registration.  Mendeley offers three flows
 * and none of them fits a desktop app that wants to keep working tomorrow:
 * there is no PKCE, so the code flow needs a client_secret; and the implicit
 * flow returns no refresh token at all — an access token lasts about an hour
 * and then the reader has to authorise again.  So the steps that remain are
 * "register an application" and "type the two values in".
 *
 * The redirect lands on http://localhost:8080/, and nothing is listening
 * there.  The navigation is cancelled before it is made, so the reader never
 * sees the "this site cannot be reached" page that used to be the part of the
 * instructions people got stuck on.
 */
import { BrowserWindow } from 'electron'
import { FAILURE, ignoreFailure } from '../../shared/failures'
import { ipcErrorText } from '../../shared/errorAnswer'
import { isSafeExternalUrl } from '../../shared/externalUrl'
import { isWithinLength, MAX_CLOUD_CREDENTIAL_LENGTH } from '../../shared/ipcInputCaps'
import { CLOUD_INPUT_REFUSED, isCloudCredentialAllowed } from '../../shared/ipcInputCaps'
import { AUTH_CANCELLED_MESSAGE, AUTH_TIMEOUT_MESSAGE, AUTH_TIMEOUT_MS, OAUTH_REDIRECT } from '../../shared/types'
import { exchangeCode, saveToken, type Token } from './mendeley'
import { resetClient } from './library'
import { getWin } from './window'

const AUTH_URL = 'https://api.mendeley.com/oauth/authorize'

type AuthResult = { ok: true } | { ok: false; error: string }

/** Only this origin is ours.  Mendeley navigates its own login pages while
 *  signing in and every one of those has to be left alone. */
const REDIRECT_ORIGIN = new URL(OAUTH_REDIRECT).origin

function authorizeUrl(clientId: string): string {
  return (
    `${AUTH_URL}?client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT)}` +
    '&response_type=code&scope=all'
  )
}

/** An institutional SSO page can legitimately open one popup. Eight native
 *  windows is already far past what any login flow needs; beyond that the
 *  attempt is misbehaving and further windows should be denied rather than
 *  accumulating BrowserWindows, their `closed` listeners and Set entries for
 *  the remaining ten minutes of the attempt. */
const MAX_AUTH_POPUPS = 8

/** `auth:authorize` is an invoke, not a button the app can disable: a second
 *  invoke after a renderer timeout, from another window or from devtools
 *  cannot be cancelled client-side (`raceWithTimeout` does not cancel an
 *  invoke). Without a main-process gate each one used to open another 10
 *  minute BrowserWindow, timer and set of SSO popups. The first attempt owns
 *  the answer; everyone else shares it — but only when the credentials are
 *  the same. `swap` closes over the first attempt's id and secret when it
 *  exchanges the code and writes the token, so sharing the answer with a
 *  corrected second invoke would report success for an account it never
 *  signed in. The key is the same idea `resolveAnswerKey` uses for flights. */
let activeAuth: { key: string; promise: Promise<AuthResult> } | null = null

export async function authorize(
  clientId: string,
  clientSecret: string
): Promise<AuthResult> {
  const id = clientId.trim()
  const secret = clientSecret.trim()
  if (!id || !secret) return { ok: false, error: 'client_id 和 client_secret 都要填' }
  // `auth:authorize` asks `isCloudCredentialAllowed` before calling here,
  // but the credential also becomes the in-flight identity key and the
  // `loadURL` parameter. Give the exported function its own door, with the
  // same refusal text the IPC door already answers with.
  if (!isCloudCredentialAllowed(id, secret)) return { ok: false, error: CLOUD_INPUT_REFUSED }
  const key = id + '\u0000' + secret
  const held = activeAuth
  if (held) {
    if (held.key !== key) return { ok: false, error: '已有授权在进行中' }
    return held.promise
  }
  const run = openAuthorizationWindow(id, secret)
  const slot = { key, promise: run }
  activeAuth = slot
  try {
    return await run
  } finally {
    if (activeAuth === slot) activeAuth = null
  }
}

function openAuthorizationWindow(id: string, secret: string): Promise<AuthResult> {
  const parent = getWin()
  const win = new BrowserWindow({
    width: 940,
    height: 720,
    title: '授权 Mendeley',
    autoHideMenuBar: true,
    // parented so it stays in front of the library and closes with it; a
    // window that can drift behind the app it belongs to reads as a hang
    ...(parent ? { parent } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // this window loads a page written by somebody else
      sandbox: true
    }
  })

  return new Promise<AuthResult>((resolve) => {
    let settled = false
    /** An institutional SSO popup is allowed below, so it belongs to this
     *  authorization attempt: leaving it open after success, timeout or a
     *  closed main window keeps a logged-in OAuth origin alive with nobody
     *  watching it. */
    const popups = new Set<BrowserWindow>()
    /** Three ways out and only one of them succeeds; the first one wins and
     *  the window goes away whichever it is. */
    const finish = (r: AuthResult) => {
      if (settled) return
      settled = true
      // The answer has to be published even if a window is destroyed between
      // `isDestroyed()` and `close()`. `settled` is set first, so the catch
      // that already wraps `swap` cannot resolve a second time; leaving
      // `resolve` at the end of a throwing teardown used to leave the main
      // promise pending forever, with `activeAuth` still set and every later
      // authorize invoke sharing that hang.
      try {
        clearTimeout(timer)
        for (const child of popups) {
          try {
            if (!child.isDestroyed()) child.close()
          } catch (e) {
            ignoreFailure(FAILURE.workerCleanup, e)
          }
        }
        popups.clear()
        // `closed` fires after the window is destroyed, so `webContents` is
        // only reachable on the other three exits.
        if (!win.isDestroyed()) {
          // `finish` is called from a will-navigate / will-redirect listener,
          // so closing the window does not retire those listeners immediately:
          // a navigation still queued on the closing window can call `swap`
          // once more (settled catches it, but the listener stays live until
          // the webContents is collected). Drop all four registrations on the
          // same exit that denies new popups.
          try {
            win.webContents.removeAllListeners('will-navigate')
            win.webContents.removeAllListeners('will-redirect')
            win.webContents.removeAllListeners('did-create-window')
            win.removeAllListeners('closed')
            win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
            win.close()
          } catch (e) {
            ignoreFailure(FAILURE.workerCleanup, e)
          }
        }
      } finally {
        resolve(r)
      }
    }
    /** A login page that never loads, or a window left open while the reader
     *  walks away, used to keep the invoke pending with no answer at all: the
     *  setup sheet sat on "授权中…" forever.  The clock is the fourth way out
     *  of the promise, alongside swap, close and loadURL failing. */
    const timer = setTimeout(
      () => finish({ ok: false, error: AUTH_TIMEOUT_MESSAGE }),
      AUTH_TIMEOUT_MS
    )
    timer.unref?.()

    const swap = async (code: string): Promise<AuthResult> => {
      // The timer is one of four ways out. Once it (or the window closing)
      // has settled the promise, a code that arrives late must not still
      // write a token and replace the client: the reader was told the
      // authorisation failed, so the next start using those credentials
      // would be a surprise. `finish` ignores late answers; this stops
      // their side effects at the two places they could happen.
      if (settled) return { ok: false, error: AUTH_CANCELLED_MESSAGE }
      try {
        const tok = await exchangeCode(code, id, secret, OAUTH_REDIRECT)
        if (settled) return { ok: false, error: AUTH_CANCELLED_MESSAGE }
        if (!tok.access_token) {
          return { ok: false, error: '换到的 token 里没有 access_token' }
        }
        resetClient(saveToken(tok), tok as Token)
        return { ok: true }
      } catch (e) {
        return { ok: false, error: ipcErrorText(e) }
      }
    }

    /** The redirect is an external answer: the URL string is parsed on the
     *  main thread and its `code` is copied into a URLSearchParams POST body.
     *  Both use the ceilings their sibling doors already declare — the shell
     *  URL length for the former, the credential length for the latter — so
     *  a login page cannot turn one navigation into an unbounded body. */
    const onNavigation = (e: { preventDefault: () => void }, url: string) => {
      if (!isSafeExternalUrl(url)) return
      let u: URL
      try {
        u = new URL(url)
      } catch {
        return
      }
      if (u.origin !== REDIRECT_ORIGIN) return
      e.preventDefault()
      const code = u.searchParams.get('code')
      if (!code) {
        // error_description is a query parameter from the redirect, not a
        // local diagnostic. It reaches AuthResult.error, the failure line
        // and the copyable failure text, so it needs the same 300-character
        // answer ceiling as the other three terminal arms of this flow.
        finish({
          ok: false,
          error: ipcErrorText(
            u.searchParams.get('error_description') ??
            u.searchParams.get('error') ??
            'Mendeley 没有返回 code'
          )
        })
        return
      }
      // `finish` closes the auth window and is exception-safe, so a window
      // destroyed between the `isDestroyed()` check and `close()` cannot turn
      // a successful token swap into a rejected derived promise and an
      // unrelated "operation failed" line. `finish` is idempotent, so the
      // same terminal answer is the honest catch here as it is for `loadURL`.
      // A `code` past the credential ceiling would become an unbounded
      // URLSearchParams body in exchangeCode. Answer at this terminal door
      // instead of leaving the setup sheet on "授权中…" until the timeout.
      if (!isWithinLength(code, MAX_CLOUD_CREDENTIAL_LENGTH)) {
        finish({ ok: false, error: ipcErrorText('authorization code too long') })
        return
      }
      void swap(code).then(finish).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))
    }

    // A 302 from the authorize endpoint comes through will-redirect; a page
    // that navigates itself comes through will-navigate.  Listening to only
    // one of them is the kind of thing that works for a year and then does
    // not, so both are handled by the same function.
    win.webContents.on('will-navigate', onNavigation)
    win.webContents.on('will-redirect', onNavigation)

    // institutional single sign-on opens a popup; refusing it would make
    // signing in impossible on exactly the accounts that need it. Allowing
    // *unbounded* popups would let a login page hold an arbitrary number of
    // live OAuth-origin windows for the whole 10 minute attempt.
    win.webContents.setWindowOpenHandler(() =>
      popups.size >= MAX_AUTH_POPUPS
        ? { action: 'deny' }
        : {
            action: 'allow',
            overrideBrowserWindowOptions: { autoHideMenuBar: true }
          }
    )
    win.webContents.on('did-create-window', (child: BrowserWindow) => {
      // `popups.size` is checked before `did-create-window` fires, but a
      // burst of opens can all pass it. The second gate is at the point the
      // window actually exists, so the ceiling cannot be raced.
      if (popups.size >= MAX_AUTH_POPUPS) {
        // `finish()` wraps the same `close()` in this named arm: the window
        // can be destroyed between `isDestroyed()` and `close()`. An escape
        // from an event listener leaves the attempt unsettled until the
        // 10-minute clock, with its timer and four listeners still live.
        try {
          if (!child.isDestroyed()) child.close()
        } catch (e) {
          ignoreFailure(FAILURE.workerCleanup, e)
        }
        return
      }
      popups.add(child)
      child.once('closed', () => popups.delete(child))
    })

    win.on('closed', () => finish({ ok: false, error: AUTH_CANCELLED_MESSAGE }))

    win.loadURL(authorizeUrl(id)).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))
  })
}
