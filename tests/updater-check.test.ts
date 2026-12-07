import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * electron-updater emits its outcomes globally, with no id tying them to a
 * particular checkForUpdates call. The single-slot activeCheck lets a quiet
 * start-up check be reported as a loud button press and let one run's events
 * overwrite another's updateAvailable. These cases drive overlapping checks,
 * and add the automatic download: update-available must start exactly one
 * transfer, a quiet cycle must stay quiet until an installer is staged, and
 * quitting still needs a press (or the next app quit) rather than a timer.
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
  Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: () => {
      stub.state.checks++
      return new Promise((res) => {
        stub.state.resolveCheck = res
      })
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
  }

beforeAll(async () => {
  const { initUpdater } = await import('../electron/main/updater')
  initUpdater((s) => stub.state.states.push(s as unknown as Record<string, unknown>))
})

beforeEach(async () => {
  // The updater keeps module-level flags. A tick lets a fire-and-forget
  // download from the previous case settle, and checking-for-update clears
  // the staged-installer flag so install cannot borrow it from another case.
  await new Promise((r) => setTimeout(r, 0))
  stub.state.states.length = 0
  stub.state.checks = 0
  stub.state.downloads = 0
  stub.state.installs = 0
  stub.state.downloadError = null
  stub.state.transfer = null
  stub.state.resolveCheck = null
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
