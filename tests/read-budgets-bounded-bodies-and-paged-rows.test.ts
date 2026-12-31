/**
 * A sixteenth pass: the read side gets the ceilings the write side already
 * had. Cloud responses are stream-bound on bytes, local JSON tables refuse
 * an over-sized Buffer before decoding, a paged walk refuses an unbounded
 * page, and the SSO popup belongs to the authorization attempt that opened
 * it. Pure rules plus source-shape guards: no browser, no Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  boundedUtf8,
  isAllowedCloudRedirect,
  isWithinByteCap,
  MAX_ARXIV_ENTRIES,
  MAX_CLOUD_DOWNLOAD_BYTES,
  MAX_CLOUD_RESPONSE_BYTES,
  MAX_CORPUS_BYTES,
  MAX_CROSSREF_ITEMS,
  MAX_LOCAL_TABLE_BYTES,
  MAX_PAGED_ROWS,
  MAX_PDF_LISTING_ENTRIES,
  MAX_REFS_CACHE_ENTRIES,
  MAX_RELEASE_NOTES_TEXT,
  pagedPageRowsAllowed,
  pagedTotalRowsAllowed,
  readBoundedResponseBytes,
  readBoundedResponseJson,
  readBoundedResponseText,
  type ResponseLike
} from '../shared/readBudget'
import {
  collectPaged,
  PagedCollectOverflowError
} from '../shared/paged'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const bytes = (s: string) => new TextEncoder().encode(s)

function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  let at = 0
  const state = { cancelled: false, released: false }
  const reader = {
    read: async () =>
      at < chunks.length
        ? { done: false, value: chunks[at++] }
        : { done: true, value: undefined },
    cancel: async () => { state.cancelled = true },
    releaseLock: () => { state.released = true }
  }
  const res: ResponseLike = {
    body: { getReader: () => reader },
    headers: { get: (name: string) => headers[name] ?? null },
    text: async () => '',
    json: async () => null,
    arrayBuffer: async () => new ArrayBuffer(0)
  }
  return { res, state }
}

describe('one set of ceilings for everything the app reads', () => {
  it('the caps leave headroom over every legitimate answer', () => {
    expect(MAX_CLOUD_DOWNLOAD_BYTES).toBe(256 * 1024 * 1024)
    expect(MAX_CORPUS_BYTES).toBeGreaterThan(MAX_CLOUD_DOWNLOAD_BYTES)
    expect(MAX_LOCAL_TABLE_BYTES).toBeGreaterThan(MAX_CLOUD_RESPONSE_BYTES)
    expect(MAX_PAGED_ROWS).toBeGreaterThan(200 * 100)
    expect(MAX_REFS_CACHE_ENTRIES).toBe(MAX_PDF_LISTING_ENTRIES)
    expect(MAX_CROSSREF_ITEMS).toBe(MAX_ARXIV_ENTRIES)
    expect(MAX_RELEASE_NOTES_TEXT).toBeGreaterThan(1024)
  })

  it('a byte cap is only satisfied by a finite, non-negative length', () => {
    expect(isWithinByteCap(10, 10)).toBe(true)
    expect(isWithinByteCap(11, 10)).toBe(false)
    for (const bad of [-1, NaN, Infinity]) expect(isWithinByteCap(bad, 10)).toBe(false)
    expect(isWithinByteCap(10, 0)).toBe(true) // a junk cap falls back to the default
  })

  it('local Buffers are decoded only after the byte check', () => {
    expect(boundedUtf8(bytes('中文 abc'), 64)).toBe('中文 abc')
    expect(boundedUtf8(bytes('abcdef'), 5)).toBeNull()
    expect(boundedUtf8(new Uint8Array([0xff, 0xfe]), 64)).toHaveLength(2)
    expect(boundedUtf8(new Uint8Array([0xff, 0xfe]), 64, true)).toBeNull()
  })
})

describe('a cloud response is bounded while it is being read', () => {
  it('a streamed text body is assembled from its chunks', async () => {
    const { res, state } = streamed([bytes('{"id":'), bytes('"x"}')])
    expect(await readBoundedResponseText(res)).toBe('{"id":"x"}')
    expect(state.released).toBe(true)
    expect(state.cancelled).toBe(false)
  })

  it('a stream that crosses the ceiling is cancelled, not drained', async () => {
    const { res, state } = streamed([bytes('12345'), bytes('67890'), bytes('tail')], {})
    expect(await readBoundedResponseText(res, 8)).toBeNull()
    expect(state.cancelled).toBe(true)
    expect(state.released).toBe(true)
  })

  it('a declared length above the ceiling refuses before reading a chunk', async () => {
    const { res, state } = streamed([bytes('abc')], { 'content-length': '999999999' })
    expect(await readBoundedResponseText(res, 8)).toBeNull()
    expect(state.cancelled).toBe(false)
    expect(state.released).toBe(false)
  })

  it('response-like doubles without a stream keep their text() shape', async () => {
    const double: ResponseLike = { text: async () => '{"id":"x"}' }
    expect(await readBoundedResponseText(double)).toBe('{"id":"x"}')
    expect(await readBoundedResponseText({ text: async () => 'x'.repeat(100) }, 8)).toBeNull()
  })

  it('JSON answers are parsed from bounded text when a stream exists', async () => {
    const { res } = streamed([bytes('{"a":'), bytes('1}')])
    expect(await readBoundedResponseJson(res)).toEqual({ a: 1 })
    const big = streamed([bytes('x'.repeat(100))])
    expect(await readBoundedResponseJson(big.res, 8)).toBeNull()
    expect(big.state.cancelled).toBe(true)
  })

  it('a null-body or test double falls back to json()', async () => {
    expect(await readBoundedResponseJson({ json: async () => ({ count: 7 }) }))
      .toEqual({ count: 7 })
    expect(await readBoundedResponseJson({})).toBeNull()
  })

  it('byte answers are bounded and returned in chunk order', async () => {
    const { res } = streamed([new Uint8Array([1, 2]), new Uint8Array([3])])
    expect([...(await readBoundedResponseBytes(res, 8) ?? [])]).toEqual([1, 2, 3])
    expect(await readBoundedResponseBytes(streamed([new Uint8Array(20)]).res, 8)).toBeNull()
    expect([...(await readBoundedResponseBytes({ arrayBuffer: async () => new Uint8Array([9]).buffer }, 8) ?? [])])
      .toEqual([9])
  })

  it('only an HTTPS, credential-free signed URL may receive the follow-up', () => {
    expect(isAllowedCloudRedirect('https://signed.example/file.pdf?x=1')).toBe(true)
    for (const bad of [
      'http://signed.example/file.pdf',
      'file:///etc/passwd',
      'https://user:pass@signed.example/file.pdf',
      'https://' + 'a'.repeat(5000),
      'not a url'
    ]) expect(isAllowedCloudRedirect(bad)).toBe(false)
  })
})

describe('a paged walk refuses an unbounded page instead of writing a prefix', () => {
  it('a page may exceed the requested limit, not by an arbitrary amount', () => {
    expect(pagedPageRowsAllowed(100, 100)).toBe(true)
    expect(pagedPageRowsAllowed(400, 100)).toBe(true)
    expect(pagedPageRowsAllowed(401, 100)).toBe(false)
    expect(pagedPageRowsAllowed(64, 2)).toBe(true)
    expect(pagedPageRowsAllowed(65, 2)).toBe(false)
    expect(pagedPageRowsAllowed(-1, 2)).toBe(false)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS)).toBe(true)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS + 1)).toBe(false)
  })

  it('an oversized first page is a named failure, not a partial catalogue', async () => {
    await expect(
      collectPaged(async () => Array.from({ length: 300 }, (_, i) => ({ id: `r${i}` })), 2, 5)
    ).rejects.toMatchObject({ name: 'PagedCollectOverflowError', scope: 'page', rows: 300 })
    expect(new PagedCollectOverflowError('walk', 12).message).toContain('walk')
  })

  it('a normal walk keeps the same rows and markers', async () => {
    const pages = [[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }]]
    const markers: (string | undefined)[] = []
    const rows = await collectPaged(async (marker) => {
      markers.push(marker)
      return pages.shift() ?? []
    }, 2, 5)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(markers).toEqual([undefined, 'b'])
  })
})

describe('the ceilings are wired into the real readers', () => {
  it('Crossref, arXiv and the two anonymous count sources use the byte gate', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain('return await readBoundedResponseJson(r)')
    expect(lookup).toContain('.slice(0, MAX_CROSSREF_ITEMS)')
    expect(lookup).toContain("split('<entry>', MAX_ARXIV_ENTRIES + 1).slice(1)")
    expect(lookup).toContain("split('<entry>', 2)[1]")
    expect(lookup).toContain('readBoundedResponseText(r)')
    expect(read('electron/main/citationCountSources.ts'))
      .toContain('return await readBoundedResponseJson(r)')
  })

  it('the authenticated client bounds JSON, PDF bytes, redirects and token files', () => {
    const client = read('electron/main/mendeley.ts')
    expect(client).toContain('if (!isAllowedCloudRedirect(loc))')
    expect(client).toContain('readBoundedResponseBytes(res, MAX_CLOUD_DOWNLOAD_BYTES)')
    expect(client).toContain('response exceeded ${MAX_CLOUD_RESPONSE_BYTES} bytes')
    expect(client).toContain('if (fs.statSync(c).size > MAX_TOKEN_BYTES) continue')
    expect(client).toContain('if (fs.statSync(src).size > MAX_TOKEN_BYTES)')
    expect((client.match(/collectPaged</g) ?? [])).toHaveLength(4)
  })

  it('the local table, config, references and corpus readers decode bounded text', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('boundedUtf8(fs.readFileSync(file), MAX_CONFIG_BYTES)')
    // The synchronous table reader takes an optional cap so saveConfig can
    // read config.json through MAX_CONFIG_BYTES; the libuv twin keeps the
    // generic 64 MiB ceiling. Both decode bounded UTF-8 with fatal errors.
    // 两个读口的严格解码迁入同一函数，分别核对调用处传入的上限。
    expect(store.match(/boundedUtf8\(bytes, cap, true\)/g)).toHaveLength(1)
    expect(store).toContain('function decodeTable(bytes: Buffer, cap: number): unknown {')
    expect(store).toContain('return decodeTable(bytes, cap)')
    expect(store).toContain('return decodeTable(bytes, MAX_LOCAL_TABLE_BYTES)')
    expect(store).toContain('function readTableJson(file: string, cap = MAX_LOCAL_TABLE_BYTES): unknown {')
    const refs = read('electron/main/refsindex.ts')
    const parse = refs.slice(refs.indexOf('function parseCache('), refs.indexOf('function loadCache('))
    expect(parse).not.toContain('Object.entries(c.entries)')
    expect(parse).toContain('for (const id of Object.keys(source))')
    expect(parse).toContain('if (++seen > MAX_REFS_CACHE_ENTRIES) break')
    expect(refs).toContain('isWithinLength(e.text, MAX_REF_ENTRY_TEXT)')
    expect(refs).toContain('boundedUtf8(fs.readFileSync(cacheFile()), MAX_REFS_CACHE_BYTES)')
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('boundedUtf8(fs.readFileSync(metaFile()), MAX_FULLTEXT_META_BYTES)')
    expect(fulltext).toContain('boundedUtf8(fs.readFileSync(dataFile()), MAX_CORPUS_BYTES)')
    expect((fulltext.match(/boundedUtf8\(bytes, MAX_FULLTEXT_META_BYTES\)/g) ?? [])).toHaveLength(1)
    expect((fulltext.match(/boundedUtf8\(bytes, MAX_CORPUS_BYTES\)/g) ?? [])).toHaveLength(1)
  })

  it('release notes, PDF listings and the perf harness have their own ceilings', () => {
    expect(read('electron/main/updater.ts')).toContain('.slice(0, MAX_RELEASE_NOTES_ENTRIES)')
    expect(read('electron/main/updater.ts')).toContain('.slice(0, MAX_RELEASE_NOTES_TEXT)')
    expect(read('electron/main/pdfindex.ts'))
      .toContain('if (names.length > MAX_PDF_LISTING_ENTRIES)')
    const perf = read('electron/main/perf.ts')
    expect(perf).toContain('const MAX_PERF_SAMPLES = 4096')
    expect(perf).toContain('if(window.__fr.length<CAP)')
    expect(perf).toContain('if(window.__lt.length<CAP)')
  })

  it('the SSO popup is closed on every way out of an authorization', () => {
    const auth = read('electron/main/auth.ts')
    expect(auth).toContain("win.webContents.on('did-create-window', (child: BrowserWindow) => {")
    expect(auth).toContain('if (!child.isDestroyed()) child.close()')
    expect(auth).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))")
    expect(auth).toContain('void swap(code).then(finish).catch(')
  })

  it('the per-card match cache is an LRU and both virtualisers measure their own instance', () => {
    const results = read('src/components/SearchResults.tsx')
    expect(results).toContain('const MATCH_CACHE_LIMIT = 512')
    expect(results).toContain('while (cache.size > MATCH_CACHE_LIMIT)')
    expect(results).toContain('}, [cardH, v])')
    expect(read('src/components/DocTable.tsx')).toContain('}, [rowH, v])')
  })
})
