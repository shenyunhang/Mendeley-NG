import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * electron-updater emits its three outcome events globally, with no id tying
 * them to a particular checkForUpdates call. The old single-slot activeCheck
 * let a quiet start-up check be reported as a loud button press and let one
 * run's events overwrite another's updateAvailable. These cases drive two
 * overlapping checks and assert that only one is ever started, that its events
 * are handled with the right quiet flag, and that the in-flight slot clears so
 * a later check can still run. Every stub is on the input side.
 */
const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  const state = {
    states: [] as Record<string, unknown>[],
    checks: 0,
    resolveCheck: null as null | ((r: unknown) => void),
    emitter: null as null | import('node:events').EventEmitter
  }
  return { handlers, state }
})

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', isPackaged: true },
  ipcMain: {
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
    downloadUpdate: async () => {},
    quitAndInstall: () => {}
  })
  return { autoUpdater: emitter }
})

beforeAll(async () => {
  const { initUpdater } = await import('../electron/main/updater')
  initUpdater((s) => stub.state.states.push(s as unknown as Record<string, unknown>))
})

beforeEach(() => {
  stub.state.states.length = 0
  stub.state.checks = 0
  stub.state.resolveCheck = null
})

function check(quiet?: boolean): Promise<unknown> {
  const h = stub.handlers.get('updater:check')!
  return Promise.resolve(h(null, quiet))
}

describe('updater:check in-flight ownership', () => {
  it('starts only one check and attributes a quiet error to it', async () => {
    const a = check(true) // quiet start-up check, still in flight
    const b = check(false) // a manual check arrives while it is running
    expect(stub.state.checks).toBe(1)

    // An error event belongs to the quiet check, so it must go to 'idle',
    // never to the loud 'error' phase the reader would see on a button press.
    stub.state.emitter!.emit('error', new Error('offline'))
    expect(stub.state.states.some((s) => s.phase === 'error')).toBe(false)
    expect(stub.state.states.some((s) => s.phase === 'idle')).toBe(true)

    stub.state.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toEqual({ version: '2.0.0', available: true })
    expect(rb).toEqual({ version: '2.0.0', available: true })
    expect(stub.state.checks).toBe(1)
  })

  it('a not-available event from a quiet check stays quiet', async () => {
    const a = check(true)
    stub.state.emitter!.emit('update-not-available')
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
