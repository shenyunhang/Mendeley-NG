import { beforeEach, expect, it, vi } from 'vitest'
import { registerIpc } from '../electron/main/ipc'
import { initUpdater } from '../electron/main/updater'

const stub = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  findToken: vi.fn(() => ({ tok: {} })), sync: vi.fn(),
  library: { docs: [{ id: 'demo-001' }], folders: [] }
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => stub.handlers.set(key, fn) }
}))
vi.mock('electron-updater', () => ({ get autoUpdater(): never { throw Error('demo 初始化了真实更新器') } }))
vi.mock('../electron/main/mendeley', () => ({ findToken: stub.findToken }))
vi.mock('../electron/main/library', () => ({ sync: stub.sync }))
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
