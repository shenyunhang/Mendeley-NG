import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * electron-updater emits its outcomes globally, with no id tying them to a
 * particular checkForUpdates call. The single-slot activeCheck lets a quiet
 * start-up check be reported as a loud button press and let one run's events
 * overwrite another's updateAvailable. These cases drive overlapping checks,
 * and add the automatic download: update-available must start exactly one
 * transfer, a quiet cycle must stay quiet until an installer is staged, and
 * quitting still needs a press (or the next app quit) rather than a timer.
 * Later cases cover the whole-state replay, one terminal answer per cycle,
 * the full cycle reset and a push that throws on the way to the window.
 * Every stub is on the input side.
 */
const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  const state = {
    states: [] as Record<string, unknown>[],
    checks: 0,
    downloads: 0,
    installs: 0,
    downloadError: null as unknown,
    checkError: null as unknown,
    throwOnEmit: false,
    transfer: null as Promise<string[]> | null,
    resolveCheck: null as null | ((r: unknown) => void),
    emitter: null as null | import('node:events').EventEmitter
  }
  const listeners = new Map<string, (event: { reply: (...args: unknown[]) => void }) => void>()
  return { handlers, state, listeners }
})

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', isPackaged: true },
  ipcMain: {
    on: stub.listeners.set.bind(stub.listeners),
    handle: (channel: string, fn: (...a: unknown[]) => unknown) => {
      stub.handlers.set(channel, fn)
    }
  }
}))

vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('node:events')
  const emitter = new EventEmitter()
  stub.state.emitter = emitter
  const slots = emitter as unknown as { checkForUpdatesPromise?: Promise<unknown> }
  Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: () => {
      stub.state.checks++
      // Mirror electron-updater's own dedupe so a stalled, timed-out check
      // cannot be silently adopted by the next press.
      const held = slots.checkForUpdatesPromise
      if (held) return held
      const promise = stub.state.checkError
        ? Promise.reject(stub.state.checkError)
        : new Promise((res) => {
          stub.state.resolveCheck = res
        })
      slots.checkForUpdatesPromise = promise
      return promise
    },
    downloadUpdate: () => {
      stub.state.downloads++
      return stub.state.downloadError
        ? Promise.reject(stub.state.downloadError)
        : stub.state.transfer ?? Promise.resolve([])
    },
    quitAndInstall: () => {
      stub.state.installs++
    }
  })
  return { autoUpdater: emitter }
})

const emitter = () =>
  stub.state.emitter as unknown as import('node:events').EventEmitter & {
    autoDownload: boolean
    autoInstallOnAppQuit: boolean
    checkForUpdatesPromise: Promise<unknown> | null
    downloadPromise: Promise<unknown> | null
  }

beforeAll(async () => {
  const { initUpdater } = await import('../electron/main/updater')
  initUpdater((s) => {
    if (stub.state.throwOnEmit) throw new Error('webContents.send on a destroyed window')
    stub.state.states.push(s as unknown as Record<string, unknown>)
  })
})

beforeEach(async () => {
  // The updater keeps module-level flags. A tick lets a fire-and-forget
  // download from the previous case settle, and checking-for-update runs the
  // full cycle reset so install, deferral and replay cannot borrow state from
  // another case.
  await new Promise((r) => setTimeout(r, 0))
  stub.state.states.length = 0
  stub.state.checks = 0
  stub.state.downloads = 0
  stub.state.installs = 0
  stub.state.downloadError = null
  stub.state.checkError = null
  stub.state.throwOnEmit = false
  stub.state.transfer = null
  stub.state.resolveCheck = null
  emitter().checkForUpdatesPromise = null
  emitter().downloadPromise = null
  emitter().emit('checking-for-update')
  stub.state.states.length = 0
})

function check(quiet?: boolean): Promise<unknown> {
  const h = stub.handlers.get('updater:check')!
  return Promise.resolve(h(null, quiet))
}

function download(): Promise<unknown> {
  const h = stub.handlers.get('updater:download')!
  return Promise.resolve(h(null))
}

function install(): unknown {
  return stub.handlers.get('updater:install')!(null)
}

function defer(): unknown {
  return stub.handlers.get('updater:defer')!(null)
}

function subscribe(): Record<string, unknown> | undefined {
  const reply = vi.fn()
  stub.listeners.get('updater:subscribed')!({ reply })
  return reply.mock.calls[0]?.[1] as Record<string, unknown> | undefined
}

describe('updater:check in-flight ownership', () => {
  it('starts only one check, and a manual press adopts it loudly', async () => {
    const a = check(true) // quiet start-up check, still in flight
    const b = check(false) // a manual check arrives while it is running
    expect(stub.state.checks).toBe(1)
    // Adopting the promise must not mean adopting its silence: the reader
    // pressed a button and has to see that something is happening.
    expect(stub.state.states.at(-1)?.phase).toBe('checking')

    // The same cycle now owns the outcome, so its error is reported.
    emitter().emit('error', new Error('offline'))
    expect(stub.state.states.some((s) => s.phase === 'error')).toBe(true)
    expect(stub.state.states.some((s) => s.phase === 'idle')).toBe(false)

    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toEqual({ version: '2.0.0', available: true })
    expect(rb).toEqual({ version: '2.0.0', available: true })
    expect(stub.state.checks).toBe(1)
  })

  it('a scheduled check that adopts a manual press does not make it quiet again', async () => {
    const a = check(false)
    const adopted = check(true)
    emitter().emit('update-not-available')
    expect(stub.state.states.at(-1)?.phase).toBe('not-available')
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await expect(adopted).resolves.toEqual({ version: '1.0.0', available: false })
    await a
  })

  it('a not-available event from a quiet check stays quiet', async () => {
    const a = check(true)
    emitter().emit('update-not-available')
    expect(stub.state.states.some((s) => s.phase === 'not-available')).toBe(false)
    expect(stub.state.states.some((s) => s.phase === 'idle')).toBe(true)
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await a
  })

  it('clears the slot so a later check can run', async () => {
    const first = check(false)
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await first

    const second = check(false)
    expect(stub.state.checks).toBe(2)
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await second
  })
})

describe('the download nobody asked for', () => {
  it('starts from update-available and stays off screen until it is ready', async () => {
    const a = check(true)
    emitter().emit('update-available', { version: '2.0.0' })
    expect(stub.state.downloads).toBe(1)
    expect(stub.state.states.some((s) => s.phase === 'available')).toBe(false)

    emitter().emit('download-progress', { percent: 40 })
    expect(stub.state.states).toEqual([])

    // The one state a quiet cycle is allowed to push: there is a decision.
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(stub.state.states).toEqual([
      { phase: 'downloaded', version: '2.0.0', current: '1.0.0' }
    ])

    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
  })

  it('does not start a second transfer, but does report a loud check', async () => {
    const a = check(false)
    emitter().emit('update-available', { version: '2.0.0' })
    emitter().emit('update-available', { version: '2.0.0' })
    expect(stub.state.downloads).toBe(1)
    expect(stub.state.states.some((s) => s.phase === 'available')).toBe(true)

    emitter().emit('download-progress', { percent: 40, bytesPerSecond: 1, total: 1, transferred: 1, delta: 1 })
    expect(stub.state.states.some((s) => s.phase === 'downloading')).toBe(true)

    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
  })

  it('a scheduled check does not restart a transfer or silence manual progress', async () => {
    let finish!: (paths: string[]) => void
    stub.state.transfer = new Promise(resolve => { finish = resolve })
    const first = check(false)
    emitter().emit('update-available', { version: '2.0.0' })
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await first
    try {
      expect(await check(true)).toEqual({ available: true, version: '2.0.0' })
      emitter().emit('download-progress', { percent: 50 })
      expect(stub.state.states.at(-1)?.phase).toBe('downloading')
      expect([stub.state.checks, stub.state.downloads]).toEqual([1, 1])
    } finally { finish([]) }
  })

  it('preserves a staged update across midnight and replays it to a new window', async () => {
    const reply = vi.fn()
    const subscribe = stub.listeners.get('updater:subscribed')!
    subscribe({ reply })
    expect(reply).not.toHaveBeenCalled()
    emitter().emit('update-downloaded', { version: '2.0.0' })
    stub.state.states.length = 0
    expect(await check(true)).toEqual({ available: true, version: '2.0.0' })
    expect(stub.state.checks).toBe(0)
    expect(stub.state.states).toEqual([])
    subscribe({ reply })
    expect(reply).toHaveBeenCalledWith('updater:state', { phase: 'downloaded', version: '2.0.0', current: '1.0.0' })
    expect(install()).toEqual({ ok: true })
  })

  it('a failed background download stays quiet, and a manual retry is loud', async () => {
    stub.state.downloadError = new Error('offline')
    const a = check(true)
    emitter().emit('update-available', { version: '2.0.0' })
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.state.states.some((s) => s.phase === 'error')).toBe(false)
    expect(stub.state.states.some((s) => s.phase === 'idle')).toBe(true)

    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a

    stub.state.downloadError = null
    expect(await download()).toEqual({ ok: true })
    expect(stub.state.downloads).toBe(2)
    // A press of the retry button owns the outcome: the next error is shown.
    emitter().emit('error', new Error('offline again'))
    expect(stub.state.states.some((s) => s.phase === 'error')).toBe(true)
  })

  it('a timed-out transfer still owns the flag until the real transfer settles', async () => {
    // A race cannot cancel electron-updater's HttpExecutor. Releasing the
    // single slot when the *race* gives up used to let a retry start a second
    // transfer that writes the same installer while the first is still alive.
    const { UPDATE_DOWNLOAD_TIMEOUT_MS } = await import('../electron/main/updater')
    vi.useFakeTimers()
    let finish!: (paths: string[]) => void
    stub.state.transfer = new Promise((resolve) => { finish = resolve })
    try {
      const a = check(false)
      emitter().emit('update-available', { version: '2.0.0' })
      stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
      await a
      expect(stub.state.downloads).toBe(1)
      await vi.advanceTimersByTimeAsync(UPDATE_DOWNLOAD_TIMEOUT_MS + 1)
      // The ceiling has fired and the auto transfer's catch has reported it.
      expect(stub.state.states.some((s) => s.phase === 'error')).toBe(true)
      const retry = download()
      await vi.advanceTimersByTimeAsync(0)
      expect(stub.state.downloads).toBe(1)
      expect(await retry).toEqual({ ok: true })
      // Only the real answer releases the slot.
      finish([])
      await vi.advanceTimersByTimeAsync(0)
      emitter().emit('update-available', { version: '2.0.0' })
      expect(stub.state.downloads).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a timed-out check releases the electron-updater dedupe slot', async () => {
    const { UPDATE_CHECK_TIMEOUT_MS } = await import('../electron/main/updater')
    vi.useFakeTimers()
    try {
      const first = check(true)
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_TIMEOUT_MS + 1)
      expect(await first).toMatchObject({ error: expect.stringContaining('timeout') })
      // Without clearing the slot the next press would adopt the stalled
      // promise, skipping checking-for-update and the whole cycle reset.
      expect(emitter().checkForUpdatesPromise).toBeNull()

      const second = check(false)
      expect(stub.state.checks).toBe(2)
      stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
      await second
    } finally {
      vi.useRealTimers()
    }
  })

  it('a manual retry returns the transfer failure as its own verdict', async () => {
    stub.state.downloadError = new Error('offline verdict')
    const a = check(false)
    emitter().emit('update-available', { version: '2.0.0' })
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
    // The automatic transfer started by update-available is fire-and-forget;
    // let its catch clear downloadInFlight before the press is made.
    await new Promise((r) => setTimeout(r, 0))
    expect(await download()).toEqual({ ok: false, error: 'offline verdict' })
  })
})

describe('the answer to 稍后 survives a new window', () => {
  it('replays the staged installer as deferred, then asks again for a newer one', () => {
    expect(defer()).toEqual({ ok: false })
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(subscribe()).toEqual({ phase: 'downloaded', version: '2.0.0', current: '1.0.0' })
    expect(defer()).toEqual({ ok: true })
    expect(subscribe()).toEqual({
      phase: 'downloaded', version: '2.0.0', current: '1.0.0', deferred: true
    })
    emitter().emit('update-downloaded', { version: '2.1.0' })
    expect(subscribe()).toEqual({ phase: 'downloaded', version: '2.1.0', current: '1.0.0' })
  })

  it('a manual check on a staged installer replays the deferral instead of re-asking', async () => {
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(defer()).toEqual({ ok: true })
    stub.state.states.length = 0
    expect(await check(false)).toEqual({ available: true, version: '2.0.0' })
    expect(stub.state.states).toEqual([
      { phase: 'downloaded', version: '2.0.0', deferred: true, current: '1.0.0' }
    ])
    expect(stub.state.checks).toBe(0)
  })
})

describe('a new window replays the whole answer', () => {
  it('replays an error state with its message and current version', async () => {
    const a = check(false)
    emitter().emit('error', new Error('offline'))
    expect(subscribe()).toEqual({ phase: 'error', message: 'offline', current: '1.0.0' })
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await a
  })

  it('replays a downloaded state as deferred after 稍后', () => {
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(defer()).toEqual({ ok: true })
    expect(subscribe()).toEqual({
      phase: 'downloaded', version: '2.0.0', current: '1.0.0', deferred: true
    })
  })
})

describe('one failure is reported once per cycle', () => {
  it('the error event and the rejected download describe the same failure', async () => {
    stub.state.downloadError = new Error('download failed')
    const a = check(false)
    emitter().emit('update-available', { version: '2.0.0' })
    emitter().emit('error', new Error('event failed'))
    await new Promise((r) => setTimeout(r, 0))
    const errors = stub.state.states.filter((s) => s.phase === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toBe('event failed')
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
  })

  it('a rejected check cannot add a second answer to its error event', async () => {
    stub.state.checkError = new Error('offline')
    const a = check(false)
    emitter().emit('error', new Error('offline'))
    await expect(a).resolves.toEqual({ error: 'Error: offline' })
    expect(stub.state.states.filter((s) => s.phase === 'error')).toHaveLength(1)
  })

  it('a quiet no-update is answered once, by its event and not by the check', async () => {
    const a = check(true)
    emitter().emit('update-not-available')
    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await a
    expect(stub.state.states.filter((s) => s.phase === 'idle')).toHaveLength(1)
  })
})

describe('a real check starts a fresh cycle', () => {
  it('reset clears the deferred answer and the staged installer', async () => {
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(defer()).toEqual({ ok: true })
    expect(subscribe()).toEqual({
      phase: 'downloaded', version: '2.0.0', current: '1.0.0', deferred: true
    })

    emitter().emit('checking-for-update')
    expect(subscribe()).toBeUndefined()
    expect(install()).toEqual({ ok: false })
    expect(await download()).toEqual({ noUpdate: true })

    const a = check(false)
    expect(stub.state.checks).toBe(1)
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(subscribe()).toEqual({ phase: 'downloaded', version: '2.0.0', current: '1.0.0' })
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
  })

  it('a quiet cycle starts with one idle state so the renderer drops the old answer', async () => {
    const a = check(true)
    emitter().emit('checking-for-update')
    // Main cleared its snapshot and install guard at the start of the cycle;
    // the renderer gets an idle state, which renders no line but retires any
    // "已是最新版本" or error left from the previous cycle.
    expect(subscribe()).toEqual({ phase: 'idle', current: '1.0.0' })

    stub.state.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await a
    // The terminal idle from runCheck is deduplicated against this one.
    expect(stub.state.states.filter((s) => s.phase === 'idle')).toHaveLength(1)
  })
})

describe('the push to a window cannot break the update cycle', () => {
  it('a throwing emit is swallowed and the snapshot is still taken', async () => {
    stub.state.throwOnEmit = true
    stub.state.downloadError = new Error('offline')
    const a = check(true)
    emitter().emit('update-available', { version: '2.0.0' })
    await new Promise((r) => setTimeout(r, 0))
    expect(stub.state.states).toEqual([])
    expect(subscribe()).toEqual({ phase: 'idle', current: '1.0.0' })
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await expect(a).resolves.toEqual({ version: '2.0.0', available: true })
  })

  it('array release notes reach the status row as one string', async () => {
    const a = check(false)
    emitter().emit('update-available', {
      version: '2.0.0',
      releaseNotes: [
        { version: '2.0.0', note: '新功能' },
        { version: '1.9.0', note: null },
        { version: '1.8.0', note: '修复' }
      ]
    })
    const available = stub.state.states.find((s) => s.phase === 'available')
    expect(typeof available?.message).toBe('string')
    expect(available?.message).toBe('新功能\n修复')
    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await a
  })
})

describe('init is idempotent', () => {
  it('a second call registers no handlers or autoUpdater listeners', async () => {
    const listeners = emitter().listenerCount('error')
    const handles = stub.handlers.size
    const ons = stub.listeners.size
    const { initUpdater } = await import('../electron/main/updater')
    initUpdater(vi.fn())
    expect(emitter().listenerCount('error')).toBe(listeners)
    expect(stub.handlers.size).toBe(handles)
    expect(stub.listeners.size).toBe(ons)
  })
})

describe('the restart is never automatic', () => {
  it('install refuses to quit without a staged installer', () => {
    expect(install()).toEqual({ ok: false })
    expect(stub.state.installs).toBe(0)
    emitter().emit('update-downloaded', { version: '2.0.0' })
    expect(install()).toEqual({ ok: true })
    expect(stub.state.installs).toBe(1)
  })

  it('leaves the install on quit to electron-updater, not to autoDownload', () => {
    expect(emitter().autoDownload).toBe(false)
    expect(emitter().autoInstallOnAppQuit).toBe(true)
  })
})

// Last: this case needs a fresh module instance, which also replaces the
// mocked autoUpdater emitter the cases above are wired to.
describe('a packaged demo answers 检查更新', () => {
  it('pushes unsupported once, owns subscribed, and still returns {unsupported:true}', async () => {
    vi.resetModules()
    const emitted: Record<string, unknown>[] = []
    const { initUpdater } = await import('../electron/main/updater')
    initUpdater((s) => { emitted.push(s as unknown as Record<string, unknown>) }, true)
    expect(emitted).toEqual([
      { phase: 'unsupported', message: '演示模式不支持更新', current: '1.0.0' }
    ])
    const reply = vi.fn()
    stub.listeners.get('updater:subscribed')!({ reply })
    // init happens before any window exists, so the subscription is the
    // first and only moment a demo window can hear the answer.
    expect(reply).toHaveBeenCalledWith('updater:state', {
      phase: 'unsupported', message: '演示模式不支持更新', current: '1.0.0'
    })
    expect(await check()).toEqual({ unsupported: true })
  })
})
