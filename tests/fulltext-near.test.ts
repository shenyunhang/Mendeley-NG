import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The full-text index owns UTF-16 offsets into fulltext.dat and a byte anchor
 * alongside them. A near match must never take an offset from a folded copy:
 * that would put a hit in the wrong paper, on the wrong page, or show a
 * snippet that is not the text it matched.
 */

vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '' }
}))

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn()
}))

interface TestEntry {
  start: number
  len: number
  bounds: number[]
}

let dir = ''
let mod!: typeof import('../electron/main/fulltext')

// The corpus is lower-cased when it is written (fulltext.ts writes
// page.toLowerCase()), so a fixture has to look like the real .dat file.
const FIRST = 'alpha beta gamma delta '
const SECOND = 'first page words here. qwen-cua: native computer use agents'
const BODY = FIRST + SECOND
// 'first page words here. ' is 23 characters, so the Qwen hit falls on page 2.
const PAGE_BREAK = FIRST.length + 22

function writeIndex(body: string, entries: Record<string, TestEntry>, target = dir) {
  fs.writeFileSync(path.join(target, 'fulltext.dat'), body, 'utf8')
  const full: Record<string, unknown> = {}
  for (const [id, e] of Object.entries(entries)) {
    full[id] = { ...e, mtime: 1, size: 1, file: id + '.pdf' }
  }
  fs.writeFileSync(
    path.join(target, 'fulltext.json'),
    JSON.stringify({
      version: 2,
      // An index whose budget differs from the one the module is using is
      // voided as a different corpus. Ask the module rather than pinning the
      // old default of 3, so changing that default cannot empty this fixture.
      pages: mod.fullTextPages(),
      bytes: Buffer.byteLength(body, 'utf8'),
      entries: full
    }),
    'utf8'
  )
}

function twoPaperIndex() {
  writeIndex(BODY, {
    d1: { start: 0, len: FIRST.length, bounds: [FIRST.length] },
    d2: {
      start: FIRST.length,
      len: SECOND.length,
      bounds: [PAGE_BREAK, BODY.length]
    }
  })
}

beforeEach(async () => {
  vi.resetModules()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fulltext-near-'))
  mod = await import('../electron/main/fulltext')
  mod.initFullText(dir)
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

it('destroys both the opening task and a late document on timeout without waiting for cleanup', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  let opened!: () => void
  const started = new Promise<void>((resolve) => { opened = resolve })
  let finish!: (doc: unknown) => void
  const promise = new Promise((resolve) => { finish = resolve })
  const destroy = vi.fn(() => new Promise<void>(() => {}))
  vi.mocked(getDocument).mockImplementationOnce(() => {
    opened()
    return { promise, destroy } as unknown as ReturnType<typeof getDocument>
  })
  const localPdf = path.join(dir, 'pending.pdf')
  fs.writeFileSync(localPdf, 'fixture')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const building = mod.ftBuild([{ id: 'delayed', localPdf }], () => {})
    await started
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await building).toMatchObject({ building: false, indexed: 0, skipped: [{ why: '读超时' }] })
    expect(destroy).toHaveBeenCalledTimes(1)
    const late = { numPages: 1, getPage: vi.fn(), destroy }
    finish(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(late.getPage).not.toHaveBeenCalled()
    // The timeout arm released the loading task; `open()` now destroys the
    // document that resolved afterwards too, or its worker leaks. Cleanup is
    // clocked, so neither destroy can hold the losing parse arm open.
    expect(destroy).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    warning.mockRestore()
  }
})

describe('full-text document boundaries', () => {
  function adjacent(left: string, right: string) {
    writeIndex(left + right, {
      d1: { start: 0, len: left.length, bounds: [left.length] },
      d2: { start: left.length, len: right.length, bounds: [left.length + right.length] }
    })
  }

  it.each(['alpha', 'alpha beta'])('keeps a leading %s in both adjacent documents', async (q) => {
    adjacent('alpha beta first ', 'alpha beta second ')
    const expected = [
      { docId: 'd1', page: 1, snippet: 'alpha beta first', matchOffset: 0, matchLength: q.length },
      { docId: 'd2', page: 1, snippet: 'alpha beta second', matchOffset: 0, matchLength: q.length }
    ]
    expect(mod.ftSearch(q)).toEqual(expected)
    expect(await mod.ftSearchAsync(q)).toEqual(expected)
  })

  it.each([
    ['alpha ', 'beta ', 'alpha beta'],
    ['alph', 'abet ', 'alphabet'],
    ['other gap ab', 'cdef ', 'abcdef other'],
    ['other gap a', 'bcd ', 'ab other']
  ])('never joins %s and %s to satisfy %s', async (left, right, query) => {
    adjacent(left, right)
    expect(mod.ftSearch(query)).toEqual([])
    expect(await mod.ftSearchAsync(query)).toEqual([])
  })

  it('bounds word checks and marks the actual earliest term in a coverage result', () => {
    adjacent('previous', 'ai intervening words longer')
    expect(mod.ftSearch('longer ai')).toEqual([{
      docId: 'd2', page: 1, snippet: 'ai intervening words longer', matchOffset: 0, matchLength: 2
    }])
  })

  it('keeps near-match context and UTF-16 offsets inside the matching paper', () => {
    adjacent('previous ', '中文 qwen-cua end')
    expect(mod.ftSearch('qwen cud')[0]).toMatchObject({
      docId: 'd2', near: true, snippet: '中文 qwen-cua end', matchOffset: 3, matchLength: 8
    })
  })
})

describe('ftSearch near fallback', () => {
  it('finds Qwen-CUA from "qwen cud" with the right document and page', () => {
    twoPaperIndex()
    const hits = mod.ftSearch('qwen cud')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.docId).toBe('d2')
    expect(hits[0]!.page).toBe(2)
    expect(hits[0]!.near).toBe(true)
    expect(hits[0]!.terms).toEqual(['qwen', 'cua'])
    // The snippet is cut from the original corpus, not a folded copy: the
    // hyphen is still there.
    expect(hits[0]!.snippet).toContain('qwen-cua')
  })

  it('keeps an exact hit exact', () => {
    twoPaperIndex()
    const hits = mod.ftSearch('qwen')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((h) => h.near === undefined)).toBe(true)
  })

  it('returns nothing for a word salad', () => {
    twoPaperIndex()
    expect(mod.ftSearch('zzzz qqqq')).toEqual([])
  })

  it('does not rewrite the corpus or the offset table', () => {
    twoPaperIndex()
    const beforeData = fs.readFileSync(path.join(dir, 'fulltext.dat'), 'utf8')
    const beforeMeta = fs.readFileSync(path.join(dir, 'fulltext.json'), 'utf8')
    mod.ftSearch('qwen cud')
    expect(fs.readFileSync(path.join(dir, 'fulltext.dat'), 'utf8')).toBe(beforeData)
    expect(fs.readFileSync(path.join(dir, 'fulltext.json'), 'utf8')).toBe(beforeMeta)
  })

  it('a separator-folded query also reaches a hyphenated title', () => {
    twoPaperIndex()
    const hits = mod.ftSearch('qwen cua')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]!.docId).toBe('d2')
    expect(hits[0]!.snippet).toContain('qwen-cua')
  })

  it('does not guess from a single mistyped word', () => {
    twoPaperIndex()
    // The shared rule needs one exact word to anchor the match.
    expect(mod.ftSearch('cud')).toEqual([])
  })

  it('appends near hits after the exact AND answers without replacing them', () => {
    // d1 has both query words scattered across its text (the exact multi-word
    // path), d2 has them adjacent with a hyphen and one typo (the near path).
    const first = 'alpha qwen in one place and cud somewhere else entirely'
    const second = 'first page words here. qwen-cua: native computer use agents'
    const gap = ' | '
    const body = first + gap + second
    const secondStart = first.length + gap.length
    writeIndex(body, {
      d1: { start: 0, len: first.length, bounds: [first.length] },
      d2: { start: secondStart, len: second.length, bounds: [body.length] }
    })

    const hits = mod.ftSearch('qwen cud')
    expect(hits).toHaveLength(2)
    expect(hits[0]!.docId).toBe('d1')
    expect(hits[0]!.near).toBeUndefined()
    expect(hits[1]!.docId).toBe('d2')
    expect(hits[1]!.near).toBe(true)
    expect(hits[1]!.terms).toEqual(['qwen', 'cua'])
    expect(hits[1]!.snippet).toContain('qwen-cua')
    // A paper already listed as an exact hit is not shown twice.
    expect(new Set(hits.map((h) => h.docId)).size).toBe(hits.length)
    expect(hits.length).toBeLessThanOrEqual(300)
  })

  it('finds a near phrase around a later occurrence of the anchor word', () => {
    // The first "qwen" is in a model table; the phrase the reader wants is
    // much later. Looking only at the first anchor window would miss it.
    const body =
      'qwen model table ' +
      'filler '.repeat(40) +
      'qwen-cua: native computer use agents'
    writeIndex(body, {
      d1: { start: 0, len: body.length, bounds: [body.length] }
    })
    const hits = mod.ftSearch('qwen cud')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.near).toBe(true)
    expect(hits[0]!.terms).toEqual(['qwen', 'cua'])
  })

  it('keeps an exact phrase first and still appends the near answers', () => {
    const first = 'a short paper about qwen cua agents'
    const second = 'first page words here. qwen-cud: native computer use agents'
    const gap = ' | '
    const body = first + gap + second
    const secondStart = first.length + gap.length
    writeIndex(body, {
      d1: { start: 0, len: first.length, bounds: [first.length] },
      d2: { start: secondStart, len: second.length, bounds: [body.length] }
    })

    const hits = mod.ftSearch('qwen cua')
    expect(hits).toHaveLength(2)
    expect(hits[0]!.docId).toBe('d1')
    expect(hits[0]!.near).toBeUndefined()
    expect(hits[1]!.docId).toBe('d2')
    expect(hits[1]!.near).toBe(true)
    expect(new Set(hits.map((h) => h.docId)).size).toBe(hits.length)
  })

  it('an exact phrase no longer hides the coverage answers', () => {
    const first = 'alpha beta gamma'
    const second = 'beta gamma alpha'
    const gap = ' | '
    const body = first + gap + second
    const secondStart = first.length + gap.length
    writeIndex(body, {
      d1: { start: 0, len: first.length, bounds: [first.length] },
      d2: { start: secondStart, len: second.length, bounds: [body.length] }
    })

    const hits = mod.ftSearch('alpha beta')
    expect(hits.map((h) => h.docId)).toEqual(['d1', 'd2'])
    expect(hits.every((h) => h.near === undefined)).toBe(true)
  })

  it('a short token matches a word start but not the middle of a word', () => {
    const first = 'a model of attention state later'
    const second = 'a model of technical text'
    const gap = ' | '
    const body = first + gap + second
    const secondStart = first.length + gap.length
    writeIndex(body, {
      d1: { start: 0, len: first.length, bounds: [first.length] },
      d2: { start: secondStart, len: second.length, bounds: [body.length] }
    })

    // "te" occurs inside attention/state/later in the first paper. It used
    // to count as a hit there, leaving the other word to decide the list.
    const hits = mod.ftSearch('model te')
    expect(hits.map((h) => h.docId)).toEqual(['d2'])
  })

  it('keeps short-word matches in document order with absolute UTF-16 offsets', async () => {
    const entries: Record<string, TestEntry> = {}
    let body = ''
    const expected: string[] = []
    for (let i = 0; i < 320; i++) {
      const start = body.length
      body += '中文𠮷 attention state '
      const split = body.length
      const id = `row-${i}`
      if (i % 5 === 0) {
        body += 'technical '
        expected.push(id)
      }
      body += 'independent passage about a model '
      entries[id] = { start, len: body.length - start, bounds: [split, body.length] }
    }
    writeIndex(body, entries)
    const hits = mod.ftSearch('model te')
    expect(hits.map(h => h.docId)).toEqual(expected)
    expect(hits.every(h => h.page === 2 && !h.near)).toBe(true)
    expect(await mod.ftSearchAsync('model te')).toEqual(hits)
    expect(mod.ftSearch('model zz')).toEqual([])
  })

  it('drops the old ordering and count when opening a different index of equal size', () => {
    twoPaperIndex()
    expect(mod.ftStatus([]).indexed).toBe(2)
    expect(mod.ftSearch('alpha')[0]?.docId).toBe('d1')
    const other = path.join(dir, 'other')
    mod.initFullText(other)
    expect(mod.ftVoid()).toBe(true)
    expect(mod.ftStatus([]).indexed).toBe(0)
    writeIndex('alpha beta', {
      x: { start: 0, len: 6, bounds: [6] }, y: { start: 6, len: 4, bounds: [10] }
    }, other)
    mod.initFullText(other)
    expect(mod.ftStatus([]).indexed).toBe(2)
    expect(mod.ftVoid()).toBe(false)
    expect(mod.ftSearch('alpha')[0]?.docId).toBe('x')
  })

  it('a version number stays one coverage word', () => {
    const first = 'a model called qwen3.5 is technical today'
    const second = 'a model called qwen3 is technical today'
    const gap = ' | '
    const body = first + gap + second
    const secondStart = first.length + gap.length
    writeIndex(body, {
      d1: { start: 0, len: first.length, bounds: [first.length] },
      d2: { start: secondStart, len: second.length, bounds: [body.length] }
    })

    // Folding the dot for the coverage pass would turn "qwen3.5" into
    // "qwen3" plus "5" and pull in every paper about the older version.
    const hits = mod.ftSearch('qwen3.5 te')
    expect(hits.map((h) => h.docId)).toEqual(['d1'])
  })
})
