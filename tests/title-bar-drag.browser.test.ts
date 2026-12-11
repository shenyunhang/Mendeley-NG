import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * The custom Windows title bar is a normal DOM row. `-webkit-app-region` is
 * the only thing that makes it move the frameless window, and a declared drag
 * handle that ends up 0x0 is invisible to hit testing. Measure the computed
 * region at every point along the row instead of asserting that a selector
 * exists: that is what caught the empty `.grow` span with no width or height.
 */
const PROBE = `<script>
document.documentElement.classList.add('custom-title-bar');
const ready = async () => {
  for (let n = 0; n < 300; n++) {
    if (document.querySelector('.toolbar')) return
    await new Promise(r => setTimeout(r, 10))
  }
}
ready().then(() => setTimeout(async () => {
  const region = (el) => el
    ? (getComputedStyle(el).webkitAppRegion || getComputedStyle(el).getPropertyValue('-webkit-app-region'))
    : ''
  const measure = () => {
    const blank = []
    const controls = []
    for (let x = 3; x < window.innerWidth - 2; x += 8) {
      const el = document.elementFromPoint(x, 23)
      if (!el) continue
      const tag = el.tagName
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'A') {
        controls.push({ x, tag, region: region(el) })
      } else if (tag === 'DIV' && el.classList.contains('toolbar')) {
        blank.push({ x, region: region(el) })
      }
    }
    return { blank, controls }
  }
  // A narrow window makes the bar a horizontal scroller, and the reader can
  // scroll it. The gap between 全文 and the count badge in that state is the
  // blank space most often used to drag the window, so measure both states.
  const bar = document.querySelector('.toolbar')
  const initial = measure()
  bar.scrollLeft = 9999
  await new Promise(r => setTimeout(r, 0))
  const scrolled = measure()
  const menuButton = [...document.querySelectorAll('.toolbar button')]
    .find(b => b.textContent.includes('设置'))
  menuButton?.click()
  await new Promise(r => setTimeout(r, 200))
  const pop = document.querySelector('.menu-pop')
  const item = document.querySelector('.menu-pop .menu-item')
  const pre = document.createElement('pre')
  pre.id = 'probe'
  pre.textContent = JSON.stringify({
    states: [{ name: 'initial', ...initial }, { name: 'scrolled', ...scrolled }],
    menu: { opened: !!pop, popRegion: region(pop), itemRegion: region(item) }
  })
  document.body.appendChild(pre)
}, 400))
</script>`

const files = new Map<string, string | Uint8Array>()
const server = createServer((req, res) => {
  const url = (req.url ?? '').split('?')[0]
  if (url === '/' || url === '/index.html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(String(files.get('/index.html')).replace('<head>', '<head>' + PROBE))
  } else if (files.has(url)) {
    res.setHeader('Content-Type', url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : 'application/octet-stream')
    res.end(files.get(url))
  } else res.writeHead(404).end()
})

interface Probe {
  states: {
    name: string
    blank: { x: number, region: string }[]
    controls: { x: number, tag: string, region: string }[]
  }[]
  menu: { opened: boolean, popRegion: string, itemRegion: string }
}

// The build and the local server belong to the browser probe, not to the
// pure-Node suite. Skipping the suite (rather than only its `it`) keeps
// Windows/macOS and the release gate from paying for Vite on every run.
describe.skipIf(!process.env.CHROMIUM_BIN)('自定义标题栏的拖动区域', () => {
  beforeAll(async () => {
    const built = await build({ root: resolve('src'), configFile: false, envFile: false, publicDir: false,
      plugins: [react()], logLevel: 'silent', build: { write: false, minify: false } })
    if (Array.isArray(built) || !('output' in built)) throw Error('未生成渲染端资源')
    for (const f of built.output) files.set('/' + f.fileName, f.type === 'asset' ? f.source : f.code)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  }, 60000)
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('every empty part of the chrome row drags the window and controls keep their clicks', async () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('本地验证服务器未启动')
    const profile = await mkdtemp(join(tmpdir(), 'title-bar-drag-'))
    try {
      const { stdout } = await promisify(execFile)(process.env.CHROMIUM_BIN!, [
        '--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run', '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${profile}`,
        '--window-size=1500,950', '--virtual-time-budget=8000', '--dump-dom',
        `http://127.0.0.1:${address.port}/`
      ], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
      const m = stdout.match(/<pre id="probe">([\s\S]*?)<\/pre>/)
      expect(m, '探针没有产出结果').not.toBeNull()
      const data: Probe = JSON.parse(m![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
      expect(data.states.length).toBe(2)
      for (const state of data.states) {
        // Zero blanks means the hit test found something else over the row.
        expect(state.blank.length, `${state.name}: 工具栏没有可命中的空白`).toBeGreaterThan(3)
        for (const p of state.blank) expect(p.region, `${state.name}: x=${p.x} 的空白不可拖动`).toBe('drag')
        expect(state.controls.length).toBeGreaterThan(5)
        for (const p of state.controls) {
          expect(p.region, `${state.name}: x=${p.x} 的 ${p.tag} 被拖动区吞掉`).toBe('no-drag')
        }
      }
      expect(data.menu.opened, '设置菜单没有打开').toBe(true)
      expect(data.menu.popRegion).toBe('no-drag')
      expect(data.menu.itemRegion).toBe('no-drag')
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 4 }) }
  }, 45000)
})
