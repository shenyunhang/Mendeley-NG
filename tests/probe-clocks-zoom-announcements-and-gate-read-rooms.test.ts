/**
 * A pass over the chains the previous round left half-bounded: the ~60
 * `executeJavaScript` probes of the perf harness and the ~14 of the demo
 * launcher, the zoom percentage that rode a polite live region once per
 * frame, the data-layer gate that accepted `[{}]`, and the read-side rooms of
 * three publication gates. Source-shape guards, real script exits and pure
 * rules only: no window, no network, no userData.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { raceWithTimeout } from '../src/lib/ipcTimeout'
import { createZoomWheelSchedule, ZOOM_WHEEL_FRAME_MS } from '../src/lib/zoomWheelSchedule'
import { importTokenFrom } from '../electron/main/mendeley'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.dir } }))

const ROOT = path.resolve(__dirname, '..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const runScript = (script: string, ...args: string[]) =>
  spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args],
    { cwd: ROOT, encoding: 'utf8', timeout: 30000 })

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('every renderer probe in the perf harness has two clocks', () => {
  it('the probe clock and the chain clock wrap the one js helper', () => {
    const src = read('electron/main/perf.ts')
    expect(src).toContain('const MAX_PERF_PROBE_MS = 60_000')
    expect(src).toContain('const MAX_PERF_CHAIN_MS = 15 * 60_000')
    expect(src).toContain("import { raceWithTimeout } from '../../src/lib/ipcTimeout'")
    const head = 'const js = (s: string) => {'
    const js = src.slice(src.indexOf(head), src.indexOf("log('start-up IPC'"))
    expect(js).toContain('if (Date.now() >= chainDeadline)')
    expect(js).toContain('raceWithTimeout(')
    expect(js).toContain('w.webContents.executeJavaScript(s)')
    expect(js).toContain('renderer probe timed out after')
    expect(src.indexOf('const chainDeadline = Date.now() + MAX_PERF_CHAIN_MS'))
      .toBeLessThan(src.indexOf(head))
    expect((src.match(/await samplePerfMemory\(js\)/g) ?? [])).toHaveLength(4)
    expect((src.match(/w\.webContents\.executeJavaScript\(/g) ?? [])).toHaveLength(1)
  })

  it('a probe that never settles rejects with the named clock instead of hanging', async () => {
    await expect(raceWithTimeout(new Promise(() => {}), 5, () => new Error('perf probe clock')))
      .rejects.toThrow('perf probe clock')
  })
})

describe('the demo launcher clocks each script and releases its subscription', () => {
  const demo = () => read('electron/main/demo.ts')

  it('run() shares one clock instead of calling executeJavaScript bare', () => {
    const src = demo()
    expect(src).toContain('const DEMO_SCRIPT_TIMEOUT_MS = 10_000')
    expect(src).toContain('const run = (body: string) => raceWithTimeout(')
    expect(src).toContain('w.webContents.executeJavaScript(`(() => {')
    expect(src.indexOf('const run = (body: string) => raceWithTimeout('))
      .toBeLessThan(src.indexOf('const waitFor ='))
    // waitFor's own remaining-budget race is unchanged.
    expect(src).toContain('Math.max(1, end - Date.now())')
    expect(src).toContain('const probe = (script: string)')
  })

  it('unsubscribe happens before the diagnostics and does not depend on their winner', () => {
    const src = demo()
    const stop = "await raceWithTimeout(run('window.stopDemoIndex?.()'), 3000).catch(() => undefined)"
    expect(src).toContain(stop)
    expect(src.indexOf(stop)).toBeLessThan(src.indexOf('const evidence = await raceWithTimeout'))
    const evidence = src.slice(src.indexOf('const evidence = await raceWithTimeout'),
      src.indexOf("log('index status and last progress'"))
    expect(evidence).not.toContain('stopDemoIndex')
    expect(evidence).toContain('window.api.ftStatus()')
  })
})

describe('one pinch is not sixty polite sentences', () => {
  it('the changing number sits in an off subtree of the status region', () => {
    const src = read('src/components/PdfViewer.tsx')
    const start = src.indexOf('className="pdf-zoom-val"')
    const end = src.indexOf('{Math.round(scale * 100)}%')
    const block = src.slice(start - 20, end + 60)
    expect(block).toContain('role="status"')
    expect(block).toContain('aria-live="polite"')
    expect(block).toContain('<span aria-live="off">{Math.round(scale * 100)}%</span>')
    expect(block).toContain('title={t(\'按住 Ctrl 滚动滚轮即可缩放\')}')
    expect(src.indexOf('<span className="sr-only">{t(\'按住 Ctrl 滚动滚轮即可缩放\')}</span>'))
      .toBeGreaterThan(end)
  })

  it('a frame-sized coalescer still writes once per frame, which is the flood source', () => {
    expect(ZOOM_WHEEL_FRAME_MS).toBe(16)
    let frame = 0
    const runs: (() => void)[] = []
    let applied = 0
    const schedule = createZoomWheelSchedule(
      (run) => { runs.push(run); return ++frame },
      () => undefined,
      () => { applied++ }
    )
    for (let i = 0; i < 100; i++) schedule.push(-10)
    expect(frame).toBe(1)
    runs[0]()
    expect(applied).toBe(1)
    for (let i = 0; i < 100; i++) schedule.push(-10)
    runs[1]()
    expect(applied).toBe(2)
  })
})

describe('the data-layer gate refuses an impostor token and a shapeless sample', () => {
  const src = () => read('scripts/check-api.mjs')

  it('the local token read has a stat room, a read room and a top-level shape door', () => {
    const api = src()
    expect(api).toContain('const MAX_CHECK_API_TOKEN_BYTES = 1024 * 1024')
    expect(api).toContain('const size = fs.statSync(TOKEN_PATH).size')
    expect(api).toContain('if (text.length > MAX_CHECK_API_TOKEN_BYTES)')
    expect(api).toContain('if (!value || typeof value !== \'object\' || Array.isArray(value))')
    expect(api.indexOf('const size = fs.statSync(TOKEN_PATH).size'))
      .toBeLessThan(api.indexOf('text = fs.readFileSync(TOKEN_PATH'))
    expect((api.match(/boundedBody\(/g) ?? [])).toHaveLength(5)
  })

  it('a document sample needs an id, in the branch and in the final verdict', () => {
    const api = src()
    expect(api).toContain('function isDocumentSample(value)')
    expect(api).toContain("typeof value.id === 'string'")
    expect(api).toContain('!isDocumentSample(r.json[0])')
    expect(api).toContain('(r.json.length === 0 || isDocumentSample(r.json[0]))')
    expect(api.indexOf('if (Array.isArray(r.json) && r.json.length > 0 && !isDocumentSample'))
      .toBeLessThan(api.indexOf('k in d ?'))
  })

  it('a null token answers with the named refusal, not a TypeError', () => {
    const dir = tempDir('check-api-null-')
    const file = path.join(dir, 'token.json')
    fs.writeFileSync(file, 'null', 'utf8')
    const r = runScript('check-api.mjs', file)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('不是 token 对象')
    expect(r.stderr).not.toContain('Cannot read properties of null')
  })

  it('an array token answers with the same named refusal', () => {
    const dir = tempDir('check-api-array-')
    const file = path.join(dir, 'token.json')
    fs.writeFileSync(file, '["a"]', 'utf8')
    const r = runScript('check-api.mjs', file)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('不是 token 对象')
  })

  it('an oversized token is refused before it is parsed', () => {
    const dir = tempDir('check-api-room-')
    const file = path.join(dir, 'token.json')
    fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 16), 'utf8')
    const r = runScript('check-api.mjs', file)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('token 文件超过 1 MiB')
  })
})

describe('publication gates bound what they read and how long they run', () => {
  it('the manifest stat precedes the buffered read and the read-side room survives', () => {
    const src = read('scripts/verify-update-manifest.mjs')
    expect(src).toContain('const MAX_MANIFEST_CHAIN_MS = 10 * 60_000')
    expect(src).toContain('const manifestStat = await lstat(manifestPath)')
    expect(src).toContain('if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES)')
    expect(src.indexOf('const manifestStat = await lstat(manifestPath)'))
      .toBeLessThan(src.indexOf('const manifestBytes = await readFile(manifestPath)'))
    expect(src.indexOf('if (manifestBytes.length > MAX_MANIFEST_BYTES)'))
      .toBeGreaterThan(src.indexOf('const manifestBytes = await readFile(manifestPath)'))
    expect((src.match(/withinChainClock\(\)/g) ?? [])).toHaveLength(2)
    // The companion blockmap deliberately keeps one read for both size and
    // bytes: a second stat would reintroduce the stat→read identity window.
    expect(src).not.toContain('mapStat')
    expect(src).toContain('mapBytes = await readFile(path.join(directory, mapName))')
  })

  it('verify-build refuses a huge bundle, a huge source tree and an unbounded channel set', () => {
    const src = read('scripts/verify-build.mjs')
    for (const room of ['MAX_VERIFY_BUILD_BUNDLE_BYTES', 'MAX_VERIFY_BUILD_SOURCE_CHARS',
      'MAX_VERIFY_BUILD_SOURCE_TOTAL_CHARS', 'MAX_VERIFY_BUILD_CHANNELS']) {
      expect(src).toContain('const ' + room + ' =')
    }
    expect(src.indexOf('if (declared > MAX_VERIFY_BUILD_BUNDLE_BYTES) fail('))
      .toBeLessThan(src.indexOf('fs.readFileSync(file)'))
    expect(src).toContain('if (fs.statSync(full).size > MAX_VERIFY_BUILD_SOURCE_CHARS * 2)')
    expect(src).toContain('sourceChars > MAX_VERIFY_BUILD_SOURCE_TOTAL_CHARS')
    expect(src).toContain("if (found.size >= MAX_VERIFY_BUILD_CHANNELS) fail('too many IPC channels to verify')")
    expect(src).toContain('const mainSrc = mainSources.join(')
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
  })
})

describe('forced colours and the thin scrollbar thumbs stay consistent', () => {
  it('the star takes the system outline offset in forced colours', () => {
    const base = read('src/styles/base.css')
    const forced = base.slice(base.indexOf('@media (forced-colors: active)'))
    expect(forced).toContain('button.star:focus-visible {')
    expect(forced).toContain('outline-offset: 1px;')
    expect(read('src/styles/overlays.css')).toContain('outline-offset: -2px;')
  })

  it('the 6px bars clip the thumb to the padding box like the global thumb', () => {
    const css = read('src/styles/first-run.css')
    const rule = css.slice(css.indexOf('.toolbar::-webkit-scrollbar-thumb,'),
      css.indexOf(':is(.toolbar, .pdf-bar, .ann-box)'))
    expect(rule).toContain('background: var(--scroll-thumb);')
    expect(rule).toContain('background-clip: padding-box;')
    expect(read('src/styles/base.css')).toContain('background-clip: padding-box;')
  })
})

describe('importing a token that is legal JSON but not an object', () => {
  // Own this directory directly: `afterEach` clears `dirs` after every test,
  // which would remove the profile between the two cases.
  beforeAll(() => { profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-import-shape-')) })
  afterAll(() => { fs.rmSync(profile.dir, { recursive: true, force: true }) })

  it('the shape door sits before the field access', () => {
    const src = read('electron/main/mendeley.ts')
    const door = src.slice(src.indexOf('export function importTokenFrom('))
    expect(door).toContain('if (!tok || typeof tok !== \'object\' || Array.isArray(tok))')
    expect(door.indexOf('if (!tok || typeof tok !== \'object\''))
      .toBeLessThan(door.indexOf('if (!tok.access_token)'))
    expect((src.match(/tokenFieldsAllowed\(/g) ?? [])).toHaveLength(6)
  })

  it('a null file gets the named answer the IPC handler can render', () => {
    const file = path.join(profile.dir, 'null.json')
    fs.writeFileSync(file, 'null', 'utf8')
    expect(() => importTokenFrom(file)).toThrow('token file has no access_token')
  })
})
