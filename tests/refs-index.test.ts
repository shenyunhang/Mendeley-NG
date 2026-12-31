import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * refsindex.ts is exercised with everything on its input side replaced:
 * Electron, pdf.js and the store.  No real PDF is opened; getDocument returns
 * a tiny fake document whose getTextContent() hands back the lines we choose.
 * Each case re-imports the module so its in-memory cache starts clean.
 */
const m = vi.hoisted(() => ({
  dataDir: vi.fn(),
  loadLibrary: vi.fn(),
  getDocument: vi.fn(),
  numPages: 1,
  // fake pdf.js documents created during a run, so page-count and paired
  // destroy() can be asserted from outside
  docs: [] as any[]
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '' }
}))

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: m.getDocument
}))

vi.mock('../electron/main/store', () => ({
  dataDir: m.dataDir,
  loadLibrary: m.loadLibrary,
  loadLibrarySnapshot: m.loadLibrary,
  loadLibrarySnapshotAsync: m.loadLibrary,
  currentLibrarySnapshot: m.loadLibrary
}))

const ITEMS_WITH_REFS = [
  { str: 'Introduction', hasEOL: true },
  { str: 'Some body text about retrieval.', hasEOL: true },
  { str: 'References', hasEOL: true },
  { str: '[1] A. Author. Deep Learning for Retrieval. 2020', hasEOL: true },
  { str: '[2] B. Author. Neural Networks. 2019', hasEOL: true }
]

const ITEMS_NO_REFS = [
  { str: 'Introduction', hasEOL: true },
  { str: 'Only body text here, no bibliography.', hasEOL: true }
]

function fakeDoc(numPages: number, items: { str: string; hasEOL: boolean }[]) {
  const doc = {
    numPages,
    getPage: vi.fn(async (_n: number) => ({
      getTextContent: async () => ({ items }),
      cleanup: () => undefined
    })),
    destroy: vi.fn(async () => undefined)
  }
  m.docs.push(doc)
  return doc
}

let dir = ''
let cachePath = ''
let mod!: typeof import('../electron/main/refsindex')

const doc = (id: string) => ({ id, localPdf: path.join(dir, id + '.pdf') })

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refs-index-'))
  cachePath = path.join(dir, 'references.json')
  m.numPages = 1
  m.docs.length = 0
  m.dataDir.mockReturnValue(dir)
  m.loadLibrary.mockReturnValue({ docs: [], folders: [], syncedAt: '' })
  m.getDocument.mockImplementation((params: { url?: string }) => {
    const u = String(params?.url ?? '')
    if (u.includes('bad')) return { promise: Promise.reject(new Error('boom')) }
    const items = u.includes('norefs') ? ITEMS_NO_REFS : ITEMS_WITH_REFS
    return { promise: Promise.resolve(fakeDoc(m.numPages, items)) }
  })
  mod = await import('../electron/main/refsindex')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('buildRefsIndex', () => {
  it('releases the build gate when the candidate read fails before any paper', async () => {
    // The gate used to be set before two awaits that sat outside the try
    // whose finally released it. One rejected snapshot read left 建索引
    // answering 「已有一次索引在跑」 until the app was restarted.
    m.loadLibrary.mockImplementationOnce(() => {
      throw new Error('disk unreadable')
    })
    await expect(mod.buildRefsIndex()).rejects.toThrow('disk unreadable')
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })
    const again = await mod.buildRefsIndex()
    expect(again.skipped).not.toContain('已有一次索引在跑')
    expect(again.indexed).toBe(1)
  })

  it('releases an opening task on timeout and leaves the paper eligible for retry', async () => {
    const row = doc('delayed')
    fs.writeFileSync(row.localPdf, 'fixture')
    m.loadLibrary.mockReturnValue({ docs: [row], folders: [], syncedAt: '' })
    let opened!: () => void
    const started = new Promise<void>((resolve) => { opened = resolve })
    const destroy = vi.fn(async () => { throw new Error('worker already stopped') })
    m.getDocument.mockImplementationOnce(() => {
      opened()
      return { promise: new Promise(() => {}), destroy }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const building = mod.buildRefsIndex()
      await started
      await vi.advanceTimersByTimeAsync(20_000)
      const result = await building
      expect(result.skipped).toContain('delayed: 读超时')
      expect(destroy).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
    expect((await mod.buildRefsIndex()).indexed).toBe(1)
    expect(m.getDocument).toHaveBeenCalledTimes(2)
  })

  it('skips an unchanged document and only reads the new one', async () => {
    const a = doc('d1')
    const b = doc('d2')
    fs.writeFileSync(a.localPdf, 'x')
    fs.writeFileSync(b.localPdf, 'xx')
    const st = fs.statSync(a.localPdf)
    // a valid cached section for d1 with the exact mtime/size of its file
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          d1: { mtime: Math.floor(st.mtimeMs), size: st.size, text: 'seeded references', page: 3 }
        }
      })
    )
    m.loadLibrary.mockReturnValue({ docs: [a, b], folders: [], syncedAt: '' })

    const r = await mod.buildRefsIndex()
    expect(r.total).toBe(2)
    expect(r.skipped).toEqual([])
    expect(r.indexed).toBe(2) // seeded d1 kept + newly read d2
    expect(m.getDocument).toHaveBeenCalledTimes(1) // only d2, never d1
    const params = m.getDocument.mock.calls[0][0] as Record<string, unknown>
    const calledUrl = String(params.url)
    expect(calledUrl).toContain('d2.pdf')
    // CID fonts without /ToUnicode need these resources or pdf.js drops their
    // glyphs; assert the real call, not just a source string.
    expect(params.cMapPacked).toBe(true)
    expect(String(params.cMapUrl)).toMatch(/cmaps\/$/)
    expect(String(params.standardFontDataUrl)).toMatch(/standard_fonts\/$/)
    // every opened document is destroyed exactly once (paired cleanup)
    expect(m.docs).toHaveLength(1)
    expect(m.docs[0].destroy).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.entries.d1.text).toBe('seeded references') // untouched
    expect(saved.entries.d2.text).toContain('Deep Learning')
  })

  it('continues after one document fails and records it in skipped', async () => {
    const a = doc('d1')
    const bad = doc('bad')
    fs.writeFileSync(a.localPdf, 'x')
    fs.writeFileSync(bad.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a, bad], folders: [], syncedAt: '' })

    const r = await mod.buildRefsIndex()
    expect(r.total).toBe(2)
    expect(r.skipped).toHaveLength(1)
    expect(r.skipped[0]).toContain('bad')
    expect(r.indexed).toBeGreaterThanOrEqual(1) // d1 was still read
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.entries.d1.text).toContain('Deep Learning')
    expect(saved.entries.bad).toBeUndefined() // no entry -> retried next run
  })

  it('reads the tail pages in a bounded pool and assembles them in page order', async () => {
    const a = doc('paged')
    fs.writeFileSync(a.localPdf, 'x')
    let inFlight = 0
    let peak = 0
    const gate = new Promise<void>((r) => setTimeout(r, 5))
    m.getDocument.mockImplementation(() => {
      const d = {
        numPages: 9,
        getPage: vi.fn(async (n: number) => {
          inFlight++
          peak = Math.max(peak, inFlight)
          await gate
          inFlight--
          const items = n === 3
            ? [{ str: 'References', hasEOL: true }]
            : [{ str: `P${n}`, hasEOL: true }]
          return {
            getTextContent: async () => ({ items }),
            cleanup: () => undefined
          }
        }),
        destroy: vi.fn(async () => undefined)
      }
      m.docs.push(d)
      return { promise: Promise.resolve(d) }
    })
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })

    await mod.buildRefsIndex()
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    // The head is on page 3, and the pages after it are in page order even
    // though the four workers finished their reads out of order.
    expect(saved.entries.paged.page).toBe(3)
    expect(saved.entries.paged.text).toBe('P4 P5 P6 P7 P8 P9')
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
  })

  it('records a skipped reason and stores an empty string when no References heading exists', async () => {
    m.numPages = 25 // forces the trailing-20-pages window
    const a = doc('norefs')
    fs.writeFileSync(a.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })

    const r = await mod.buildRefsIndex()
    expect(r.skipped).toHaveLength(1)
    expect(r.skipped[0]).toContain('norefs')
    expect(r.indexed).toBe(0)
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.entries.norefs.text).toBe('') // nothing invented
    // only the last 20 of the 25 pages were asked for, starting at page 6
    expect(m.docs[0].getPage).toHaveBeenCalledTimes(20)
    expect(m.docs[0].getPage.mock.calls[0][0]).toBe(6)
  })

  it('tolerates a broken cache file', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    fs.writeFileSync(cachePath, '{ this is not json')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })

    // reading a corrupt cache must not throw, and it is treated as empty
    expect(mod.searchRefs('deep')).toEqual([])
    const r = await mod.buildRefsIndex()
    expect(r.total).toBe(1)
    expect(r.skipped).toEqual([])
    // the build overwrote the broken file with a valid, usable one
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.version).toBe(1)
    expect(saved.entries.d1.text).toContain('Deep Learning')
    expect(mod.searchRefs('Deep')).toHaveLength(1)
  })

  it('only allows one build at a time', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })
    // Hold the first document open so the second invoke arrives in flight.
    // The stat before the read is async now, so "in flight" is signalled by
    // getDocument itself rather than by calling the two handlers back to back.
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const started = new Promise<void>((r) => {
      entered = r
    })
    const original = m.getDocument.getMockImplementation()!
    m.getDocument.mockImplementation((params: unknown) => {
      entered()
      return { promise: gate.then(() => (original(params) as { promise: Promise<unknown> }).promise) }
    })

    const first = mod.buildRefsIndex()
    await started
    const second = await mod.buildRefsIndex()
    expect(second.skipped).toContain('已有一次索引在跑')
    expect(m.getDocument).toHaveBeenCalledTimes(1)
    release()
    await first
    expect(m.getDocument).toHaveBeenCalledTimes(1)
  })

  it('saves what it read even when the progress callback throws', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })

    const r = await mod.buildRefsIndex(() => {
      throw new Error('window closed mid-build')
    })
    expect(r.indexed).toBe(1)
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.entries.d1.text).toContain('Deep Learning')
  })

  it('status polls reuse the candidate list instead of stat-ing every PDF again', async () => {
    const docs = ['d1', 'd2', 'd3'].map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    fs.writeFileSync(path.join(dir, 'gone.pdf'), 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })

    const exists = vi.spyOn(fs, 'existsSync')
    const checked = () => exists.mock.calls.filter((c) => String(c[0]).endsWith('.pdf')).length
    const first = mod.refsStatus()
    const firstCalls = checked()
    const second = mod.refsStatus()
    expect(first).toEqual({ indexed: 0, total: 3 })
    expect(second).toEqual(first)
    expect(firstCalls).toBe(3)
    expect(checked() - firstCalls).toBe(0)

    // A fresh library snapshot means one of the local PDF paths may have
    // changed, so the next poll checks the files again.
    m.loadLibrary.mockReturnValue({ docs: docs.slice(0, 2), folders: [], syncedAt: '' })
    expect(mod.refsStatus().total).toBe(2)
    expect(checked() - firstCalls).toBe(2)
  })

  it('builds with bounded concurrency and keeps the skipped list in library order', async () => {
    const ids = ['c1', 'norefs-a', 'bad-1', 'c2', 'norefs-b', 'bad-2', 'c3']
    const docs = ids.map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })

    let active = 0
    let peak = 0
    let releaseAll!: () => void
    let sawThree!: () => void
    const gate = new Promise<void>((r) => {
      releaseAll = r
    })
    // Wait for the thing being asserted instead of guessing how many event
    // loop turns an async stat in the thread pool needs. A fixed turn budget
    // was a flaky test under a loaded full-suite run: the workers had not
    // started yet, but the loop had already given up.
    const threeStarted = new Promise<void>((r) => {
      sawThree = r
    })
    const original = m.getDocument.getMockImplementation()!
    m.getDocument.mockImplementation((params: unknown) => {
      active++
      peak = Math.max(peak, active)
      if (peak >= 3) sawThree()
      const url = String((params as { url?: string }).url ?? '')
      if (url.includes('bad-')) return { promise: gate.then(() => Promise.reject(new Error('boom'))) }
      return {
        promise: gate.then(() => {
          active--
          return (original(params) as { promise: Promise<unknown> }).promise
        })
      }
    })

    let clock: ReturnType<typeof setTimeout> | undefined
    const run = mod.buildRefsIndex()
    await Promise.race([
      threeStarted,
      new Promise((_, reject) => {
        clock = setTimeout(() => reject(new Error('three workers never started')), 5000)
      })
    ]).finally(() => {
      if (clock) clearTimeout(clock)
    })
    expect(peak).toBe(3) // three pdf.js workers, not one and not all seven
    releaseAll()
    const r = await run
    expect(r.total).toBe(7)
    expect(r.indexed).toBe(3)
    expect(peak).toBe(3)
    // parallelInOrder hands reasons back in the order the papers were asked
    // for, so the panel still reads top-to-bottom like the library does
    expect(r.skipped.map((s) => s.split(':')[0])).toEqual([
      'norefs-a', 'bad-1', 'norefs-b', 'bad-2'
    ])
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(Object.keys(saved.entries).sort()).toEqual(['c1', 'c2', 'c3', 'norefs-a', 'norefs-b'])
  })

  it('does not ship thousands of unconsumed skip reasons across IPC', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => 'norefs-' + String(i).padStart(2, '0'))
    const docs = ids.map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })

    const r = await mod.buildRefsIndex()
    expect(r.total).toBe(40)
    expect(r.indexed).toBe(0)
    expect(r.skipped).toHaveLength(mod.MAX_REFS_SKIPPED)
    // still the first papers in library order, not whichever worker won
    expect(r.skipped.map((s) => s.split(':')[0]))
      .toEqual(ids.slice(0, mod.MAX_REFS_SKIPPED))
    expect(r.skipped[0]).toContain('未找到 References')
  })

  it('a stopped run keeps what it read, skips the rest and resumes next time', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => 'c' + i)
    const docs = ids.map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })

    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const started = new Promise<void>((r) => { entered = r })
    const original = m.getDocument.getMockImplementation()!
    let calls = 0
    m.getDocument.mockImplementation((params: unknown) => {
      entered()
      calls++
      return { promise: gate.then(() => (original(params) as { promise: Promise<unknown> }).promise) }
    })

    const run = mod.buildRefsIndex()
    await started
    // The three lanes are already inside extract(), so a stop must also get
    // them out of the page loop instead of waiting for their 20 s budget.
    mod.cancelRefsBuild()
    release()
    const r = await run
    expect(r.cancelled).toBe(true)
    // Only the lanes that had claimed a paper are allowed to reach pdf.js,
    // and never more than BUILD_LANES of them.
    expect(calls).toBeGreaterThan(0)
    expect(calls).toBeLessThanOrEqual(3)
    expect(calls).toBeLessThan(ids.length)
    expect(r.indexed).toBe(0)
    // A paper abandoned mid-read is NOT "no References": caching an empty
    // entry would make the next build skip it forever.
    expect(JSON.parse(fs.readFileSync(cachePath, 'utf-8')).entries).toEqual({})
    expect(m.docs).toHaveLength(calls)
    for (const d of m.docs) expect(d.destroy).toHaveBeenCalledTimes(1)

    m.getDocument.mockImplementation(original)
    const again = await mod.buildRefsIndex()
    expect(again.cancelled).toBe(false)
    expect(again.indexed).toBe(ids.length)
    expect(m.getDocument).toHaveBeenCalledTimes(calls + ids.length)
  })

  it('a stop with no run in flight does not poison the next build', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })
    mod.cancelRefsBuild()
    const r = await mod.buildRefsIndex()
    expect(r.cancelled).toBe(false)
    expect(r.indexed).toBe(1)
    expect(m.docs[0].destroy).toHaveBeenCalledTimes(1)
  })

  it('the stop channel is its own IPC call and reports the same status', () => {
    const ipc = fs.readFileSync(path.join(process.cwd(), 'electron/main/ipc/refs.ts'), 'utf8')
    expect(ipc).toContain("ipcMain.handle('refs:cancel'")
    expect(ipc).toContain('cancelRefsBuild()')
    expect(ipc).toContain('return await refsStatusAsync()')
    const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/refsindex.ts'), 'utf8')
    expect(src).toContain('export function cancelRefsBuild()')
    expect(src).toContain('if (cancelled) return null')
    expect(src).toContain('const got = await extract(file, () => cancelled)')
    expect(src).toContain('if (shouldStop()) return empty')
  })

  describe('周期检查点', () => {
    afterEach(() => { vi.restoreAllMocks() })

    // 按进度回调序号记录写入尝试，第 7 次是强制终态，区分最后一篇和 finally。
    it.each([
      { scenario: '全缓存命中', changed: 0, failFirst: false, writes: [7] },
      { scenario: '替换已有条目', changed: 1, failFirst: false, writes: [1, 7] },
      { scenario: '首次失败后按期重试', changed: 1, failFirst: true, writes: [1, 3, 7] },
      { scenario: '写入期间又替换一条', changed: 2, failFirst: false, writes: [1, 3, 7] }
    ])('$scenario', async ({ changed, failFirst, writes }) => {
      const docs = ['a', 'b', 'c', 'd', 'e', 'f'].map(doc)
      const entries = Object.fromEntries(docs.map(({ id, localPdf }, i) => {
        fs.writeFileSync(localPdf, 'x')
        const { mtimeMs, size } = fs.statSync(localPdf)
        if (i < changed) fs.appendFileSync(localPdf, 'y')
        return [id, { mtime: Math.floor(mtimeMs), size, text: 'seed', page: 1 }]
      }))
      fs.writeFileSync(cachePath, JSON.stringify({ version: 1, entries }))
      m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })
      let now = 10_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      expect(mod.refsStatus()).toEqual({ total: 6, indexed: 6 })

      // 预热候选列表后，只控制构建时的 stat。让两路等到第 4 篇，避免磁盘快慢影响计数。
      let resume!: () => void
      const parked = new Promise<void>((resolve) => { resume = resolve })
      const overlap = changed === 2
      const waiting = docs.slice(overlap ? 2 : 1, overlap ? 4 : 3)
      let startSecond!: () => void
      const writing = new Promise<void>((resolve) => { startSecond = resolve })
      let finishFirst!: () => void
      const replaced = new Promise<void>((resolve) => { finishFirst = resolve })
      const stat = fsp.stat
      vi.spyOn(fsp, 'stat').mockImplementation(async (file) => {
        if (waiting.some((d) => d.localPdf === file)) await parked
        if (overlap && file === docs[1].localPdf) await writing
        return stat(file)
      })

      const progress: number[] = []
      const attempts: number[] = []
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const writeFile = fsp.writeFile
      vi.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, options) => {
        if (file === cachePath + '.tmp') {
          attempts.push(progress.length)
          if (attempts.length === 1) {
            if (failFirst) throw new Error('disk full')
            if (overlap) {
              // 首份 JSON 已序列化，等另一条更新后才允许这次写入完成。
              startSecond()
              await replaced
            }
          }
        }
        return writeFile(file, data, options)
      })
      const result = await mod.buildRefsIndex(({ done }) => {
        progress.push(done)
        now += done === 1 ? 200 : done === 2 ? 1800 : 2000
        if (done === 2) finishFirst()
        if (done === 4) resume()
      })
      expect(result.indexed).toBe(6)
      expect(m.getDocument).toHaveBeenCalledTimes(changed)
      expect(progress).toEqual([1, 2, 3, 4, 5, 6, 6])
      expect(error).toHaveBeenCalledTimes(failFirst ? 1 : 0)
      expect(attempts).toEqual(writes)
      const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8'))
      for (const [i, { id }] of docs.entries()) {
        expect(saved.entries[id].text).toContain(i < changed ? 'Deep Learning' : 'seed')
      }
    })
  })

  it('stats and checkpoints off the main thread', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/refsindex.ts'), 'utf8')
    expect(src).toContain('await fsp.stat(file)')
    expect(src).not.toContain('fs.statSync(file)')
    expect(src).not.toContain('atomicWriteJson(')
    expect(src).toContain('await queueJsonWrite(cacheFile(), c)')
    expect(src).toContain('await parallelInOrder(list, BUILD_LANES')
    expect(src).toContain('await save()')
    // Both cold reads now start together before the build pool; the old
    // serial `list = await candidatesAsync()` was replaced by the same
    // two readers inside one Promise.all.
    expect(src).toContain('Promise.all([loadCacheAsync(), candidatesAsync()])')
    expect(src).toContain('export async function refsStatusAsync()')
    expect(src).toContain('parallelInOrder(docs, CANDIDATE_LANES')
    expect(fs.readFileSync(path.join(process.cwd(), 'electron/main/ipc/refs.ts'), 'utf8'))
      .toContain('return await refsStatusAsync()')
  })

  it('the async status answers the same count without a synchronous stat loop', async () => {
    const docs = ['s1', 's2', 's3'].map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    fs.writeFileSync(path.join(dir, 'gone.pdf'), 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })

    const exists = vi.spyOn(fs, 'existsSync')
    const status = await mod.refsStatusAsync()
    expect(status).toEqual({ indexed: 0, total: 3 })
    expect(exists.mock.calls.filter((c) => String(c[0]).endsWith('.pdf'))).toHaveLength(0)
    // A second poll within the cache window does not stat again.
    expect(await mod.refsStatusAsync()).toEqual(status)
    expect(mod.refsStatus()).toEqual(status)
    exists.mockRestore()
  })

  it('a status poll and a build starting together share one candidate scan', async () => {
    const docs = ['q1', 'q2', 'q3', 'q4'].map(doc)
    for (const d of docs) fs.writeFileSync(d.localPdf, 'x')
    m.loadLibrary.mockReturnValue({ docs, folders: [], syncedAt: '' })
    const fsp = await import('node:fs/promises')
    const stats = vi.spyOn(fsp.default, 'stat')

    const [status] = await Promise.all([mod.refsStatusAsync(), mod.refsStatusAsync()])
    expect(status).toEqual({ indexed: 0, total: 4 })
    expect(stats.mock.calls.filter((c) => String(c[0]).endsWith('.pdf'))).toHaveLength(4)
    stats.mockRestore()
  })

  it('drops cached text for papers that are no longer in the library', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          d1: { mtime: 1, size: 1, text: 'stale d1', page: 1 },
          ghost: { mtime: 1, size: 1, text: 'ghost references', page: 2 }
        }
      })
    )
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })

    await mod.buildRefsIndex()
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    expect(saved.entries.ghost).toBeUndefined()
    expect(mod.searchRefs('ghost')).toEqual([])
  })

  it('a cached key order is invalidated by both the build additions and the prune', async () => {
    const a = doc('d1')
    fs.writeFileSync(a.localPdf, 'x')
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: { ghost: { mtime: 1, size: 1, text: 'ghost references', page: 2 } }
      })
    )
    // Populate the sorted key array before the entry set changes.
    expect(mod.searchRefs('ghost')).toHaveLength(1)
    m.loadLibrary.mockReturnValue({ docs: [a], folders: [], syncedAt: '' })
    await mod.buildRefsIndex()
    expect(mod.searchRefs('Deep')).toHaveLength(1)
    expect(mod.searchRefs('ghost')).toEqual([])
    // The two scan phases must share the one cached order, not sort twice.
    const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/refsindex.ts'), 'utf8')
    expect((src.match(/for \(const docId of sortedDocIds\(c\)\)/g) ?? []).length).toBe(2)
    expect(src).not.toContain('for (const docId of Object.keys(c.entries).sort())')
  })
})

describe('searchRefs', () => {
  it('is case-insensitive, accepts one-character terms and centers the snippet', () => {
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          d1: {
            mtime: 1,
            size: 1,
            text: 'A. Author. Deep Learning for Retrieval. 2020 with more context here.',
            page: 5
          }
        }
      })
    )

    expect(mod.searchRefs('')).toEqual([])
    expect(mod.searchRefs('   ')).toEqual([])
    // A single character is a normal Chinese search, not a typo.
    expect(mod.searchRefs('a')[0]?.docId).toBe('d1')
    expect(mod.searchRefs('zzzz')).toEqual([])

    const hit = mod.searchRefs('DEEP LEARNING') // case-insensitive phrase
    expect(hit).toHaveLength(1)
    expect(hit[0].docId).toBe('d1')
    expect(hit[0].page).toBe(5)
    expect(hit[0].snippet.toLowerCase()).toContain('deep') // snippet contains the hit
    expect(mod.searchRefs('deep')[0].docId).toBe('d1')
  })

  it('returns every occurrence in one paper, so the "还有 N 处" count is real', () => {
    // Space the hits further apart than the snippet window (80 chars each
    // side), or every hit would legitimately return the whole short text as
    // its snippet and the test would be asking for four identical strings.
    const filler = 'filler '.repeat(30)
    const hay = ['alpha', filler, 'alpha', filler, 'alpha', filler, 'alpha'].join(' ')
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          d1: { mtime: 1, size: 1, text: 'References', hay, page: 5 }
        }
      })
    )
    const hits = mod.searchRefs('ALPHA')
    expect(hits).toHaveLength(4)
    expect(hits.every((h) => h.docId === 'd1' && h.page === 5)).toBe(true)
    for (const h of hits) expect(h.snippet.toLowerCase()).toContain('alpha')
    // snippets are cut at different offsets, not four copies of the first hit
    expect(new Set(hits.map((h) => h.snippet)).size).toBeGreaterThan(1)
  })

  it('caps the hits from one paper and the total', () => {
    const many = Array.from({ length: 30 }, () => 'alpha').join(' ')
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          a: { mtime: 1, size: 1, text: 'R', hay: many, page: 1 },
          b: { mtime: 1, size: 1, text: 'R', hay: many, page: 2 }
        }
      })
    )
    const hits = mod.searchRefs('alpha')
    expect(hits.filter((h) => h.docId === 'a')).toHaveLength(8)
    expect(hits).toHaveLength(16)
  })

  it('still searches cache entries written before the normalised field existed', () => {
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        entries: {
          d1: { mtime: 1, size: 1, text: 'Deep  Learning   for Retrieval', page: 2 }
        }
      })
    )
    const hits = mod.searchRefs('deep  learning')
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet.toLowerCase()).toContain('deep learning')
    expect(hits[0].snippet).not.toContain('  ')
  })
})

describe('searchRefs near fallback', () => {
  const cache = (entries: Record<string, unknown>) =>
    fs.writeFileSync(cachePath, JSON.stringify({ version: 1, entries }))

  const TEXT = '[1] Qwen-CUA: Native Computer Use for (almost) Everything. 2025'

  it('finds Qwen-CUA from "qwen cud" without rewriting the cache', () => {
    cache({
      d1: { mtime: 1, size: 1, text: TEXT, hay: TEXT.toLowerCase(), page: 7 }
    })
    const before = fs.readFileSync(cachePath, 'utf8')
    const hits = mod.searchRefs('qwen cud')
    expect(hits).toHaveLength(1)
    expect(hits[0].near).toBe(true)
    expect(hits[0].page).toBe(7)
    expect(hits[0].terms).toEqual(['qwen', 'cua'])
    // The snippet is cut from the stored `hay`, so the separator is intact
    // and the offsets still describe the string that was matched.
    expect(hits[0].snippet).toContain('qwen-cua')
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(before)
    expect(JSON.parse(before).version).toBe(1)
  })

  it('works on a cache written before the normalised field existed', () => {
    cache({ d1: { mtime: 1, size: 1, text: TEXT, page: 3 } })
    const hits = mod.searchRefs('qwen cud')
    expect(hits).toHaveLength(1)
    expect(hits[0].near).toBe(true)
    expect(hits[0].terms).toContain('cua')
    expect(hits[0].snippet).toContain('qwen-cua')
  })

  it('leaves exact hits alone and rejects a word salad', () => {
    cache({
      d1: { mtime: 1, size: 1, text: TEXT, hay: TEXT.toLowerCase(), page: 2 }
    })
    expect(mod.searchRefs('qwen')[0]?.near).toBeUndefined()
    expect(mod.searchRefs('zzzz qqqq')).toEqual([])
    expect(mod.searchRefs('zzzz')).toEqual([])
  })

  it('caps a long phrase instead of scanning every cached bibliography', () => {
    cache({
      d1: { mtime: 1, size: 1, text: TEXT, hay: TEXT.toLowerCase(), page: 2 }
    })
    const long = Array.from({ length: 10 }, (_, i) => 'word' + i).join(' ')
    expect(mod.searchRefs(long)).toEqual([])
  })

  it('finds a phrase beside a later anchor in a long bibliography', () => {
    const pad = 'unrelated reference words '.repeat(20)
    const filler = [1, 2, 3].map((n) => `[${n}] qwen ${pad}`).join(' ')
    const line = '[9] Qwen-CUA: Native Computer Use. 2025'
    const long = filler + ' ' + line
    cache({ d1: { mtime: 1, size: 1, text: long, hay: long.toLowerCase(), page: 4 } })
    const hits = mod.searchRefs('qwen cud')
    expect(hits).toHaveLength(1)
    expect(hits[0].near).toBe(true)
    expect(hits[0].terms).toEqual(['qwen', 'cua'])
    // offsets were put back on the stored hay, not on the short window
    expect(hits[0].snippet).toContain('qwen-cua: native computer use')
  })

  it('does not join words that are far apart in the same bibliography', () => {
    const apart = 'qwen ' + 'filler '.repeat(300) + 'cua'
    cache({ d1: { mtime: 1, size: 1, text: apart, hay: apart.toLowerCase(), page: 2 } })
    expect(mod.searchRefs('qwen cud')).toEqual([])
  })
})
