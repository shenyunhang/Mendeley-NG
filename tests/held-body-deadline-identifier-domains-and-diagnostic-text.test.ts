/**
 * A forty-seventh pass: the deadline that used to end at the headers now
 * belongs to the body stream, identifier answers use the identifier domain
 * rather than the free-text one, and diagnostic names get the same one-line
 * bound at every producer. Pure rules plus source-shape guards: no browser,
 * no Electron window, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { boundedSkipSampleName, makeSkipSample, recordSkipSample, shownSkipCount } from '../shared/skipSample'
import { MAX_CLOUD_BODY_ARRAY, MAX_CLOUD_ID_LENGTH, MAX_DIALOG_TEXT, MAX_EXTERNAL_URL_LENGTH } from '../shared/ipcInputCaps'
import { documentDoi, documentSourceLinks } from '../src/lib/documentSourceLinks'
import { readBoundedResponseJson } from '../shared/readBudget'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const paper = (patch: Partial<Doc>): Doc => ({ id: 'paper-1', ...patch })
const bytes = (s: string) => new TextEncoder().encode(s)

function streamed(chunks: Uint8Array[]) {
  let at = 0
  return {
    body: {
      getReader: () => ({
        read: async () =>
          at < chunks.length
            ? { done: false, value: chunks[at++] }
            : { done: true, value: undefined },
        cancel: async () => undefined,
        releaseLock: () => undefined
      })
    },
    headers: { get: () => null },
    text: async () => '',
    json: async () => null,
    arrayBuffer: async () => new ArrayBuffer(0)
  }
}

describe('one bounded diagnostic name for every producer', () => {
  it('keeps the whole name when it fits and only clips the quoted prefix', () => {
    expect(boundedSkipSampleName('paper.pdf')).toBe('paper.pdf')
    const long = 'x'.repeat(MAX_DIALOG_TEXT + 200) + '.pdf'
    const clipped = boundedSkipSampleName(long)
    expect(clipped).toHaveLength(MAX_DIALOG_TEXT)
    expect(long.startsWith(clipped)).toBe(true)
  })

  it('answers an empty name for anything that is not a string', () => {
    for (const raw of [null, undefined, 42, {}, ['a.pdf']]) {
      expect(boundedSkipSampleName(raw)).toBe('')
    }
  })

  it('the honest total stays behind the capped, clipped sample', () => {
    const sample = makeSkipSample<string>()
    for (let i = 0; i < 40; i++) {
      recordSkipSample(sample, boundedSkipSampleName('p' + 'x'.repeat(MAX_DIALOG_TEXT) + i), 5)
    }
    expect(sample.rows).toHaveLength(5)
    expect(sample.rows.every((r) => r.length === MAX_DIALOG_TEXT)).toBe(true)
    expect(shownSkipCount(sample.total, sample.rows.length)).toBe(40)
  })

  it('the shared rule and its three producers name it', () => {
    expect(read('shared/skipSample.ts')).toContain('export function boundedSkipSampleName(')
    expect(read('shared/skipSample.ts')).toContain('raw.slice(0, MAX_DIALOG_TEXT)')
    const fulltext = read('electron/main/fulltext.ts')
    expect((fulltext.match(/boundedSkipSampleName\(path\.basename\(/g) ?? [])).toHaveLength(2)
    expect(fulltext).toContain('boundedSkipSampleName, makeSkipSample, recordSkipSample, resetSkipSample')
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain("if ('skipped' in item) skipped.push(boundedSkipSampleName(item.skipped))")
    expect(system).toContain('boundedSkipSampleName, makeSkipSample, recordSkipSample')
    // The picker's real file name is still the one the importer reads.
    expect(system).toContain('return { skipped: name }')
    expect(system).toContain('const name = path.basename(p)')
  })
})

describe('one source row cannot draw an unbounded link list', () => {
  const many = Array.from({ length: 2000 }, (_, i) => `https://example.org/p${i}`)

  it('websites are capped and the identifier fields keep their room', () => {
    const links = documentSourceLinks(paper({ websites: many }))
    expect(links).toHaveLength(MAX_CLOUD_BODY_ARRAY - 6)
    expect(links[0]!.label).toBe('websites[0]')
    expect(links[links.length - 1]!.label).toBe(`websites[${MAX_CLOUD_BODY_ARRAY - 7}]`)
    const withDoi = documentSourceLinks(paper({ websites: many, identifiers: { doi: '10.1000/abc' } }))
    expect(withDoi[withDoi.length - 1]).toEqual({
      url: 'https://doi.org/10.1000/abc', label: 'identifiers.doi', origin: 'doi'
    })
    expect(documentDoi(paper({ websites: many, identifiers: { doi: '10.1000/abc' } })))
      .toEqual({ id: '10.1000/abc', url: 'https://doi.org/10.1000/abc' })
  })

  it('an overlong raw field is refused before its first copy', () => {
    const src = read('src/lib/documentSourceLinks.ts')
    expect(src).toContain('const MAX_SOURCE_LINKS = MAX_CLOUD_BODY_ARRAY')
    expect(src).toContain('if (out.length >= MAX_SOURCE_LINKS) return')
    expect(src).toContain('if (raw.length > MAX_EXTERNAL_URL_LENGTH) return')
    expect(src.indexOf('if (raw.length > MAX_EXTERNAL_URL_LENGTH) return'))
      .toBeLessThan(src.indexOf('const url = raw.trim()'))
    expect(documentSourceLinks(paper({ url: 'x'.repeat(MAX_EXTERNAL_URL_LENGTH + 1) })))
      .toEqual([])
  })
})

describe('identifier answers use the identifier ceiling, not the free-text one', () => {
  const lookup = () => read('electron/main/lookup.ts')

  it('the Crossref DOI field asks cloudId', () => {
    const src = lookup()
    expect(src).toContain('function cloudId(value: unknown): string | undefined')
    expect(src).toContain('isWithinLength(value, MAX_CLOUD_ID_LENGTH)')
    expect(src).toContain('const doi = cloudId(it.DOI)')
    expect(src).toContain('...(doi ? { identifiers: { doi } } : {})')
    expect(MAX_CLOUD_ID_LENGTH).toBeLessThan(MAX_DIALOG_TEXT)
  })

  it('the local-library DOI entrance refuses before it builds a URL', () => {
    const src = lookup()
    const at = src.indexOf('async function crossrefByDoi(')
    expect(at).toBeGreaterThan(0)
    expect(src.indexOf('if (!cloudId(doi)) return null')).toBeGreaterThan(at)
    expect(src.indexOf('if (!cloudId(doi)) return null'))
      .toBeLessThan(src.indexOf('`https://api.crossref.org/works/${encodeURIComponent(doi)}`'))
  })

  it('a pasted DOI prefix cannot ask two catalogues for a 500-character path', () => {
    const src = lookup()
    const at = src.indexOf('async function resolveDoi(')
    expect(src.indexOf('if (!cloudId(doi)) return []')).toBeGreaterThan(at)
    expect(src.indexOf('if (!cloudId(doi)) return []'))
      .toBeLessThan(src.indexOf('const [cat, cr] = await Promise.all('))
  })

  it('an own-key lookup keeps __proto__ out of the type field', () => {
    const src = lookup()
    expect(src).toContain('Object.hasOwn(CROSSREF_TYPE, it.type)')
    expect(src.indexOf('Object.hasOwn(CROSSREF_TYPE, it.type)'))
      .toBeLessThan(src.indexOf('...(type ? { type } : {})'))
  })
})

describe('a bounded but malformed JSON answer stays a null answer', () => {
  it('an HTML error page does not reject the import door with a SyntaxError', async () => {
    expect(await readBoundedResponseJson(streamed([bytes('<!doctype html><title>')]))).toBeNull()
    expect(await readBoundedResponseJson(streamed([bytes('{"a":')]))).toBeNull()
    expect(await readBoundedResponseJson(streamed([bytes('{"a":1}')]))).toEqual({ a: 1 })
    const src = read('shared/readBudget.ts')
    const tail = src.slice(src.indexOf('export async function readBoundedResponseJson('))
    expect(tail).toContain('try {')
    expect(tail.indexOf('return JSON.parse(')).toBeGreaterThan(tail.indexOf('try {'))
  })
})

describe('the PDF scheme holds its deadline until the body is consumed', () => {
  it('the stream owns the release and the finally only releases the header-only path', () => {
    const index = read('electron/main/index.ts')
    const tail = index.slice(index.indexOf('const ctl = new AbortController()'))
    expect(tail).toContain('signal: ctl.signal')
    expect(tail).toContain('const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)')
    expect(tail).toContain('new ReadableStream({')
    expect(tail).toContain('controller.close(); release()')
    expect(tail).toContain('void reader.cancel(reason).catch(() => undefined)')
    expect(tail).toContain('let streaming = false')
    expect(tail).toContain('if (!streaming) release()')
    expect(tail).toContain('clearTimeout(deadline)')
    expect(tail).toContain("req.signal.removeEventListener('abort', cancel)")
    expect(tail.indexOf('clearTimeout(deadline)')).toBeGreaterThan(tail.indexOf('catch (e)'))
    expect(tail).toContain(
      '{ status: served.status, statusText: served.statusText.slice(0, MAX_IPC_ERROR_TEXT), headers: served.headers }'
    )
    expect(tail).toContain('releaseReader?.()')
    expect(tail.indexOf('releaseReader?.()')).toBeGreaterThan(tail.indexOf('clearTimeout(deadline)'))
  })
})
