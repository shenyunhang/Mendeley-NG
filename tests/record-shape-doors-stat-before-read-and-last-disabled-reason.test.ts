/**
 * One round of record-level answer doors, read-before-gate ceilings and the
 * last disabled reason.
 *
 * `Array.isArray` on a bounded `JSON.parse` answer says nothing about the
 * records *inside* the array: a legal 200 with `[null, "oops"]` used to throw
 * out of a `Promise.all` with no catch. The same shape mistake shows up in
 * the publish gates, where a byte ceiling placed after `readFileSync` cannot
 * bound the read itself, and in one disabled button whose tooltip still
 * described what pressing it would do instead of why it is off.
 *
 * Network, electron and pdf.js are replaced; the generated-asset gate is run
 * from a throwaway copy so no committed SVG is touched.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const stub = vi.hoisted(() => ({
  dataDir: vi.fn(() => ''),
  snapshot: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '', getVersion: () => '1.0.0', isPackaged: true }
}))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn()
}))
vi.mock('../electron/main/store', () => ({
  dataDir: stub.dataDir,
  currentLibrarySnapshot: () => ({ docs: [], folders: [] }),
  loadLibrarySnapshot: () => ({ docs: [], folders: [] }),
  loadLibrarySnapshotAsync: () => stub.snapshot()
}))

import { resolveIdentifier } from '../electron/main/lookup'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** A response-like double with no stream: readBoundedResponseJson uses the
 *  `json()` fallback, and readBoundedResponseText the `text()` fallback. */
const answer = (value: unknown) => ({
  ok: true,
  json: async () => value,
  text: async () => ''
})
const fetchByUrl = (byUrl: (url: string) => unknown) =>
  vi.stubGlobal('fetch', async (url: string) => answer(byUrl(url)))

afterEach(() => vi.unstubAllGlobals())

describe('a record inside a shaped array is not a candidate', () => {
  it('a catalogue array of nulls and strings keeps only its records', async () => {
    fetchByUrl((url) => url.includes('/catalog?') ? [null, 'oops', [], { title: 'T' }] : {})
    const got = await resolveIdentifier('10.1234/x', 'tok')
    expect(got).toHaveLength(1)
    expect(got[0]!.title).toBe('T')
    expect(got[0]!.from).toBe('catalog')
  })

  it('catalogue authors with non-record entries keep their valid names', async () => {
    fetchByUrl((url) => url.includes('/catalog?')
      ? [{ title: 'T', authors: [null, 42, 'Doe', { first_name: 'A', last_name: 'Doe' }] }]
      : {})
    const got = await resolveIdentifier('10.1234/x', 'tok')
    expect(got).toHaveLength(1)
    expect(got[0]!.patch.authors).toEqual([{ first_name: 'A', last_name: 'Doe' }])
  })

  it('a /works items list of non-records still answers its arXiv lane', async () => {
    fetchByUrl((url) => url.includes('api.crossref.org/works?')
      ? { message: { items: [null, 'oops', { title: ['Some paper title'] }] } }
      : '')
    const got = await resolveIdentifier('Some paper title')
    expect(got.map((c) => c.from)).toContain('crossref')
    expect(got.find((c) => c.from === 'crossref')!.title).toBe('Some paper title')
  })

  it('a single-work Crossref author list skips non-records', async () => {
    fetchByUrl((url) => url.includes('/works/10.1234')
      ? { message: { title: ['T'], author: [null, 'oops', { family: 'Doe' }] } }
      : [])
    const got = await resolveIdentifier('10.1234/x', 'tok')
    expect(got).toHaveLength(1)
    expect(got[0]!.patch.authors).toEqual([{ first_name: '', last_name: 'Doe' }])
  })

  it('a /works record with a malformed author array does not discard its title', async () => {
    fetchByUrl((url) => url.includes('api.crossref.org/works?')
      ? { message: { items: [{ title: ['Some paper title'], author: [null, { family: 'Doe' }] }] } }
      : '')
    const got = await resolveIdentifier('Some paper title')
    const crossref = got.find((c) => c.from === 'crossref')
    expect(crossref?.patch.authors).toEqual([{ first_name: '', last_name: 'Doe' }])
  })

  it('the one door serves both loops and both author maps', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('function isCloudRecord(value: unknown): boolean')
    expect(src).toContain('typeof value === \'object\' && value !== null && !Array.isArray(value)')
    expect((src.match(/isCloudRecord/g) ?? [])).toHaveLength(5)
    expect((src.match(/filter\(isCloudRecord\)/g) ?? [])).toHaveLength(2)
    expect((src.match(/if \(!isCloudRecord\(it\)\) continue/g) ?? [])).toHaveLength(2)
    const works = src.indexOf('for (const it of (j?.message?.items ?? [])')
    const catalog = src.indexOf('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')
    expect(src.indexOf('if (!isCloudRecord(it)) continue', works)).toBeLessThan(src.indexOf('const t = cloudText(', works))
    expect(src.indexOf('if (!isCloudRecord(it)) continue', catalog)).toBeLessThan(src.indexOf('const title = cloudText(', catalog))
    expect(src.indexOf('.filter(isCloudRecord)')).toBeLessThan(src.indexOf('const given = cloudText(a.given)'))
  })
})

describe('publish and generated-asset gates bound the read itself', () => {
  let dir = ''
  let script = ''

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-shape-starfield-'))
    fs.mkdirSync(path.join(dir, 'scripts'))
    fs.copyFileSync(path.join(ROOT, 'scripts/make-starfield.mjs'), path.join(dir, 'scripts/make-starfield.mjs'))
    fs.copyFileSync(path.join(ROOT, 'scripts/_shared.mjs'), path.join(dir, 'scripts/_shared.mjs'))
    script = path.join(dir, 'scripts/make-starfield.mjs')
    expect(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status).toBe(0)
  })

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('--check still accepts the eight generated assets', () => {
    expect(spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' }).status).toBe(0)
  })

  it('--check refuses an inflated asset before decoding it', () => {
    const file = path.join(dir, 'assets', fs.readdirSync(path.join(dir, 'assets'))[0]!)
    fs.appendFileSync(file, 'x'.repeat(4 * 1024 * 1024 * 2 + 16))
    const r = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('文件过大')
  })

  it('the stat door sits before the read and the character door stays after it', () => {
    const src = read('scripts/make-starfield.mjs')
    const stat = src.indexOf('fs.statSync(file).size > MAX_STARFIELD_TEXT_CHARS * 2')
    expect(stat).toBeGreaterThan(-1)
    expect(stat).toBeLessThan(src.indexOf('current = fs.readFileSync(file, \'utf8\')'))
    expect(src.indexOf('current.length > MAX_STARFIELD_TEXT_CHARS')).toBeGreaterThan(stat)
    expect(src.indexOf('catch (e)')).toBeLessThan(src.indexOf('current.replace(/\\r\\n/g'))
  })

  it('the asset gate asks its cached stat before the buffered read', () => {
    const src = read('scripts/verify-release-assets.mjs')
    const stat = src.indexOf('if (statOf(assets.manifest).size > MAX_ASSET_MANIFEST_BYTES) fail(')
    expect(stat).toBeGreaterThan(-1)
    expect(stat).toBeLessThan(src.indexOf('const manifestBytes = fs.readFileSync('))
    expect(src.indexOf('if (manifestBytes.length > MAX_ASSET_MANIFEST_BYTES) fail(')).toBeGreaterThan(stat)
    expect(src.indexOf('const statCache = new Map()')).toBeLessThan(stat)
    expect((src.match(/fs\.statSync\(/g) ?? [])).toHaveLength(1)
  })

  it('an acceptance result that is not an object gets a named failure', () => {
    const src = read('scripts/smoke-update-schedule.mjs')
    const gate = src.indexOf('if (!result || typeof result !== \'object\' || Array.isArray(result))')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(src.indexOf('const required = {'))
    expect(src).toContain('[update-smoke] result JSON is not an object ')
  })
})

describe('the credential writer bounds and owns its answer', () => {
  it('the byte ceiling and the body-read failure arm precede JSON.parse', () => {
    const src = read('scripts/get-token.mjs')
    const cap = src.indexOf('const MAX_TOKEN_BODY = 1024 * 1024')
    const text = src.indexOf('text = await res.text()')
    const gate = src.indexOf('if (text.length > MAX_TOKEN_BODY)')
    expect(cap).toBeGreaterThan(-1)
    expect(cap).toBeLessThan(text)
    expect(text).toBeLessThan(gate)
    expect(gate).toBeLessThan(src.indexOf('tok = JSON.parse(text)'))
    expect(src).toContain('换 token 失败：读取响应失败')
    expect(src).toContain('换 token 失败：响应体超过 1 MiB，拒绝解析')
  })

  it('a primitive token answer is refused before the client id assignment', () => {
    const src = read('scripts/get-token.mjs')
    const gate = src.indexOf('if (!tok || typeof tok !== \'object\' || Array.isArray(tok))')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(src.indexOf('tok.client_id = clientId'))
    expect(src).toContain('换 token 失败：响应不是对象')
  })

  it('the write is exclusive so a second instance cannot overwrite the first', () => {
    const src = read('scripts/get-token.mjs')
    expect(src).toContain('{ encoding: \'utf-8\', flag: \'wx\' }')
    expect(src.indexOf('fs.writeFileSync(out, JSON.stringify(tok, null, 2)'))
      .toBeGreaterThan(src.indexOf('tok.client_secret = clientSecret'))
    expect(src.indexOf('写入失败：')).toBeGreaterThan(src.indexOf('flag: \'wx\''))
    expect(src).toContain("from './_shared.mjs'")
  })
})

describe('the last disabled reason and the two export answers', () => {
  it('the retry button swaps its tooltip and announces why it is off', () => {
    const src = read('src/components/AddByIdView.tsx')
    const title = src.indexOf('title={busy')
    expect(title).toBeGreaterThan(-1)
    expect(src.indexOf('? t(\'查询中…\')', title)).toBeGreaterThan(title)
    expect(src.indexOf('只重新查这一个标识符，其它结果和勾选都会保留', title)).toBeGreaterThan(title)
    expect(src).toContain('<span className="sr-only">{busy && t(\'查询中…\')}</span>')
    expect(src).not.toContain('busy ? t(\'添加中…\')')
    expect(src).not.toContain('busy ? t(\'查询中…\')')
    expect(src.indexOf('aria-busy={retrying === qi || undefined}'))
      .toBeLessThan(src.indexOf('onClick={() => void retryOne(qi)}'))
    expect((src.match(/aria-busy=\{busy \|\| undefined\}/g) ?? [])).toHaveLength(2)
  })

  it('the single-annotation export asks Array.isArray before filtering', () => {
    const src = read('src/lib/hooks/useExport.ts')
    const gate = src.indexOf('const rows = Array.isArray(all) ? all : []')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(src.indexOf('const picked = rows.filter('))
  })

  it('the leave-library export gates both of its local answers', () => {
    const src = read('src/lib/hooks/useExport.ts')
    const anns = src.indexOf('const anns: Annotation[] = Array.isArray(fresh) ? fresh : []')
    const notes = src.indexOf('const notes: Record<string, string> =')
    expect(anns).toBeGreaterThan(-1)
    expect(notes).toBeGreaterThan(anns)
    expect(src.indexOf('const annsOut = anns.filter(')).toBeGreaterThan(notes)
    expect(src.indexOf('const notesOut = target.filter(')).toBeGreaterThan(notes)
    expect(src).toContain("import type { Annotation, Doc } from '../../../shared/types'")
  })
})
