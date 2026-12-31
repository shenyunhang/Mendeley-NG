/**
 * The paths that used to be able to answer "never".
 *
 * An Electron invoke, electron-updater's HttpExecutor and a custom protocol
 * handler have no deadline of their own. A stalled socket, a login page that
 * never loads or a PDF on a slow share left a promise pending with no error
 * phase, so the reader watched a spinner that could not be retried and a
 * second press adopted the same dead promise. These guards keep one clock on
 * each of those doors, and check that the resulting error still maps to one
 * actionable line rather than a raw Node message.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { classifyActionFailure, describeActionFailure } from '../src/lib/actionFailure'
import { IpcTimeoutError, raceWithTimeout } from '../src/lib/ipcTimeout'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { updateLine } from '../src/lib/updateText'
import { AUTH_TIMEOUT_MESSAGE, AUTH_TIMEOUT_MS } from '../shared/types'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('the updater cannot keep a dead promise in its single slot', () => {
  const updater = () => read('electron/main/updater.ts')

  it('puts a clock on both the check and the download', () => {
    const src = updater()
    expect(src).toContain('export const UPDATE_CHECK_TIMEOUT_MS')
    expect(src).toContain('export const UPDATE_DOWNLOAD_TIMEOUT_MS')
    expect(src).toContain('raceWithTimeout(')
    expect(src).toContain('autoUpdater.checkForUpdates(),')
    // The transfer is bound to a local `const` so the in-flight flag can be
    // released on the raw promise instead of on the race's loser.
    expect(src).toContain('const transfer = autoUpdater.downloadUpdate()')
    expect(src).toContain('settledWork(transfer)')
    expect(src).toContain('new IpcTimeoutError(UPDATE_CHECK_TIMEOUT_MS)')
    expect(src).toContain('new IpcTimeoutError(UPDATE_DOWNLOAD_TIMEOUT_MS)')
    expect(src).toContain('.catch((e: unknown) => reportUpdateError(e))')
  })

  it('a timeout is reported as a network cause, not a raw IPC string', () => {
    const err = new IpcTimeoutError(30_000)
    expect(classifyActionFailure(err)).toBe('network')
    const line = updateLine({ phase: 'error', message: err.message, current: '1.0.0' }, '1.0.0')
    expect(line?.key).toBe('更新失败：连不上网络，请检查连接后重试。')
    expect(makeTranslator('en')(line!.key)).toContain('connection')
    expect(describeActionFailure(err)).toBe('连不上网络，请检查连接后重试。')
  })

  it('the race releases its clock and keeps a late answer handled', async () => {
    let cleared = 0
    const clock = {
      set: (_fn: () => void, _ms: number) => 7,
      clear: () => { cleared++ }
    }
    await expect(raceWithTimeout(Promise.resolve('answer'), 10, () => new Error('late'), clock))
      .resolves.toBe('answer')
    expect(cleared).toBe(1)
    await expect(raceWithTimeout(new Promise<never>(() => {}), 10, () => new IpcTimeoutError(10), {
      set: (fn) => { fn(); return 1 },
      clear: () => {}
    })).rejects.toBeInstanceOf(IpcTimeoutError)
  })
})

describe('the PDF scheme answers a stalled local read', () => {
  const index = () => read('electron/main/index.ts')

  it('gives net.fetch a deadline and turns a rejection into a status', () => {
    const src = index()
    expect(src).toContain('protocol.handle(\'mendeley\', async (req) => {')
    expect(src).toContain('const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)')
    expect(src).toContain("req.signal.addEventListener('abort', cancel, { once: true })")
    expect(src).toContain('signal: ctl.signal')
    expect(src).toContain("return new Response('pdf unavailable', { status: 504 })")
    expect(src).toContain('cannot serve library PDF:')
    expect(src).toContain('const PDF_SERVE_TIMEOUT_MS')
  })
})

describe('the authorization window has a fourth way out', () => {
  const auth = () => read('electron/main/auth.ts')

  it('settles on a timer and clears it on every other exit', () => {
    const src = auth()
    expect(src).toContain('AUTH_TIMEOUT_MESSAGE, AUTH_TIMEOUT_MS')
    expect(src).toContain('clearTimeout(timer)')
    expect(src).toContain('const timer = setTimeout(')
    expect(src).toContain('timer.unref?.()')
    expect(AUTH_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000)
    expect(AUTH_TIMEOUT_MESSAGE).not.toMatch(/[\u4e00-\u9fff]/)
    // The window closing or the timer winning must also stop a code that is
    // still being exchanged from writing a token the reader was told failed.
    expect((src.match(/if \(settled\) return \{ ok: false, error: AUTH_CANCELLED_MESSAGE \}/g) ?? []))
      .toHaveLength(2)
    expect(src.indexOf('if (settled) return')).toBeLessThan(src.indexOf('const tok = await exchangeCode'))
  })

  it('the setup sheet names the timeout instead of a generic failure', () => {
    const app = read('src/components/WorkspaceRoute.tsx')
    expect(app).toContain('AUTH_TIMEOUT_MESSAGE')
    expect(app).toContain('authorizeDecision(')
    expect(app).toContain("decision.intent === 'timeout'")
    expect(app).toContain("translator('授权等待超时，请再试一次。')")
    expect(new Set(translatedKeys()).has('授权等待超时，请再试一次。')).toBe(true)
    expect(makeTranslator('en')('授权等待超时，请再试一次。')).toContain('timed out')
  })
})
