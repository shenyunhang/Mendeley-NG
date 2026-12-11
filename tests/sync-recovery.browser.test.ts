import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

// 在页面脚本加载前安装模拟 IPC。浏览器没有 Electron preload，不读用户数据。
function scenario(route: string) {
  const firstRun = route === '/first'
  const offlineStart = route === '/offline'
  const local = { id: 'local', title: '离线样本文献' }
  const fresh = { id: 'cloud', title: '同步样本文献' }
  const library = { docs: firstRun ? [] : [local], folders: [], syncedAt: '' }
  const calls: boolean[] = []
  const replies = offlineStart ? ['startup-offline'] : firstRun ? ['offline', 'ok'] : ['401', '401', 'offline', 'ok']
  let cacheUnavailable = offlineStart
  let reads = 0
  const errors: string[] = []
  window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)))
  let status = (_s: unknown) => {}
  const api = {
    hasToken: async () => !firstRun,
    // 先返回账号状态，再返回「不自动同步」偏好，模拟不同 IPC 到达顺序。
    getConfig: () => new Promise((r) => setTimeout(() => r({ pdfDir: '', syncOnStart: firstRun || offlineStart, syncPdfsOnSync: false }), 100)),
    loadLibrary: async () => { reads++; return cacheUnavailable ? { error: '模拟读取失败' } : library },
    appVersion: async () => 'test', getSystemTheme: async () => ({ dark: true }),
    loadAnnotations: async () => [], loadNotes: async () => ({}),
    onSyncStatus: (cb: typeof status) => { status = cb; return () => {} },
    importToken: async () => ({ ok: true }),
    authorize: async (id: string, secret: string) => ({ ok: id === 'test-id' && secret === 'test-secret' }),
    sync: async (full: boolean) => {
      calls.push(full)
      const next = replies.shift()
      if (next === 'startup-offline') {
        status({ phase: 'error', message: 'fetch failed', done: 0, total: 0 })
        return { error: 'fetch failed' }
      }
      if (next === 'offline') throw Error('fetch failed')
      if (next === '401') {
        status({ phase: 'error', message: '401 unauthorized', done: 0, total: 0 })
        return { error: '401 unauthorized' }
      }
      if (next !== 'ok') throw Error('意外的额外同步')
      return { docs: [...library.docs, fresh], folders: [] }
    }
  }
  Object.defineProperty(window, 'api', { value: new Proxy(api, {
    get: (target, key: keyof typeof api) => target[key] ?? (/^on[A-Z]/.test(key) ? () => () => {} : async () => null)
  }) })

  const wait = async (predicate: () => unknown, label: string) => {
    for (let n = 0; n < 200; n++) {
      if (predicate()) return
      await new Promise((r) => setTimeout(r, 10))
    }
    throw Error('未出现：' + label)
  }
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name && !b.disabled)
  const click = async (name: string) => { await wait(() => button(name), name); button(name)!.click() }
  const text = (selector: string, part: string) => [...document.querySelectorAll(selector)].some((e) => e.textContent?.includes(part))
  const run = async () => {
    await wait(() => document.documentElement.dataset.skyMode, '配置加载')
    if (offlineStart) {
      await wait(() => calls.length === 1, '启动同步')
      await wait(() => button('重新读取本地库'), '本地读取失败时的重试入口')
      const before = reads
      cacheUnavailable = false
      await click('重新读取本地库')
      await wait(() => text('.row', local.title), '启动同步失败后重读的缓存文献')
      if (reads !== before + 1 || calls.length !== 1 || document.querySelector('.err, .setup, .status-line') || errors.length) {
        throw Error('离线重读不应重新同步、显示授权表单或留下云端错误')
      }
      return
    }
    if (firstRun) {
      await click('接入 Mendeley 账号…')
      await click('选择已有的 token 文件')
      await wait(() => text('[role=alert]', '当前没有已加载的本地文献'), '空库断网提示')
    } else {
      await wait(() => text('.row', local.title), '离线缓存列表')
      if (calls.length) throw Error('忽略了禁用启动同步的偏好')
      await click('同步云端')
      await wait(() => button('重新授权'), '授权恢复入口')
      if (!text('.row', local.title)) throw Error('授权失败遮住了缓存列表')
      await click('重新授权')
      await click('先离线使用（可以导入 PDF）')
      await wait(() => text('.row', local.title), '不授权直接返回文献')
      if (calls.length !== 1 || text('.status-line', '401')) throw Error('取消后重复同步或残留原始错误')
      await click('设置 ▾'); await click('设置…'); await click('重新全量同步')
      await click('重新授权')
      await wait(() => document.querySelector('.setup-auth'), '已有缓存时可打开授权表单')
      // Field order in the auth form, not placeholder text: those labels are
      // translated now, and a null querySelector used to surface as the
      // unreadable "Illegal invocation" from the native value setter.
      const fields = document.querySelectorAll<HTMLInputElement>('.setup-auth input')
      if (fields.length !== 2) throw Error('授权表单应有两个输入框')
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      for (const [i, value] of ['test-id', 'test-secret'].entries()) {
        setValue.call(fields[i], value)
        fields[i]!.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await click('授权并接入')
      await wait(() => text('[role=alert]', '本地这 1 篇照常能用'), '重新接入后断网提示')
    }
    await click('重试同步')
    await wait(() => text('.row', fresh.title), '重试成功后的新文献')
    const expected = firstRun ? [false, false] : [false, true, true, true]
    if (String(calls) !== String(expected)) throw Error('同步次数或模式不符：' + calls)
    if (errors.length || document.querySelector('[role=alert], .setup')) throw Error('残留错误或引导：' + errors)
  }
  void run().then(() => { document.title = 'PASS' }, (e) => { document.title = 'FAIL ' + e.message })
}

// 可选真实 DOM 验证：CHROMIUM_BIN 指向本机 Chromium。默认纯 Node 套件不需安装浏览器。
describe.skipIf(!process.env.CHROMIUM_BIN)('手动同步失败后的界面恢复', () => {
  const files = new Map<string, string | Uint8Array>()
  const server = createServer((req, res) => {
    const url = req.url ?? ''
    if (['/first', '/cached', '/offline'].includes(url)) {
      const script = `<script>(${scenario.toString()})(${JSON.stringify(url)})</script>`
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(String(files.get('/index.html')).replace('<head>', '<head>' + script))
    } else if (files.has(url)) {
      res.setHeader('Content-Type', url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : 'application/octet-stream')
      res.end(files.get(url))
    } else { res.writeHead(404).end() }
  })
  beforeAll(async () => {
    const built = await build({ root: resolve('src'), configFile: false, envFile: false, publicDir: false,
      plugins: [react()], logLevel: 'silent', build: { write: false, minify: false } })
    if (Array.isArray(built) || !('output' in built)) throw Error('未生成渲染端资源')
    for (const f of built.output) files.set('/' + f.fileName, f.type === 'asset' ? f.source : f.code)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  }, 60000)
  afterAll(() => new Promise<void>((r) => server.close(() => r())))
  it.each(['first', 'cached', 'offline'])('%s：失败可恢复，缓存不被清空', async (route) => {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('本地验证服务器未启动')
    const profile = await mkdtemp(join(tmpdir(), 'sync-ui-test-'))
    // Worst case is every wait() polling all 200 x 10ms turns (~2s of
    // virtual time each) across ~25 waits/clicks, so the budget has to be
    // above ~50s or a slow-but-correct run gets its DOM dumped too early.
    try {
      const { stdout } = await promisify(execFile)(process.env.CHROMIUM_BIN!, [
        '--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run', '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${profile}`,
        '--window-size=1280,800', '--virtual-time-budget=60000', '--dump-dom', `http://127.0.0.1:${address.port}/${route}`
      ], { timeout: 180000, maxBuffer: 4 * 1024 * 1024 })
      expect(stdout.match(/<title>([^<]*)<\/title>/)?.[1]).toBe('PASS')
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 4 }) }
  }, 200000)
})
