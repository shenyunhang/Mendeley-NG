/**
 * A forty-eighth pass: the last answer-side id, byte and row domains meet the
 * rules their siblings already use. A paging marker is a cloud id, a paged
 * row ceiling is a row count, a response body is bounded in chunks as well
 * as bytes, and a bounded but unparseable cloud answer gets a named failure
 * instead of a SyntaxError. Pure rules plus source-shape guards and a few
 * fetch doubles: no browser, no Electron window, no real network.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { collectFileDocumentIds, type FilePageRow } from '../shared/filePages'
import { isFileHashAllowed, MAX_CLOUD_ID_LENGTH, MAX_FILE_HASH_LENGTH } from '../shared/ipcInputCaps'
import { collectPaged, MAX_PAGED_PAGES } from '../shared/paged'
import {
  MAX_PAGED_ROWS,
  MAX_RESPONSE_CHUNKS,
  pagedTotalRowsAllowed,
  readBoundedResponseBytes,
  readBoundedResponseJson
} from '../shared/readBudget'
import { endOf, type FullTextMeta } from '../shared/fulltextRules'
import { Mendeley } from '../electron/main/mendeley'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const TOKEN = () => ({ access_token: 'a', refresh_token: 'r', _expires_at: Date.now() / 1000 + 3600 })
const UNWRITABLE = path.join(os.tmpdir(), 'mendeley-ng-no-such-dir-for-tests', 'token.json')

function answer(status = 200, body = '[]') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => body,
    json: async () => JSON.parse(body),
    arrayBuffer: async () => new ArrayBuffer(0)
  }
}

function streamed(chunks: Uint8Array[]) {
  let at = 0
  const state = { cancelled: false, released: false }
  return {
    res: {
      body: {
        getReader: () => ({
          read: async () =>
            at < chunks.length
              ? { done: false, value: chunks[at++] }
              : { done: true, value: undefined },
          cancel: async () => { state.cancelled = true },
          releaseLock: () => { state.released = true }
        })
      },
      headers: { get: () => null }
    },
    state
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a paging marker is an id, not an unbounded answer string', () => {
  it('stops the walk when the last row hands back an overlong id', async () => {
    const long = 'm'.repeat(MAX_CLOUD_ID_LENGTH + 1)
    const markers: (string | undefined)[] = []
    const rows = await collectPaged<{ id: string }>(async (marker) => {
      markers.push(marker)
      return [{ id: 'a' }, { id: long }]
    }, 2)
    // The overlong id stops the walk as a marker, and its own row no longer
    // reaches `out` or the cumulative `seen` Set: a megabyte-long id would
    // otherwise be spread into library.json's stringify on the way out.
    expect(rows.map((r) => r.id)).toEqual(['a'])
    expect(markers).toEqual([undefined])
  })

  it('keeps ordinary markers and the 200-page ceiling exactly as they were', async () => {
    const markers: (string | undefined)[] = []
    let page = 0
    const rows = await collectPaged<{ id: string }>(async (marker) => {
      markers.push(marker)
      const first = ++page
      return [{ id: `f${first}-1` }, { id: `f${first}-2` }]
    }, 2, 3)
    expect(rows).toHaveLength(6)
    expect(markers).toEqual([undefined, 'f1-2', 'f2-2'])
    expect(MAX_PAGED_PAGES).toBe(200)
  })

  it('the observer skips an overlong document id but keeps the short one', async () => {
    const long = 'd'.repeat(MAX_CLOUD_ID_LENGTH + 1)
    const rows: FilePageRow[] = [
      { id: 'f1', document_id: long },
      { id: 'f2', document_id: 'short' }
    ]
    const ids = await collectFileDocumentIds(async () => rows, 2)
    expect([...ids]).toEqual(['short'])
  })

  it('the marker and observer gates use the one id ceiling', () => {
    const paged = read('shared/paged.ts')
    const files = read('shared/filePages.ts')
    expect(paged).toContain('if (!isWithinLength(next, MAX_CLOUD_ID_LENGTH)) break')
    expect(paged).toContain('const rowIdAllowed = (r: T): boolean => !r.id || isWithinLength(r.id, MAX_CLOUD_ID_LENGTH)')
    expect(paged).toContain('rows.filter((r) => rowIdAllowed(r) && (!r.id || !seen.has(r.id)))')
    expect(files).toContain('if (!isWithinLength(row.document_id, MAX_CLOUD_ID_LENGTH)) continue')
    expect(paged.indexOf('if (!isWithinLength(next, MAX_CLOUD_ID_LENGTH)) break'))
      .toBeLessThan(paged.indexOf('marker = next'))
    const arm = files.slice(files.indexOf('const observe:'), files.indexOf('await collectPaged'))
    expect(arm.indexOf('isWithinLength(row.document_id, MAX_CLOUD_ID_LENGTH)'))
      .toBeLessThan(arm.indexOf('ids.add(row.document_id)'))
  })
})

describe('a row ceiling is a row count, not a byte budget', () => {
  it('the default and an injected absurd cap both stop at MAX_PAGED_ROWS', () => {
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS)).toBe(true)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS + 1)).toBe(false)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS + 1, 1e9)).toBe(false)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS, 1e9)).toBe(true)
    expect(pagedTotalRowsAllowed(MAX_PAGED_ROWS, NaN)).toBe(true)
    expect(pagedTotalRowsAllowed(3, 4)).toBe(true)
    expect(pagedTotalRowsAllowed(4, 4)).toBe(true)
    expect(pagedTotalRowsAllowed(5, 4)).toBe(false)
    expect(pagedTotalRowsAllowed(-1)).toBe(false)
    expect(pagedTotalRowsAllowed(Number.POSITIVE_INFINITY)).toBe(false)
  })

  it('the rule reads the injected-room normaliser with its own maximum', () => {
    const src = read('shared/readBudget.ts')
    expect(src).toContain('const rows = normalizedInjectedRoom(cap, MAX_PAGED_ROWS, MAX_PAGED_ROWS)')
    expect(src.indexOf('export function pagedTotalRowsAllowed'))
      .toBeLessThan(src.indexOf('const rows = normalizedInjectedRoom'))
  })
})

describe('a response body is bounded in chunks as well as bytes', () => {
  it('one byte per chunk is refused before the parts array grows without bound', async () => {
    const chunks = Array.from({ length: MAX_RESPONSE_CHUNKS + 1 }, () => new Uint8Array([1]))
    const { res, state } = streamed(chunks)
    expect(await readBoundedResponseBytes(res, MAX_RESPONSE_CHUNKS + 100)).toBeNull()
    expect(state.cancelled).toBe(true)
    expect(state.released).toBe(true)
  })

  it('an ordinary chunked body still answers in chunk order', async () => {
    const { res, state } = streamed([new Uint8Array([1, 2]), new Uint8Array([3])])
    expect([...(await readBoundedResponseBytes(res, 8) ?? [])]).toEqual([1, 2, 3])
    expect(state.cancelled).toBe(false)
  })

  it('a no-stream double that cannot be stringified answers null, not a reject', async () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(await readBoundedResponseJson({ json: async () => cycle })).toBeNull()
    expect(await readBoundedResponseJson({ json: async () => ({ n: 1n }) })).toBeNull()
    expect(await readBoundedResponseJson({ json: async () => ({ count: 7 }) })).toEqual({ count: 7 })
  })
})

describe('the authenticated client names a bounded but broken JSON answer', () => {
  it('a 200 with an HTML body rejects with the channel and endpoint, not a SyntaxError', async () => {
    vi.stubGlobal('fetch', async () => answer(200, '<!doctype html><title>maintenance</title>'))
    await expect(new Mendeley(UNWRITABLE, TOKEN()).request('GET', '/documents'))
      .rejects.toThrow('GET /documents -> invalid JSON response')
  })

  it('ordinary JSON and a 204 keep their old answers', async () => {
    vi.stubGlobal('fetch', async () => answer(200, '{"id":"x"}'))
    await expect(new Mendeley(UNWRITABLE, TOKEN()).request('GET', '/documents/x'))
      .resolves.toEqual({ id: 'x' })
    vi.stubGlobal('fetch', async () => answer(204, ''))
    await expect(new Mendeley(UNWRITABLE, TOKEN()).request('DELETE', '/annotations/x'))
      .resolves.toBeUndefined()
  })

  it('a filehash above the push door is absent at the client answer', async () => {
    vi.stubGlobal('fetch', async () => answer(200, JSON.stringify([{ filehash: 'h'.repeat(MAX_FILE_HASH_LENGTH + 1) }])))
    await expect(new Mendeley(UNWRITABLE, TOKEN()).fileHash('doc-1')).resolves.toBeNull()
    vi.stubGlobal('fetch', async () => answer(200, JSON.stringify([{ filehash: 'a'.repeat(40) }])))
    await expect(new Mendeley(UNWRITABLE, TOKEN()).fileHash('doc-1')).resolves.toBe('a'.repeat(40))
    expect(isFileHashAllowed(null)).toBe(true)
  })

  it('the client keeps its four paged walks and the named failure in source', () => {
    const src = read('electron/main/mendeley.ts')
    expect(src).toContain('throw new Error(`${method} ${p} -> invalid JSON response`)')
    expect(src).toContain('return isFileHashAllowed(hash) ? hash : null')
    expect(src).toContain("import { isFileHashAllowed } from '../../shared/ipcInputCaps'")
    expect((src.match(/collectPaged</g) ?? [])).toHaveLength(4)
  })
})

describe('the last Object.values walk on a local row table is gone', () => {
  it('endOf still reads only own entries, in any key order', () => {
    const entries = Object.create({ inherited: { start: 0, len: 999 } }) as Record<string, { start: number; len: number }>
    entries.b = { start: 10, len: 5 }
    entries.a = { start: 0, len: 3 }
    expect(endOf({ entries } as unknown as FullTextMeta)).toBe(15)
    expect(endOf({ entries: {} } as unknown as FullTextMeta)).toBe(0)
  })

  it('the adoption and append points still call the same rule', () => {
    const src = read('shared/fulltextRules.ts')
    const tail = src.slice(src.indexOf('export function endOf'))
    expect(tail).toContain('for (const key in m.entries)')
    expect(tail).toContain('Object.hasOwn(m.entries, key)')
    expect(tail).not.toContain('Object.values(m.entries)')
  })
})
