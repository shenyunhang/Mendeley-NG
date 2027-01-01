import { EventEmitter } from 'node:events'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Api } from '../src/global'

const ipc = Object.assign(new EventEmitter(), { invoke: vi.fn(), send: vi.fn() })
const expose = vi.fn<(name: string, api: Api) => void>()
vi.mock('electron', () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld: expose } }))
let api: Api
beforeAll(async () => {
  await import('../electron/preload/index')
  expect(expose.mock.calls).toEqual([['api', expect.any(Object)]])
  api = expose.mock.calls[0][1]
})
afterEach(() => { ipc.removeAllListeners(); vi.clearAllMocks() })

it('只暴露白名单方法，保持参数位置、默认值、返回对象和拒绝语义', async () => {
  for (const key of ['invoke', 'send', 'on', 'removeListener']) expect(api).not.toHaveProperty(key)
  const reply = Promise.resolve({ error: '本地错误' })
  ipc.invoke.mockReturnValue(reply)
  expect(api.sync()).toBe(reply)
  api.sync(false)
  api.saveText('name', 'text', 'kind', 'ext')
  api.ftBuild()
  const bytes = new ArrayBuffer(2)
  api.importPdf('a.pdf', bytes, {})
  expect(ipc.invoke.mock.calls).toEqual([
    ['library:sync', true], ['library:sync', false],
    ['dialog:saveText', 'name', 'text', 'kind', 'ext', undefined],
    ['ft:build', undefined], ['doc:importPdf', 'a.pdf', bytes, {}]
  ])
  ipc.invoke.mockRejectedValueOnce(new Error('模拟拒绝'))
  await expect(api.trashDoc('id')).rejects.toThrow('模拟拒绝')
  expect(api.pdfUrl('a #/文.pdf')).toBe('mendeley://pdf/a%20%23%2F%E6%96%87.pdf')
})

it('被引补查区分每次启动和用户手动刷新', () => {
  api.refreshCitationCounts('startup')
  api.refreshCitationCounts()
  expect(ipc.invoke.mock.calls).toEqual([
    ['citationCounts:refresh', 'startup'], ['citationCounts:refresh', undefined]
  ])
})

const events = {
  onSyncStatus: 'sync:status', onLeaveProgress: 'leave:progress', onRenameProgress: 'rename:progress',
  onFtProgress: 'ft:progress', onRefsProgress: 'refs:progress', onAnnotationsChanged: 'annotations:changed',
  onCitationCountsChanged: 'citationCounts:changed', onCitationCountsRefreshProgress: 'citationCounts:progress',
  onUpdateState: 'updater:state', onSystemTheme: 'theme:system', onWindowMaximized: 'window:maximized'
} satisfies Record<Extract<keyof Api, `on${string}`>, string>

it.each(Object.keys(events) as (keyof typeof events)[])('%s 不泄露事件或退订返回值，重复订阅独立移除', (key) => {
  const cb = vi.fn()
  const first = api[key](cb)
  const second = api[key](cb)
  const channel = events[key]
  expect(ipc.listenerCount(channel)).toBe(2)
  expect(first()).toBeUndefined()
  first()
  ipc.emit(channel, { sender: ipc }, '载荷', '额外参数')
  expect(cb.mock.calls).toEqual([key === 'onAnnotationsChanged' ? [] : ['载荷']])
  second()
  expect(ipc.listenerCount(channel)).toBe(0)
})

it('更新器在监听就绪后才请求回放，能接到立即返回的快照', () => {
  const cb = vi.fn()
  ipc.send.mockImplementationOnce(() => ipc.emit('updater:state', {}, { phase: 'downloaded' }))
  const off = api.onUpdateState(cb)
  expect(ipc.send.mock.calls).toEqual([['updater:subscribed']])
  expect(cb.mock.calls).toEqual([[{ phase: 'downloaded' }]])
  off()
})
