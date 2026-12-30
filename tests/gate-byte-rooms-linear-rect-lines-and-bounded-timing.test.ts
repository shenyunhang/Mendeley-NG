import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeRectsIntoLines } from '../src/lib/rectLines'
import { summariseIpcTimings, type IpcTimingRecord } from '../electron/main/ipc/timing'

const ROOT = path.resolve(__dirname, '..')
const LF = String.fromCharCode(10)
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const setupName = `Mendeley-NG-${version}-Setup.exe`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64')

/** The byte verifier reads the manifest, then the installer's SHA-512, then
 *  its companion blockmap. Seed the first two so a blockmap test can only
 *  fail in the blockmap arm. */
const seedWindows = (dir: string, manifestText?: string) => {
  const installer = Buffer.alloc(4096, 0x41)
  fs.writeFileSync(path.join(dir, setupName), installer)
  const digest = sha512(installer)
  fs.writeFileSync(path.join(dir, 'latest.yml'), manifestText ?? [
    'version: ' + version,
    'files:',
    '  - url: ' + setupName,
    '    sha512: ' + digest,
    '    size: ' + installer.length,
    'path: ' + setupName,
    'sha512: ' + digest,
    ''
  ].join(LF))
}
const run = (script: string, ...args: string[]) =>
  spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args],
    { cwd: ROOT, encoding: 'utf8', timeout: 30000 })

describe('line merge stays O(fragments × bounded lookback) on the render thread', () => {
  it('merges a dense y-sorted layer without scanning every earlier line', () => {
    const rects: { x: number; y: number; w: number; h: number }[] = []
    for (let line = 0; line < 400; line++) {
      for (let part = 0; part < 6; part++) {
        rects.push({ x: part * 10, y: line * 20, w: 10, h: 5 })
      }
    }
    let calls = 0
    const lines = mergeRectsIntoLines(rects, (l, r) => {
      calls++
      return Math.abs(l.y - r.y) < 3
    })
    expect(lines).toHaveLength(400)
    expect(lines[399]).toEqual({ x: 0, y: 7980, w: 60, h: 5 })
    // 32-line window: 6 * 32 predicate calls per line at most, never 6 * 400.
    expect(calls).toBeLessThanOrEqual(rects.length * 32)
    expect(calls).toBeLessThan(rects.length * 100)
  })

  it('a single matching line still absorbs every fragment', () => {
    const rects = Array.from({ length: 100 }, (_, i) => ({ x: i * 2, y: 0, w: 2, h: 4 }))
    expect(mergeRectsIntoLines(rects, () => true)).toEqual([{ x: 0, y: 0, w: 200, h: 4 }])
  })

  it('the injected predicate still decides, and caller rects are untouched', () => {
    const rects = [{ x: 0, y: 0, w: 10, h: 5 }, { x: 0, y: 20, w: 10, h: 5 }]
    expect(mergeRectsIntoLines(rects, (l, r) => Math.abs(l.y - r.y) < 3)).toHaveLength(2)
    expect(rects[0]).toEqual({ x: 0, y: 0, w: 10, h: 5 })
    const src = read('src/lib/rectLines.ts')
    expect(src).toContain('const MAX_MERGE_LINE_LOOKBACK = 32')
    expect(src).not.toContain('lines.find(')
  })
})

describe('the perf summary answers from a bounded, well-shaped list', () => {
  const record = (channel: string, syncMs: number): IpcTimingRecord =>
    ({ channel, syncMs, totalMs: syncMs, settled: 'sync' })

  it('five diagnostic exits share one MAX_RECORDS slice', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => record('c' + (i % 200), i % 17))
    const s = summariseIpcTimings(rows)
    expect(s.calls).toBe(4000)
    expect(s.slowest.length).toBeLessThanOrEqual(8)
    expect(Number.isFinite(s.blockedMs)).toBe(true)
    expect(Object.keys(s.byChannel).length).toBeLessThanOrEqual(128)
    expect(s.slowest.every((r) => Number.isFinite(r.syncMs))).toBe(true)
  })

  it('a non-string or oversized channel cannot become an unbounded answer key', () => {
    const s = summariseIpcTimings([
      record('ok', 3),
      { channel: 'x'.repeat(5000), syncMs: 4, totalMs: 4, settled: 'sync' },
      { channel: 42 as unknown as string, syncMs: 5, totalMs: 5, settled: 'sync' }
    ])
    expect(Object.keys(s.byChannel).sort()).toEqual(['', 'ok'])
    expect(s.byChannel['']).toEqual({ calls: 2, blockedMs: 9, worstBlockMs: 5 })
    expect(s.slowest.every((r) => r.channel.length <= 120)).toBe(true)
  })

  it('an ordinary short list keeps its exact answer', () => {
    const s = summariseIpcTimings([record('a', 12), record('a', 8), record('b', 3.5)])
    expect(s.calls).toBe(3)
    expect(s.byChannel['a']).toEqual({ calls: 2, blockedMs: 20, worstBlockMs: 12 })
    expect(s.slowest[0]).toEqual({ channel: 'a', syncMs: 12, settled: 'sync' })
    const src = read('electron/main/ipc/timing.ts')
    expect(src).toContain('const slowest = slowestIpc(list, 8)')
    expect(src).toContain('const MAX_TIMING_CHANNEL_CHARS = 120')
    expect(src).toContain('const list = injected.length > MAX_RECORDS ? injected.slice(0, MAX_RECORDS) : injected')
  })
})

describe('the publish byte verifier refuses oversized or expanding inputs', () => {
  it('both zlib arms and both text reads carry a named byte room', () => {
    const src = read('scripts/verify-update-manifest.mjs')
    expect(src).toContain('const MAX_MANIFEST_BYTES = 1024 * 1024')
    expect(src).toContain('const MAX_BLOCKMAP_BYTES = 8 * 1024 * 1024')
    expect(src).toContain('yaml.load(manifestBytes.toString')
    expect(src).toContain('entry.blockMapSize > MAX_BLOCKMAP_BYTES')
    expect((src.match(/maxOutputLength: MAX_BLOCKMAP_BYTES/g) ?? [])).toHaveLength(2)
  })

  it('an inflated latest.yml is refused before yaml.load parses it', () => {
    const dir = tempDir('gate-manifest-room-')
    seedWindows(dir, 'version: ' + version + LF + 'padding: ' + 'x'.repeat(1024 * 1024 + 16) + LF)
    const r = run('verify-update-manifest.mjs', 'windows', dir)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('manifest is too large')
  })

  it('a gzip-bomb companion blockmap is refused at inflate, not at parse', () => {
    const dir = tempDir('gate-blockmap-room-')
    seedWindows(dir)
    fs.writeFileSync(path.join(dir, setupName + '.blockmap'),
      gzipSync(Buffer.from('z'.repeat(8 * 1024 * 1024 + 16))))
    const r = run('verify-update-manifest.mjs', 'windows', dir)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('Invalid blockmap')
    expect(r.stderr).toMatch(/too large|ERR_BUFFER_TOO_LARGE|maxOutputLength|Cannot create a Buffer larger/)
  })

  it('a normal small blockmap still reaches the size comparison', () => {
    const dir = tempDir('gate-blockmap-normal-')
    seedWindows(dir)
    fs.writeFileSync(path.join(dir, setupName + '.blockmap'),
      gzipSync(Buffer.from(JSON.stringify({
        version: 2, files: [{ name: 'file', offset: 0, checksums: ['AAAA'], sizes: [1] }]
      }))))
    const r = run('verify-update-manifest.mjs', 'windows', dir)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('Blockmap size mismatch')
  })
})

describe('the data-layer check bounds the body as well as the clock', () => {
  const src = () => read('scripts/check-api.mjs')

  it('all four body exits go through boundedBody', () => {
    expect(src()).toContain('const MAX_CHECK_API_BODY = 1024 * 1024')
    expect(src()).toContain('async function boundedBody(res)')
    expect(src()).toContain('JSON.parse(await boundedBody(res))')
    expect(src()).toContain('JSON.parse(await boundedBody(r))')
    expect((src().match(/boundedBody\(/g) ?? [])).toHaveLength(5)
    expect(src()).not.toContain('await r.json()')
    expect(src()).not.toContain('(await res.text())')
    expect(src()).toContain('signal: AbortSignal.timeout(15000)')
  })

  it('the token shape gate from the previous round survives', () => {
    expect(src()).toContain('if (!usableToken(fresh?.access_token))')
    expect(src()).toContain('function usableToken(value)')
  })
})

describe('the build and signing gates bound their OS-call chains', () => {
  it('node --check has a chunk ceiling and a chain deadline without losing its two clocks', () => {
    const src = read('scripts/verify-build.mjs')
    expect(src).toContain('const MAX_VERIFY_BUILD_CHUNKS = 64')
    expect(src).toContain('const CHECK_CHAIN_BUDGET_MS = 120_000')
    expect(src).toContain('if (Date.now() >= chainDeadline) fail(')
    expect(src.indexOf('const chainDeadline = Date.now() + CHECK_CHAIN_BUDGET_MS'))
      .toBeLessThan(src.indexOf("execFileSync(process.execPath, ['--check', file]"))
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
  })

  it('the Authenticode -Command argv entry has both a count and a character room', () => {
    const src = read('scripts/signcheck.mjs')
    expect(src).toContain('const MAX_SIGNCHECK_INSTALLERS = 16')
    expect(src).toContain('const MAX_SIGNCHECK_SCRIPT_CHARS = 24_000')
    expect(src).toContain('if (installers.length > MAX_SIGNCHECK_INSTALLERS)')
    expect(src).toContain("if (script.length > MAX_SIGNCHECK_SCRIPT_CHARS)")
    expect(src.indexOf('if (script.length > MAX_SIGNCHECK_SCRIPT_CHARS)'))
      .toBeLessThan(src.indexOf("execFileSync("))
    expect((src.match(/timeout: OS_CALL_TIMEOUT_MS/g) ?? [])).toHaveLength(3)
  })

  it('the deadline check sits inside the same loop as the two clocked children', () => {
    const src = read('scripts/verify-build.mjs')
    const loop = src.slice(src.indexOf('for (const file of toCheck)'))
    expect(loop).toContain('if (Date.now() >= chainDeadline) fail(')
    expect(loop.indexOf('if (Date.now() >= chainDeadline)'))
      .toBeLessThan(loop.indexOf("execFileSync(process.execPath, ['--check', file]"))
  })
})

describe('generated-asset and asset-list gates read bounded text', () => {
  it('--check names a missing or inflated SVG as generated content', () => {
    const src = read('scripts/make-starfield.mjs')
    expect(src).toContain('const MAX_STARFIELD_TEXT_CHARS = 4 * 1024 * 1024')
    expect(src).toContain('current.length > MAX_STARFIELD_TEXT_CHARS')
    expect(src).toContain('if (!check) fs.mkdirSync(assets, { recursive: true })')
    expect(src.indexOf('catch (e)')).toBeLessThan(src.indexOf('current.replace(/\\r\\n/g'))
    const r = run('make-starfield.mjs', '--check')
    expect(r.status, r.stderr).toBe(0)
  })

  it('the asset gate buffers the manifest once and still accepts a normal set', () => {
    const src = read('scripts/verify-release-assets.mjs')
    expect(src).toContain('const MAX_ASSET_MANIFEST_BYTES = 1024 * 1024')
    expect(src).toContain('if (manifestBytes.length > MAX_ASSET_MANIFEST_BYTES) fail(')
    expect(src).toContain('const text = manifestBytes.toString')
    expect(src.match(/fs\.statSync\(/g)).toHaveLength(1)
    const dir = tempDir('gate-asset-room-')
    seedWindows(dir)
    fs.writeFileSync(path.join(dir, setupName + '.blockmap'), 'abcd')
    const r = run('verify-release-assets.mjs', 'windows', dir)
    expect(r.status, r.stderr).toBe(0)
  })

  it('an inflated manifest is refused before matchAll splits it', () => {
    const dir = tempDir('gate-asset-large-')
    seedWindows(dir, 'version: ' + version + LF + 'padding: ' + 'x'.repeat(1024 * 1024 + 16) + LF)
    const r = run('verify-release-assets.mjs', 'windows', dir)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('is too large')
  })
})
