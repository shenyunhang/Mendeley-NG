import { afterEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

import { Mendeley } from '../electron/main/mendeley'
import { CLOUD_DOWNLOAD_TIMEOUT_MS, CLOUD_REQUEST_TIMEOUT_MS } from '../src/lib/timing'
import { classifyActionFailure } from '../src/lib/actionFailure'
import { describeSyncFailure } from '../src/lib/offline'

/**
 * A cloud call that never answers is the one failure the reader cannot act on:
 * the sync button stays busy, no message arrives, and the local library is
 * fine the whole time. These checks prove every request leaves with a clock,
 * that the retry after a 401 does not reuse the old one, and that the timeout
 * error is reported as a network problem rather than a mystery.
 */

type Init = RequestInit & { signal?: AbortSignal | null }

const TOKEN = () => ({ access_token: 'a', refresh_token: 'r', _expires_at: Date.now() / 1000 + 3600 })
// A token file that cannot be written: doRefresh's save() is allowed to fail
// silently, and a unit test has no business leaving a file in userData.
const UNWRITABLE = path.join(os.tmpdir(), 'mendeley-ng-no-such-dir-for-tests', 'token.json')

function answer(status = 200, body = '[]', location: string | null = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => location },
    text: async () => body,
    json: async () => JSON.parse(body),
    arrayBuffer: async () => new ArrayBuffer(0)
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('every cloud request has a clock', () => {
  it('the download life is longer than a catalogue call but both are finite', () => {
    expect(Number.isFinite(CLOUD_REQUEST_TIMEOUT_MS)).toBe(true)
    expect(CLOUD_REQUEST_TIMEOUT_MS).toBeGreaterThan(0)
    expect(CLOUD_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(CLOUD_REQUEST_TIMEOUT_MS)
  })

  it('a normal request goes out with a live abort signal', async () => {
    const calls: Init[] = []
    vi.stubGlobal('fetch', async (_url: string, init: Init) => {
      calls.push(init)
      return answer(200, '{"id":"x"}')
    })
    const got = await new Mendeley(UNWRITABLE, TOKEN()).request<{ id: string }>('GET', '/documents/x')
    expect(got.id).toBe('x')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal)
    expect(calls[0]?.signal?.aborted).toBe(false)
  })

  it('the 401 retry and the refresh each get their own signal', async () => {
    const calls: { url: string; signal: AbortSignal | null | undefined }[] = []
    vi.stubGlobal('fetch', async (url: string, init: Init) => {
      calls.push({ url, signal: init?.signal })
      if (url.includes('/oauth/token')) return answer(200, '{"access_token":"b","expires_in":3600}')
      if (calls.length === 1) return answer(401)
      return answer(200, '{"id":"x"}')
    })
    const got = await new Mendeley(UNWRITABLE, TOKEN()).request<{ id: string }>('GET', '/documents/x')
    expect(got.id).toBe('x')
    expect(calls).toHaveLength(3)
    for (const c of calls) expect(c.signal).toBeInstanceOf(AbortSignal)
    expect(calls[0]?.signal).not.toBe(calls[2]?.signal)
    expect(calls[1]?.url).toContain('/oauth/token')
    expect(fs.existsSync(UNWRITABLE)).toBe(false)
  })

  it('a whole call answers before the renderer has given up on it', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      vi.stubGlobal('fetch', async (url: string) => {
        calls.push(url)
        return new Promise(() => {})
      })
      const work = new Mendeley(UNWRITABLE, TOKEN()).request('GET', '/documents')
      const refused = expect(work).rejects.toThrow('timeout')
      // A catalogue call gets two of its own clocks; a signed download is
      // capped at the same budget the renderer allows the PDF channel.
      await vi.advanceTimersByTimeAsync(CLOUD_REQUEST_TIMEOUT_MS * 3)
      await refused
      expect(calls).toHaveLength(1)
      expect(CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS)
        .toBeGreaterThan(CLOUD_REQUEST_TIMEOUT_MS * 2)
    } finally {
      vi.useRealTimers()
    }
    const src = fs.readFileSync('electron/main/mendeley.ts', 'utf8').replace(/\r\n/g, '\n')
    expect(src).toContain('raceWithTimeout(')
    expect(src).toContain('function wholeRequestCeiling(timeoutMs: number): number')
    expect(src).toContain('const once = (headers: Record<string, string>) =>')
    expect((src.match(/AbortSignal\.timeout\(/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })

  it('both halves of a signed download carry the longer life', async () => {
    const calls: { url: string; signal: AbortSignal | null | undefined }[] = []
    vi.stubGlobal('fetch', async (url: string, init: Init) => {
      calls.push({ url, signal: init?.signal })
      return calls.length === 1
        ? answer(303, '', 'https://signed.example/file.pdf')
        : answer(200)
    })
    const buf = await new Mendeley(UNWRITABLE, TOKEN()).downloadFile('f1')
    expect(buf.length).toBe(0)
    expect(calls).toHaveLength(2)
    for (const c of calls) expect(c.signal).toBeInstanceOf(AbortSignal)
    expect(calls[0]?.signal).not.toBe(calls[1]?.signal)
    expect(calls[1]?.url).toContain('signed.example')
  })
})

describe('a timeout is reported as something the reader can act on', () => {
  it('the error a clock makes is classified as network', () => {
    for (const raw of [
      'The operation was aborted due to timeout',
      'TimeoutError',
      new Error('signal timed out'),
      { error: 'request timed out' }
    ]) {
      expect(classifyActionFailure(raw)).toBe('network')
    }
  })

  it('the sync banner says to check the connection, and that the library is still here', () => {
    const got = describeSyncFailure('The operation was aborted due to timeout', 12)
    expect(got.kind).toBe('network')
    expect(got.text).toContain('连不上 Mendeley')
    expect(got.text).toContain('12')
  })

  it('the wiring uses the named durations rather than bare literals', () => {
    const src = fs.readFileSync('electron/main/mendeley.ts', 'utf8')
      .replace(/\r\n/g, '\n')
    expect(src).toContain('CLOUD_REQUEST_TIMEOUT_MS')
    expect(src).toContain('CLOUD_DOWNLOAD_TIMEOUT_MS')
    expect((src.match(/AbortSignal\.timeout\(/g) ?? []).length).toBeGreaterThanOrEqual(4)
    expect(src).toMatch(/CLOUD_DOWNLOAD_TIMEOUT_MS\n    \)/)
  })

  it('metadata lookup cannot hang, and its three sources start together', () => {
    const src = fs.readFileSync('electron/main/lookup.ts', 'utf8').replace(/\r\n/g, '\n')
    // One clock for every Crossref/catalogue fetch through getJson, plus one
    // each for the two arXiv Atom feeds that read their own response text.
    expect((src.match(/AbortSignal\.timeout\(CLOUD_REQUEST_TIMEOUT_MS\)/g) ?? []).length)
      .toBeGreaterThanOrEqual(3)
    expect(src.slice(src.indexOf('async function getJson')).slice(0, 900))
      .toContain('signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)')
    expect(src).toContain('const [byDoi, fromCrossref, fromArxiv] = await Promise.all(')
    expect(src).toContain('const [cr, ax] = await Promise.all(')
    // Cleartext metadata requests are refused by strict proxies, and the
    // catch around them reports "no results" instead of "network is blocked".
    expect(src).not.toContain('http://export.arxiv.org')
    expect((src.match(/https:\/\/export\.arxiv\.org\/api\/query/g) ?? [])).toHaveLength(2)
    expect(src).toContain('<id>https?:\\/\\/arxiv\\.org\\/abs\\/')
    // The answer still puts the DOI candidate first before dedupe and scoring.
    expect(src.indexOf('if (byDoi) out.push(byDoi)'))
      .toBeLessThan(src.indexOf('out.push(...fromCrossref, ...fromArxiv)'))
  })
})
