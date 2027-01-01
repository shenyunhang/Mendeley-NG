import { beforeEach, expect, it, vi } from 'vitest'
import { registerIpc } from '../electron/main/ipc'
import { initUpdater } from '../electron/main/updater'

const stub = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  findToken: vi.fn(() => ({ tok: {} })), sync: vi.fn(), refresh: vi.fn(),
  library: { docs: [{ id: 'demo-001' }], folders: [] }
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => stub.handlers.set(key, fn) }
}))
vi.mock('electron-updater', () => ({ get autoUpdater(): never { throw Error('demo 初始化了真实更新器') } }))
vi.mock('../electron/main/mendeley', () => ({ findToken: stub.findToken }))
vi.mock('../electron/main/library', () => ({ sync: stub.sync }))
vi.mock('../electron/main/citationRefresh', () => ({ refreshCitationCounts: stub.refresh }))
vi.mock('../electron/main/store', () => ({ readLibraryForUpdate: () => stub.library }))
vi.mock('../electron/main/fulltext', () => ({}))
vi.mock('../electron/main/refsindex', () => ({}))
vi.mock('../electron/main/window', () => ({ status: vi.fn() }))

beforeEach(() => { stub.handlers.clear(); vi.clearAllMocks() })

it('成品 demo 不探测 token，不向验收窗口开放云端或个人数据处理器', async () => {
  registerIpc(true)
  expect(stub.handlers.get('library:hasToken')!()).toBe(false)
  expect(await stub.handlers.get('library:sync')!(null, true)).toEqual(stub.library)
  expect(stub.findToken).not.toHaveBeenCalled()
  expect(stub.sync).not.toHaveBeenCalled()
  for (const key of ['ft:build', 'ft:search', 'annotations:load', 'notes:load', 'reading:set']) {
    expect(stub.handlers.has(key), key).toBe(true)
  }
  for (const key of ['annotations:syncAtStart', 'annotations:pull', 'meta:lookup', 'meta:resolve',
    'pdf:download', 'auth:authorize', 'dialog:importToken', 'shell:openExternal', 'clipboard:read']) {
    expect(stub.handlers.has(key), key).toBe(false)
  }
})

it.each(['demo', 'smoke', 'perf', 'schedule', 'citation'] as const)('%s 模式不通过窗口联网补查被引', async mode => {
  registerIpc(mode === 'demo', { mode, measure: false, singleInstance: false })
  const invoke = stub.handlers.get('citationCounts:refresh')!
  expect(await invoke(null, 'startup')).toMatchObject({ total: 0 })
  expect(await invoke(null)).toMatchObject({ total: 0 })
  expect(stub.refresh).not.toHaveBeenCalled()
})

it('重载和重开窗口不重跑启动补查，手动刷新仍可用，新进程能再次补查', async () => {
  registerIpc(false)
  const invoke = stub.handlers.get('citationCounts:refresh')!
  await Promise.all([invoke(null, 'startup'), invoke(null, 'startup')])
  await invoke(null, 'startup')
  expect(stub.refresh).toHaveBeenCalledTimes(1)
  await invoke(null)
  expect(stub.refresh).toHaveBeenCalledTimes(2)
  registerIpc(false)
  await stub.handlers.get('citationCounts:refresh')!(null, 'startup')
  expect(stub.refresh).toHaveBeenCalledTimes(3)
})

it('先手动刷新后不再自动重跑', async () => {
  registerIpc(false)
  const invoke = stub.handlers.get('citationCounts:refresh')!
  await invoke(null)
  await invoke(null, 'startup')
  expect(stub.refresh).toHaveBeenCalledOnce()
})

it('成品 demo 的静默检查、手动检查、下载和安装都不接触更新器', async () => {
  initUpdater(vi.fn(), true)
  const check = stub.handlers.get('updater:check')!
  for (const quiet of [true, false]) expect(await check(null, quiet)).toEqual({ unsupported: true })
  expect(await stub.handlers.get('updater:download')!()).toEqual({ noUpdate: true })
  expect(await stub.handlers.get('updater:install')!()).toEqual({ ok: false })
})

it('普通模式仍检查凭证并注册云端功能', () => {
  registerIpc(false)
  expect(stub.handlers.get('library:hasToken')!()).toBe(true)
  expect(stub.findToken).toHaveBeenCalledOnce()
  expect(stub.handlers.has('annotations:syncAtStart')).toBe(true)
})
