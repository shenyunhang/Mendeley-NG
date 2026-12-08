import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The renderer half of a pull. There is no DOM in the unit suite, so `react`
 * is replaced by a tiny hook runtime (state/ref/effect/callback slots and a
 * synchronous re-render). Everything else is real: useLibrary, the local
 * reader and the same three-way reconcile the main process uses. `window.api`
 * is the only input stubbed. The `.browser` name puts this file in the web
 * tsconfig (which has the DOM lib `useLibrary` needs) rather than the Node
 * one; the test itself is still pure Node and always runs.
 */
const h = vi.hoisted(() => ({
  state: [] as unknown[],
  refs: [] as { current: unknown }[],
  callbacks: [] as { fn: unknown; deps: unknown[] }[],
  effects: [] as { deps: unknown[]; cleanup?: () => void }[],
  pending: [] as (() => void)[],
  cursor: 0,
  cbCursor: 0,
  effectCursor: 0,
  render: null as null | (() => void),
  result: null as unknown
}))

const env = vi.hoisted(() => ({
  load: null as null | (() => Promise<unknown>),
  pull: null as null | ((full: boolean) => Promise<unknown>),
  hasToken: null as null | (() => Promise<boolean>),
  syncCalls: [] as boolean[],
  annotationCalls: 0
}))

const sameDeps = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

vi.mock('react', () => ({
  useState: (init: unknown) => {
    const i = h.cursor++
    if (!(i in h.state)) h.state[i] = typeof init === 'function' ? (init as () => unknown)() : init
    const set = (v: unknown) => {
      const next = typeof v === 'function' ? (v as (p: unknown) => unknown)(h.state[i]) : v
      if (Object.is(next, h.state[i])) return
      h.state[i] = next
      h.render?.()
    }
    return [h.state[i], set]
  },
  useRef: (init: unknown) => {
    const i = h.cursor++
    if (!(i in h.refs)) h.refs[i] = { current: init }
    return h.refs[i]
  },
  useCallback: (fn: unknown, deps: unknown[]) => {
    const i = h.cbCursor++
    const prev = h.callbacks[i]
    if (prev && sameDeps(prev.deps, deps)) return prev.fn
    h.callbacks[i] = { fn, deps }
    return fn
  },
  useEffect: (fn: () => unknown, deps: unknown[]) => {
    const i = h.effectCursor++
    const prev = h.effects[i]
    if (!prev || !sameDeps(prev.deps, deps)) {
      prev?.cleanup?.()
      h.effects[i] = { deps, cleanup: undefined }
      h.pending.push(() => { h.effects[i]!.cleanup = fn() as (() => void) | undefined })
    }
  }
}))

const { useLibrary } = await import('../src/lib/hooks/useLibrary')

type Hook = ReturnType<typeof useLibrary>
type Doc = { id: string; title?: string }
type Folder = { id: string; name?: string }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const doc = (id: string): Doc => ({ id })
const folder = (id: string, name = id): Folder => ({ id, name })
const library = (docs: Doc[], folders: Folder[] = []) => ({ docs, folders, syncedAt: '2026-01-01' })

function mount(syncOnStart: boolean, onStartupPull?: () => void) {
  h.state = []
  h.refs = []
  h.callbacks = []
  h.effects = []
  h.pending = []
  const onError = vi.fn()
  const render = () => {
    h.cursor = 0
    h.cbCursor = 0
    h.effectCursor = 0
    h.result = useLibrary(syncOnStart, onError, onStartupPull)
    const pending = h.pending.splice(0)
    for (const run of pending) run()
  }
  h.render = render
  render()
  return {
    get result(): Hook { return h.result as Hook },
    onError,
    unmount: () => { for (const e of h.effects) e.cleanup?.(); h.render = null }
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    api: {
      loadLibrary: () => env.load!(),
      sync: (full: boolean) => { env.syncCalls.push(full); return env.pull!(full) },
      hasToken: () => env.hasToken!(),
      appVersion: async () => '0.0.0',
      onSyncStatus: () => () => {},
      syncAnnotationsAtStart: async () => { env.annotationCalls++ }
    }
  })
  env.load = async () => library([doc('local')], [folder('f1', 'Old')])
  env.pull = async () => ({ docs: [doc('cloud')], folders: [folder('f1', 'Old')] })
  env.hasToken = async () => true
  env.syncCalls = []
  env.annotationCalls = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('start-up pull and the local cache read', () => {
  it('waits for the local reader to settle before taking its `started` snapshot', async () => {
    const cache = deferred<ReturnType<typeof library>>()
    const token = deferred<boolean>()
    env.load = () => cache.promise
    env.hasToken = () => token.promise
    const app = mount(true)
    await flush()
    expect(env.syncCalls).toEqual([])

    token.resolve(true)
    await flush()
    // The token question is answered, but the cache read is still open.
    expect(env.syncCalls).toEqual([])

    cache.resolve(library([doc('local')], [folder('f1', 'Old')]))
    await flush()
    expect(env.syncCalls).toEqual([false])
    // `started` came from the cache, not from an empty mount-time snapshot:
    // the row dropped by the pull is gone instead of being re-appended.
    expect(app.result.lib?.docs.map((d) => d.id)).toEqual(['cloud'])
    expect(app.result.folders).toEqual([folder('f1', 'Old')])
    app.unmount()
  })

  it('a pull that wins the race still cancels the late cache answer', async () => {
    const cache = deferred<ReturnType<typeof library>>()
    env.load = () => cache.promise
    env.pull = async () => ({ docs: [doc('cloud')], folders: [] })
    const app = mount(false)
    await app.result.sync(false)
    await flush()
    expect(app.result.lib?.docs.map((d) => d.id)).toEqual(['cloud'])
    cache.resolve(library([doc('late')]))
    await flush()
    expect(app.result.lib?.docs.map((d) => d.id)).toEqual(['cloud'])
    app.unmount()
  })
})

describe('the quiet launch pull reports success to the app', () => {
  it('fires once after a successful launch pull and never for a manual sync', async () => {
    const onStartupPull = vi.fn()
    const app = mount(true, onStartupPull)
    await flush()
    expect(onStartupPull).toHaveBeenCalledTimes(1)
    // A pull the reader asked for goes through sync(), not the launch path.
    await app.result.sync(false)
    await flush()
    expect(onStartupPull).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('stays silent when the launch pull fails or the switch is off', async () => {
    env.pull = async () => ({ error: 'offline' })
    const failed = vi.fn()
    const failedApp = mount(true, failed)
    await flush()
    expect(failed).not.toHaveBeenCalled()
    failedApp.unmount()

    env.pull = async () => ({ docs: [doc('cloud')], folders: [] })
    const off = vi.fn()
    const offApp = mount(false, off)
    await flush()
    expect(off).not.toHaveBeenCalled()
    offApp.unmount()
  })
})

describe('applyPull reconciles both tables like the main process', () => {
  it('keeps a folder renamed locally while the pull was in flight', async () => {
    const app = mount(false)
    await flush()
    expect(app.result.folders).toEqual([folder('f1', 'Old')])

    const answer = deferred<{ docs: Doc[]; folders: Folder[] }>()
    env.pull = () => answer.promise
    const syncing = app.result.sync(false)
    // What onRename does in App.tsx: both state holders are edited in place.
    app.result.setFolders((fs: Folder[]) => fs.map((f) => ({ ...f, name: 'Renamed' })))
    app.result.setLib((l) => l ? { ...l, folders: l.folders.map((f) => ({ ...f, name: 'Renamed' })) } : l)
    answer.resolve({ docs: [doc('cloud')], folders: [folder('f1', 'Old')] })
    await syncing
    await flush()
    expect(app.result.lib?.folders).toEqual([folder('f1', 'Renamed')])
    expect(app.result.folders).toEqual([folder('f1', 'Renamed')])
    app.unmount()
  })

  it('keeps a document restored locally while the pull was in flight', async () => {
    const app = mount(false)
    await flush()
    const answer = deferred<{ docs: Doc[]; folders: Folder[]; trashedIds?: string[] }>()
    env.pull = () => answer.promise as Promise<unknown>
    const syncing = app.result.sync(false)
    app.result.setLib((l) => l ? { ...l, docs: [...l.docs, doc('restored')] } : l)
    answer.resolve({ docs: [doc('cloud')], folders: [folder('f1', 'Old')], trashedIds: ['restored'] })
    await syncing
    await flush()
    expect(app.result.lib?.docs.map((d) => d.id)).toEqual(['cloud', 'restored'])
    app.unmount()
  })
})
