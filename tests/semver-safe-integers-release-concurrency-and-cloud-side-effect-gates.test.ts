import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Round-78 gates: the release comparator's numeric domain, the one workflow
 * that can write a Release, the macOS arm of the signature gate, the leftover
 * unbounded read after the acceptance clock, and three main-process arms where
 * a cloud or filesystem side effect happened before a refusal belonged.
 */
const ROOT = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
const semver = () => read('scripts/semver.mjs')
const release = () => read('.github/workflows/release.yml')
const signcheck = () => read('scripts/signcheck.mjs')
const smoke = () => read('scripts/smoke-update-schedule.mjs')
const docs = () => read('electron/main/ipc/docs.ts')
const files = () => read('electron/main/ipc/files.ts')
const system = () => read('electron/main/ipc/system.ts')
const fulltext = () => read('electron/main/fulltext.ts')

describe('the release comparator refuses versions it cannot order exactly', () => {
  it('keeps ordinary tags and prereleases unchanged', () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { parseSemver, compareSemver } from './scripts/semver.mjs'
      const cmp = (a, b) => compareSemver(parseSemver(a), parseSemver(b))
      const cases = [
        ['v0.1.136', 'v0.1.135', 1],
        ['0.1.10', '0.1.9', 1],
        ['1.0.0', '1.0.0-rc.1', 1],
        ['1.0.0-alpha.2', '1.0.0-alpha.10', -1],
        ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1],
        ['1.0.0-beta.11', '1.0.0-rc.1', -1]
      ]
      for (const [a, b, want] of cases) {
        if (cmp(a, b) !== want) throw new Error(a + ' vs ' + b)
      }
      if (parseSemver('  v0.1.139-rc.1  ')?.core.join('.') !== '0.1.139') throw new Error('valid tag rejected')
      if (parseSemver('1.0.0-alpha.beta.1')?.pre.length !== 3) throw new Error('prerelease shortened')
      console.log('ok')
    `], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('ok')
    expect(result.status).toBe(0)
  })

  it('refuses folded core segments, folded numeric identifiers and unbounded identifier lists', () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { parseSemver } from './scripts/semver.mjs'
      const bad = [
        'v9007199254740993.0.0',
        'v9999999999999999999999999999999999999999.0.0',
        '0.1.9007199254740993',
        '1.0.0-9007199254740992.z',
        '1.0.0-' + 'a.'.repeat(20) + 'z',
        '1.0.0-' + 'a'.repeat(41)
      ]
      for (const tag of bad) {
        if (parseSemver(tag) !== null) throw new Error('out-of-domain tag accepted: ' + tag)
      }
      console.log('ok')
    `], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('ok')
    expect(result.status).toBe(0)
  })

  it('bounds the domain in parseSemver so no consumer can compare folded values', () => {
    const src = semver()
    expect(src).toContain('const MAX_PRERELEASE_IDENTIFIERS = 8')
    expect(src).toContain('const MAX_PRERELEASE_IDENTIFIER_CHARS = 40')
    expect(src).toContain('const core = [Number(m[1]), Number(m[2]), Number(m[3])]')
    expect(src).toContain('if (!core.every(Number.isSafeInteger)) return null')
    expect(src).toContain('/^\\d+$/.test(id) && !Number.isSafeInteger(Number(id))')
    expect(src.indexOf('if (!core.every(Number.isSafeInteger)) return null'))
      .toBeLessThan(src.indexOf('export function compareSemver'))
    expect((src.match(/return \{ core, pre \}/g) ?? [])).toHaveLength(1)
  })
})

describe('the only write-token workflow queues its runs', () => {
  it('declares one concurrency group before the job list', () => {
    const src = release()
    expect(src).toContain('concurrency:')
    expect(src).toContain('group: ${{ github.workflow }}-release')
    expect(src).toContain('cancel-in-progress: false')
    expect((src.match(/^concurrency:/gm) ?? [])).toHaveLength(1)
    expect(src.indexOf('concurrency:')).toBeLessThan(src.indexOf('permissions:'))
    expect(src.indexOf('concurrency:')).toBeLessThan(src.indexOf('jobs:'))
    expect(src).not.toContain('cancel-in-progress: true')
  })

  it('keeps the three job deadlines and the read-only default token', () => {
    const src = release()
    expect((src.match(/timeout-minutes:/g) ?? [])).toHaveLength(3)
    expect(src.indexOf('cancel-in-progress: false')).toBeLessThan(src.indexOf('permissions:'))
    expect(src.indexOf('permissions:')).toBeLessThan(src.indexOf('contents: read'))
    expect(src.slice(src.indexOf('\n  publish:'))).toContain('contents: write')
  })
})

describe('the signature count gate covers every platform arm', () => {
  it('counts the artifacts inside needArtifacts, before any OS-call loop', () => {
    const src = signcheck()
    expect(src).toContain('if (found.length > MAX_SIGNCHECK_INSTALLERS)')
    expect(src.indexOf('if (found.length > MAX_SIGNCHECK_INSTALLERS)'))
      .toBeLessThan(src.indexOf('function checkWindows'))
    expect(src.indexOf('if (found.length > MAX_SIGNCHECK_INSTALLERS)'))
      .toBeLessThan(src.indexOf('for (const zip of needArtifacts'))
    expect(src.indexOf('if (found.length > MAX_SIGNCHECK_INSTALLERS)'))
      .toBeLessThan(src.indexOf('const installers = needArtifacts(names, '))
  })

  it('leaves the Windows argv gate and the three clocked calls intact', () => {
    const src = signcheck()
    expect(src).toContain('const MAX_SIGNCHECK_INSTALLERS = 16')
    expect(src).toContain('if (installers.length > MAX_SIGNCHECK_INSTALLERS)')
    expect(src).toContain('if (script.length > MAX_SIGNCHECK_SCRIPT_CHARS)')
    expect((src.match(/timeout: OS_CALL_TIMEOUT_MS/g) ?? [])).toHaveLength(3)
    expect(src).toContain("needArtifacts(names, '.exe', 'dist:windows')")
    expect(src).toContain("needArtifacts(names, '.dmg', 'dist:macos')")
    expect(src).toContain("for (const zip of needArtifacts(names, '.zip', 'dist:macos'))")
  })
})

describe('the acceptance result file has its own byte room', () => {
  it('bounds the text before JSON.parse, not after', () => {
    const src = smoke()
    expect(src).toContain('const MAX_UPDATE_RESULT_BYTES = 1024 * 1024')
    expect(src).toContain('if (bytes.length > MAX_UPDATE_RESULT_BYTES)')
    expect(src).toContain('JSON.parse(bytes.toString(\'utf8\'))')
    expect(src).not.toContain("fs.readFileSync(resultFile, 'utf8')")
    expect(src.indexOf('if (bytes.length > MAX_UPDATE_RESULT_BYTES)'))
      .toBeLessThan(src.indexOf('const required = {'))
  })

  it('keeps the clock that really sets the timeout flag', () => {
    const src = smoke()
    expect(src).toContain('const stop = () => { timedOut = true; child.kill() }')
    expect(src).toContain('clearTimeout(timer)')
    expect(src).toContain('timer.unref()')
  })
})

describe('pdfDir is bounded before cloud or filesystem side effects', () => {
  it('doc:importPdf refuses the folder before the upload creates a record', () => {
    const src = docs()
    const gate = 'if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) throw new Error(\'pdf folder path exceeded its ceiling\')'
    expect(src).toContain(gate)
    expect(src.indexOf(gate)).toBeLessThan(src.indexOf('settledWork(fsp.mkdir(dir, { recursive: true }))'))
    expect(src.indexOf(gate)).toBeLessThan(src.indexOf('await c.createDocumentFromFile(name, buf)'))
    expect(src).toContain('MAX_EXPORT_PATH_LENGTH,')
  })

  it('pdf:download refuses the folder before the two cloud calls', () => {
    const src = files()
    const gate = 'if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return { ok: false, error: CLOUD_INPUT_REFUSED }'
    expect(src).toContain(gate)
    expect(src.indexOf(gate)).toBeLessThan(src.indexOf('settledWork(fsp.mkdir(dir, { recursive: true }))'))
    expect(src.indexOf(gate)).toBeLessThan(src.indexOf('const c = ensureClient()'))
    expect(src).toContain('CLOUD_INPUT_REFUSED,')
  })

  it('keeps the held mkdir promise in the same order in both files', () => {
    for (const src of [docs(), files()]) {
      expect(src).toContain('settledWork(fsp.mkdir(dir, { recursive: true }))')
      expect(src).toContain('takeSettled(await dirReady)')
      expect(src).not.toContain('fs.mkdirSync(dir')
      expect(src.indexOf('settledWork(fsp.mkdir(dir, { recursive: true }))'))
        .toBeLessThan(src.indexOf('takeSettled(await dirReady)'))
    }
  })
})

describe('a config write failure cannot retract a successful export', () => {
  it('owns a nested arm whose catch only warns', () => {
    const handler = system().slice(system().lastIndexOf("'dialog:saveText',"))
    const config = handler.indexOf('saveConfig({ ...restoreConfigAnswer')
    expect(config).toBeGreaterThan(-1)
    expect(handler.indexOf("console.warn('[mendeley-ng] could not remember the export folder:', e)"))
      .toBeGreaterThan(config)
    expect(handler.indexOf('return { path: r.filePath }'))
      .toBeGreaterThan(handler.indexOf("console.warn('[mendeley-ng] could not remember the export folder:', e)"))
    expect(handler.indexOf('return { path: r.filePath }'))
      .toBeLessThan(handler.indexOf('return { error: ipcErrorText(e) }'))
    expect(handler.slice(config).indexOf('return { error:')).toBeGreaterThan(
      handler.slice(config).indexOf('return { path: r.filePath }'))
  })

  it('keeps the bounded window and the three config writers', () => {
    const src = system()
    const handler = src.slice(src.lastIndexOf("'dialog:saveText',"))
    expect(handler.slice(0, 3600)).toContain('const exportDirFromDialog = path.dirname(r.filePath)')
    expect(handler.slice(0, 3600)).toContain('if (isWithinLength(exportDirFromDialog, MAX_EXPORT_PATH_LENGTH)) {')
    expect((src.match(/saveConfig\(\{ \.\.\.restoreConfigAnswer\(loadConfig\(\), configFallback\(\)\), /g) ?? []))
      .toHaveLength(3)
    expect((src.match(/isWithinLength\((?:pdfDir|dir), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
  })
})

/** The full-text harness: one real corpus file so the generator's yield count
 *  can be observed instead of only asserting that a line exists. */
const harness = vi.hoisted(() => ({
  dataDir: vi.fn(),
  loadLibrary: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '' }
}))

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn()
}))

vi.mock('../electron/main/store', () => ({
  dataDir: harness.dataDir,
  loadLibrary: harness.loadLibrary,
  loadLibrarySnapshot: harness.loadLibrary,
  loadLibrarySnapshotAsync: harness.loadLibrary
}))

let corpusDir = ''
let ft!: typeof import('../electron/main/fulltext')

function yieldedSteps<T>(it: Generator<void, T, void>): number {
  let n = 0
  let r = it.next()
  while (!r.done) {
    n++
    r = it.next()
  }
  return n
}

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  corpusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'round-78-fulltext-'))
  harness.dataDir.mockReturnValue(corpusDir)
  harness.loadLibrary.mockReturnValue({ docs: [], folders: [], syncedAt: '' })
  ft = await import('../electron/main/fulltext')
  ft.initFullText(corpusDir)
  // Every occurrence of the short word "aa" is preceded by a word character,
  // so wordBoundaryMatch stays false and the inner walk cannot break early.
  const body = 'xaa'.repeat(1400) + ' zz'
  fs.writeFileSync(path.join(corpusDir, 'fulltext.dat'), body, 'utf8')
  fs.writeFileSync(path.join(corpusDir, 'fulltext.json'), JSON.stringify({
    version: 2,
    pages: ft.fullTextPages(),
    bytes: Buffer.byteLength(body, 'utf8'),
    entries: {
      d0: {
        start: 0, len: body.length, bounds: [0, body.length],
        mtime: 1, size: 1, file: 'd0.pdf'
      }
    }
  }), 'utf8')
})

afterEach(() => {
  fs.rmSync(corpusDir, { recursive: true, force: true })
})

describe('the short-word inner walk yields like its three siblings', () => {
  it('places a probe gate inside the per-document indexOf loop', () => {
    const src = fulltext()
    const loop = src.indexOf('for (let local = piece.indexOf(t);')
    expect(loop).toBeGreaterThan(-1)
    expect(src.slice(loop, loop + 500)).toContain('if (++wordProbes % CHUNK_OFFSETS === 0) yield')
    expect(src.indexOf('let wordProbes = 0')).toBeLessThan(loop)
    expect((src.match(/if \(\+\+wordProbes % CHUNK_OFFSETS === 0\) yield/g) ?? [])).toHaveLength(2)
  })

  it('keeps the four occurrence checks and the other three walk yields', () => {
    const src = fulltext()
    expect((src.match(/occurrences\.length >= MAX_COVERAGE_OCCURRENCES/g) ?? [])).toHaveLength(4)
    // Words and phrases now share a single scan; both must pass its yield gate.
    const scan = src.indexOf('const at = body.indexOf(needle, cursor)')
    const gate = src.indexOf('if (++probes % CHUNK_OFFSETS === 0) yield', scan)
    expect(scan).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(scan)
    expect(gate).toBeLessThan(src.indexOf('if (coverageWords.length === 1)'))
    expect(src).toContain('if (++candidatesSeen % CHUNK_DOCS === 0) yield')
  })

  it('hands control back while one document holds thousands of short-word offsets', () => {
    // One initial yield plus two probe yields from the inner walk; without the
    // new gate the whole 1400-offset scan stays inside a single step.
    expect(yieldedSteps(ft.ftSearchSteps('aa zz'))).toBeGreaterThan(2)
  })

  it('still returns the same hits through both drivers', async () => {
    expect(await ft.ftSearchAsync('aa zz')).toEqual(ft.ftSearch('aa zz'))
  })
})
