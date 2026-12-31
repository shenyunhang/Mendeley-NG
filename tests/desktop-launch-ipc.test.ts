import { EventEmitter } from 'node:events'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api } from '../src/global'
import { MAX_EXPORT_PATH_LENGTH, MAX_EXTERNAL_URL_LENGTH } from '../shared/ipcInputCaps'

const originalArgv = process.argv
const order: string[] = []
const handlers = new Map<string, (...args: unknown[]) => unknown>()
const app = Object.assign(new EventEmitter(), {
  isPackaged: true, getVersion: () => '1.0.0', getAppPath: () => '/synthetic',
  quit: vi.fn(), exit: vi.fn(), requestSingleInstanceLock: vi.fn(() => true),
  whenReady: vi.fn(async () => { order.push('ready') })
})
const theme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false })
const autoUpdater = new EventEmitter()
const windows: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  static getAllWindows = () => windows
  constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
    super()
    order.push('window')
    windows.push(this)
  }
  webContents = { send: vi.fn() }
  show = vi.fn()
  maximize = vi.fn()
  isMaximized = () => false
  isMinimized = vi.fn(() => false)
  focus = vi.fn()
  restore = vi.fn()
  setBackgroundColor = vi.fn()
  getBounds = () => ({ x: 10, y: 20, width: 1200, height: 800 })
  loadFile = vi.fn(async () => {})
  loadURL = vi.fn(async () => {})
}
const config = { language: 'en', pdfDir: path.resolve('fictional-library'), exportDir: '/out' }
const pick = vi.fn()
const saveConfig = vi.fn()
const snapshot = vi.fn(async () => ({ docs: [] as { localPdf: string }[] }))
const dispose = vi.fn()
const schedule = vi.fn()
const fetchPdf = vi.fn(async (_url: string, _init: { signal: AbortSignal }) => new Response('pdf'))
let serve: (req: Request) => Promise<Response>
const invoke = vi.fn(async (_channel: string, ..._args: unknown[]) => undefined)
let api: Api
vi.mock('electron', () => ({
  app, BrowserWindow: FakeWindow, nativeTheme: theme, dialog: { showOpenDialog: pick },
  systemPreferences: { getAccentColor: () => '1244AAff' },
  screen: { getAllDisplays: () => [] },
  ipcMain: {
    handle(channel: string, handler: (...args: unknown[]) => unknown) {
      if (handlers.has(channel)) throw new Error('重复通道 ' + channel)
      order.push(channel)
      handlers.set(channel, handler)
    },
    on: vi.fn()
  },
  net: { fetch: fetchPdf },
  protocol: { handle(scheme: string, fn: typeof serve) { order.push(scheme); serve = fn } },
  ipcRenderer: { invoke },
  contextBridge: { exposeInMainWorld(key: string, value: Api) { expect(key).toBe('api'); api = value } }
}))
vi.mock('electron-updater', () => ({ autoUpdater }))
vi.mock('../electron/main/demoProfile', () => ({ get demoMode() { return process.argv.includes('--demo') } }))
vi.mock('../electron/main/menu', () => ({ installAppMenu: (lang: string) => order.push('menu:' + lang) }))
vi.mock('../electron/main/store', () => ({
  loadConfig: () => ({ ...config }), configFallback: () => ({ pdfDir: '/pdf', fontSize: 15 }),
  saveConfig, loadLibrarySnapshotAsync: snapshot,
  disposeAnnotationNotify: dispose
}))
vi.mock('../electron/main/mendeley', () => ({}))
vi.mock('../electron/main/library', () => ({}))
vi.mock('../electron/main/ftops', () => ({ initFt: () => order.push('index') }))
vi.mock('../electron/main/fulltext', () => ({}))
vi.mock('../electron/main/refsindex', () => ({}))
vi.mock('../electron/main/updateScheduleHost', () => ({ installUpdateSchedule: schedule }))
vi.mock('../electron/main/demo', () => ({ runDemo: () => order.push('demo') }))
vi.mock('../electron/main/perf', () => ({ runPerf: () => order.push('perf') }))
vi.mock('../electron/main/updateScheduleSmoke', () => ({ runUpdateScheduleSmoke: () => order.push('schedule') }))
vi.mock('../electron/main/citationRefreshCli', () => ({ runCitationRefreshCli: async () => 7 }))
vi.mock('../electron/main/smoke', () => ({
  runSmoke: async () => { throw new Error('模拟失败') },
  restoreSmokeConfig: () => order.push('restore')
}))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  order.length = windows.length = 0
  handlers.clear()
  app.removeAllListeners()
  theme.removeAllListeners()
  theme.shouldUseDarkColors = false
  autoUpdater.removeAllListeners()
  app.isPackaged = true
})
afterEach(() => {
  process.argv = originalArgv
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function boot(...flags: string[]) {
  process.argv = ['test', ...flags]
  await import('../electron/main/index')
  await vi.dynamicImportSettled()
}

it('全部开关组合遵循原优先级，计时与单实例策略不受参数顺序影响', async () => {
  const { selectLaunch } = await import('../electron/main/launchMode')
  const flags = ['--demo', '--smoke', '--perf', '--smoke-update-schedule', '--citation-refresh']
  for (let bits = 0; bits < 32; bits++) {
    process.argv = flags.filter((_, i) => bits & (1 << i)).reverse()
    const mode = bits & 1 ? 'demo' : bits & 2 ? 'smoke' : bits & 4 ? 'perf'
      : bits & 8 ? 'schedule' : bits & 16 ? 'citation' : 'desktop'
    expect(selectLaunch(!!(bits & 1))).toEqual({ mode, measure: !!(bits & 4), singleInstance: !(bits & 15) })
  }
})

it('无锁副本立即退出，不初始化索引、通道或窗口', async () => {
  app.requestSingleInstanceLock.mockReturnValueOnce(false)
  await boot('--citation-refresh')
  expect(app.quit).toHaveBeenCalledOnce()
  expect(app.whenReady).not.toHaveBeenCalled()
  expect(order).toEqual([])
  expect(app.exit).not.toHaveBeenCalled()
})

it('就绪失败只报告一次并退出，不能继续安装协议或建窗', async () => {
  const failure = new Error('模拟就绪失败')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  app.whenReady.mockRejectedValueOnce(failure)
  await boot()
  expect(error.mock.calls).toEqual([['[mendeley-ng] start-up failed:', failure]])
  expect(app.exit.mock.calls).toEqual([[1]])
  expect(order).not.toContain('mendeley')
  expect(windows).toHaveLength(0)
})

it('独立调度验收不安装桌面更新计划，也不启用计时', async () => {
  await boot('--smoke-update-schedule')
  expect(order.at(-1)).toBe('schedule')
  expect(schedule).not.toHaveBeenCalled()
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled()
  expect(handlers.get('app:version')!()).toBe('1.0.0')
  const { getIpcTimings } = await import('../electron/main/ipc/timing')
  expect(getIpcTimings()).toEqual([])
})

it('性能模式在首个通道之前安装计时，涵盖窗口、更新器与主题', async () => {
  const { ipcMain } = await import('electron')
  const original = ipcMain.handle
  try {
    await boot('--perf', '--smoke-update-schedule')
    expect(order.at(-1)).toBe('perf')
    expect(windows).toHaveLength(0)
    const channels = ['app:version', 'window:maximized', 'updater:defer', 'theme:system']
    for (const channel of channels) handlers.get(channel)!()
    const { getIpcTimings } = await import('../electron/main/ipc/timing')
    expect(getIpcTimings().map((r) => r.channel)).toEqual(channels)
  } finally {
    ipcMain.handle = original
  }
})

it('普通启动按顺序安装服务，桥的每个请求恰好有一个处理器', async () => {
  await boot()
  expect(app.exit).not.toHaveBeenCalled()
  expect(order[0]).toBe('index')
  expect(order.slice(-4)).toEqual(['ready', 'menu:en', 'mendeley', 'window'])
  expect(schedule).toHaveBeenCalledOnce()
  await import('../electron/preload/index')
  for (const [name, method] of Object.entries(api)) {
    if (name.startsWith('on') || name === 'pdfUrl') continue
    await method()
  }
  const channels = invoke.mock.calls.map(([channel]) => channel)
  expect(channels.sort()).toEqual([...handlers.keys()].sort())
  expect(channels).toContain('theme:system')
  expect(channels).toContain('updater:defer')
  expect(channels).toContain('doc:importPdf')
  expect(channels).not.toContain('pdf:read')
})

it('演示只注册既有的本地子集和演示更新器，不建普通窗口', async () => {
  await boot('--demo', '--smoke')
  expect(order.at(-1)).toBe('demo')
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled()
  expect(windows).toHaveLength(0)
  expect(schedule).not.toHaveBeenCalled()
  expect(autoUpdater.eventNames()).toEqual([])
  expect(handlers.get('library:hasToken')!()).toBe(false)
  expect(handlers.get('updater:check')!()).toEqual({ unsupported: true })
  expect([...handlers.keys()].sort()).toEqual([
    'library:load', 'library:hasToken', 'library:sync', 'config:get', 'config:set', 'app:version',
    'window:close', 'window:maximized', 'window:minimize', 'window:toggleMaximize', 'theme:system',
    'updater:check', 'updater:download', 'updater:install', 'updater:defer',
    'refs:search', 'refs:build', 'refs:cancel', 'refs:status',
    'citationCounts:load', 'citationCounts:refresh', 'citationCounts:refreshStop',
    'ft:status', 'ft:build', 'ft:cancel', 'ft:clear', 'ft:search',
    'annotations:load', 'annotations:save', 'annotations:edit', 'annotations:rowsFor', 'annotations:sync',
    'notes:load', 'notes:set', 'reading:load', 'reading:set'
  ].sort())
})

it('命令行返回实际退出码，冒烟失败恢复配置，不进入桌面分支', async () => {
  await boot('--citation-refresh')
  expect(app.requestSingleInstanceLock).toHaveBeenCalledOnce()
  expect(app.exit).toHaveBeenCalledWith(7)
  expect(windows).toHaveLength(0)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const { runSpecialMode } = await import('../electron/main/launchMode')
  await runSpecialMode('smoke')
  expect(log).toHaveBeenCalledWith('[smoke] crashed', 'Error: 模拟失败')
  expect(order.at(-1)).toBe('restore')
  expect(app.exit).toHaveBeenLastCalledWith(1)
})

it('窗口就绪才显示，重复激活只还原最小化窗口，重建不重复注册主题事件', async () => {
  app.isPackaged = false
  await boot()
  expect(schedule).not.toHaveBeenCalled()
  const w = windows[0]
  expect(w.options).toMatchObject({ show: false, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false } })
  expect(w.options.titleBarStyle).toBe(process.platform === 'win32' ? 'hidden' : undefined)
  app.emit('second-instance')
  expect(w.show).not.toHaveBeenCalled()
  expect(w.restore).not.toHaveBeenCalled()
  w.emit('ready-to-show')
  expect(w.show).toHaveBeenCalledOnce()
  expect(w.webContents.send).toHaveBeenCalledWith('window:maximized', false)
  w.isMinimized.mockReturnValueOnce(true)
  app.emit('activate')
  expect(w.restore).toHaveBeenCalledOnce()
  expect(w.focus).toHaveBeenCalledTimes(2)
  expect(saveConfig).not.toHaveBeenCalled()
  w.emit('close')
  expect(saveConfig).toHaveBeenCalledWith({ ...config, window: { ...w.getBounds(), maximized: false } })
  windows.pop()
  w.emit('closed')
  expect(handlers.get('window:close')!()).toBe(false)
  app.emit('activate')
  const next = windows[0]
  expect(next).not.toBe(w)
  theme.shouldUseDarkColors = true
  theme.emit('updated')
  app.emit('browser-window-focus')
  expect(next.webContents.send).toHaveBeenCalledTimes(1)
  expect(next.webContents.send).toHaveBeenCalledWith('theme:system', handlers.get('theme:system')!())
  app.emit('will-quit')
  expect(dispose).toHaveBeenCalledOnce()
  expect(theme.listenerCount('updated')).toBe(0)
  expect(app.listenerCount('browser-window-focus')).toBe(0)
  app.emit('window-all-closed')
  expect(app.quit).toHaveBeenCalledTimes(process.platform === 'darwin' ? 0 : 1)
})

it('两个目录选择器共用父窗口，但保留各自的默认路径、创建权限和写入边界', async () => {
  await boot()
  const pdf = handlers.get('dialog:pickPdfDir')!
  const output = handlers.get('dialog:pickDir')!
  pick.mockResolvedValueOnce({ canceled: true, filePaths: ['/ignored'] })
  expect(await pdf()).toBeNull()
  expect(pick).toHaveBeenCalledWith(windows[0], { properties: ['openDirectory'], defaultPath: config.pdfDir })
  pick.mockResolvedValueOnce({ canceled: false, filePaths: ['x'.repeat(MAX_EXPORT_PATH_LENGTH + 1)] })
  expect(await output(null, '选目录')).toBeNull()
  expect(pick).toHaveBeenLastCalledWith(windows[0], {
    title: '选目录', properties: ['openDirectory', 'createDirectory'], defaultPath: config.exportDir
  })
  expect(saveConfig).not.toHaveBeenCalled()
  pick.mockResolvedValueOnce({ canceled: false, filePaths: ['/chosen'] })
  expect(await pdf()).toBe('/chosen')
  expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ pdfDir: '/chosen', exportDir: '/out' }))
})

it('协议在读取快照前拒绝坏路径，只取目录内或已登记的附件，跟随快照失效', async () => {
  await boot()
  const request = (p: string) => new Request('mendeley://pdf/' + encodeURIComponent(p))
  expect((await serve(new Request('mendeley://other/test'))).status).toBe(404)
  expect((await serve(new Request('mendeley://pdf/%xx'))).status).toBe(400)
  expect((await serve(request('x'.repeat(MAX_EXTERNAL_URL_LENGTH)))).status).toBe(400)
  expect(snapshot).not.toHaveBeenCalled()
  const outside = path.resolve('other', 'example #1.pdf')
  const long = path.dirname(outside) + '/x/..'.repeat(MAX_EXPORT_PATH_LENGTH) + '/' + path.basename(outside)
  snapshot.mockResolvedValueOnce({ docs: [{ localPdf: long }] })
  expect((await serve(request(outside))).status).toBe(403)
  expect(fetchPdf).not.toHaveBeenCalled()
  snapshot.mockResolvedValueOnce({ docs: [{ localPdf: outside }] })
  expect(await (await serve(request(outside))).text()).toBe('pdf')
  expect(fetchPdf.mock.calls[0][0]).toBe(pathToFileURL(outside).href)
  expect((await serve(request(outside))).status).toBe(403)
  const inside = path.join(config.pdfDir, 'test.pdf')
  expect(await (await serve(request(inside))).text()).toBe('pdf')
})

it('响应头到达后仍转发取消，流结束后移除监听、定时器和读取锁', async () => {
  await boot()
  vi.useFakeTimers()
  const source = new Response(new ReadableStream())
  fetchPdf.mockResolvedValueOnce(source)
  const req = new Request('mendeley://pdf/' + encodeURIComponent(path.join(config.pdfDir, 'test.pdf')))
  const off = vi.spyOn(req.signal, 'removeEventListener')
  const answer = await serve(req)
  const signal = fetchPdf.mock.calls[0][1].signal
  expect(source.body!.locked).toBe(true)
  expect(signal.aborted).toBe(false)
  vi.advanceTimersByTime(30_000)
  expect(signal.aborted).toBe(true)
  await answer.body!.cancel()
  expect(source.body!.locked).toBe(false)
  expect(off).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
})
