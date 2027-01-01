import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { BATCH_PROGRESS_STEPS } from '../src/lib/budgets'
import { CITATION_WRITE_BATCH_SIZE } from '../src/lib/citationCountBatch'
import { CITATION_REFRESH_LANES, CITATION_REFRESH_MAX_DOCUMENTS } from '../shared/citationRefreshPlan'
import type { CitationCountEntry, CitationRefreshProgress } from '../shared/types'

/**
 * Behaviour cover for the one full-library refresh rule.
 *
 * The window's press and the command-line pass enter through this module, so
 * these checks are about the run itself: which papers and which source slots
 * are asked about, how many requests are in flight, what lands in the local
 * table, and what a stop leaves behind. Electron, the clock, the network and
 * the real library are all replaced; only the table's JSON write is real, in
 * a fresh temporary directory.
 */
const stub = vi.hoisted(() => ({
  dataDir: vi.fn(),
  snapshot: vi.fn(),
  crossref: vi.fn(),
  anonymous: vi.fn(),
  isDoi: vi.fn()
}))

vi.mock('../electron/main/store', () => ({
  dataDir: stub.dataDir,
  // The refresh reads the library through the libuv door now; the harness
  // answers the same stub snapshot either way.
  loadLibrarySnapshotAsync: async () => stub.snapshot()
}))
vi.mock('../electron/main/lookup', () => ({ crossrefCitationCount: stub.crossref }))
vi.mock('../electron/main/citationCountSources', () => ({
  fetchAnonymousCitationCounts: stub.anonymous,
  isCitationLookupDoi: stub.isDoi
}))

const ROOT = path.join(__dirname, '..')

type Refresh = typeof import('../electron/main/citationRefresh')

let dir = ''
let refresh!: Refresh
let table!: typeof import('../electron/main/citationCounts')

const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const dois = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `doc-${i}`,
  title: `Paper ${i}`,
  identifiers: { doi: `10.1038/nature${i}` }
}))

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-citation-refresh-'))
  stub.dataDir.mockReturnValue(dir)
  stub.snapshot.mockReturnValue(null)
  stub.isDoi.mockImplementation((v: unknown) => typeof v === 'string' && /^10\.\d{4,9}\//.test(v))
  stub.crossref.mockResolvedValue(undefined)
  stub.anonymous.mockResolvedValue([])
  refresh = await import('../electron/main/citationRefresh')
  table = await import('../electron/main/citationCounts')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('one bounded pass over the library', () => {
  it('an empty library asks nothing, writes nothing and still publishes its first beat', async () => {
    const beats: CitationRefreshProgress[] = []
    const got = await refresh.refreshCitationCounts({ onProgress: (p) => beats.push(p) })
    expect(got).toEqual({ done: 0, total: 0, recorded: 0, failed: 0, stopped: false })
    expect(beats).toEqual([{ done: 0, total: 0, recorded: 0 }])
    expect(stub.crossref).not.toHaveBeenCalled()
    expect(stub.anonymous).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(dir, 'citationCounts.json'))).toBe(false)
  })

  it('asks the three sources once and writes their answers into the local table', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(1), folders: [] })
    stub.crossref.mockResolvedValue(21)
    stub.anonymous.mockImplementation(async (doi: string, fetchedAt: string, sources: string[]) => {
      const answers: CitationCountEntry[] = []
      if (sources.includes('openalex')) answers.push({ count: 25, source: 'openalex', doi, fetchedAt })
      if (sources.includes('semantic-scholar')) {
        answers.push({ count: 29, source: 'semantic-scholar', doi, fetchedAt })
      }
      return answers
    })
    const changes: string[] = []
    const beats: CitationRefreshProgress[] = []
    const got = await refresh.refreshCitationCounts({
      onProgress: (p) => beats.push(p),
      onChange: (id) => changes.push(id)
    })
    expect(got).toEqual({ done: 1, total: 1, recorded: 3, failed: 0, stopped: false })
    expect(stub.crossref).toHaveBeenCalledTimes(1)
    expect(stub.crossref).toHaveBeenCalledWith('10.1038/nature0')
    expect(stub.anonymous).toHaveBeenCalledTimes(1)
    expect(stub.anonymous).toHaveBeenCalledWith(
      '10.1038/nature0', expect.any(String), ['openalex', 'semantic-scholar']
    )
    expect(changes).toEqual(['doc-0'])
    const row = (await table.loadCitationCounts())['doc-0']
    expect(row?.crossref?.count).toBe(21)
    expect(row?.openalex?.count).toBe(25)
    expect(row?.['semantic-scholar']?.count).toBe(29)
    expect(beats.length).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 1)
    expect(beats[beats.length - 1]).toEqual({ done: 1, total: 1, recorded: 3 })
  })

  it('does not let 6,000 fully cached papers hide the next missing DOI', async () => {
    const docs = dois(CITATION_REFRESH_MAX_DOCUMENTS + 1)
    stub.snapshot.mockReturnValue({ docs, folders: [] })
    const entries = Object.fromEntries(docs.slice(0, -1).map(({ id, identifiers }) => [id,
      Object.fromEntries(['crossref', 'openalex', 'semantic-scholar'].map(source => [source, {
        source, count: 0, doi: identifiers.doi, fetchedAt: '2026-12-19T12:00:00.000Z'
      }]))
    ]))
    fs.writeFileSync(path.join(dir, 'citationCounts.json'), JSON.stringify({ version: 2, entries }))
    expect(await refresh.refreshCitationCounts()).toMatchObject({ done: 1, total: 1 })
    expect(stub.crossref.mock.calls).toEqual([[docs[docs.length - 1].identifiers.doi]])
    expect(stub.anonymous).toHaveBeenCalledOnce()
  })

  it('asks only the slots the local table has not answered yet', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(1), folders: [] })
    const file = path.join(dir, 'citationCounts.json')
    fs.writeFileSync(file, JSON.stringify({
      version: 2,
      entries: {
        'doc-0': {
          crossref: {
            count: 21, source: 'crossref', doi: '10.1038/nature0',
            fetchedAt: '2026-12-19T12:00:00.000Z'
          },
          openalex: {
            count: 25, source: 'openalex', doi: '10.1038/nature0',
            fetchedAt: '2026-12-19T12:00:00.000Z'
          }
        }
      }
    }), 'utf-8')
    stub.anonymous.mockImplementation(async (doi: string, fetchedAt: string) => [{
      count: 29, source: 'semantic-scholar', doi, fetchedAt
    }])
    const got = await refresh.refreshCitationCounts()
    expect(got.recorded).toBe(1)
    expect(stub.crossref).not.toHaveBeenCalled()
    expect(stub.anonymous).toHaveBeenCalledWith(
      '10.1038/nature0', expect.any(String), ['semantic-scholar']
    )
    const row = (await table.loadCitationCounts())['doc-0']
    expect(row?.crossref?.count).toBe(21)
    expect(row?.openalex?.count).toBe(25)
    expect(row?.['semantic-scholar']?.count).toBe(29)
  })

  it('skips a paper without a DOI, a refused DOI and a fully answered row', async () => {
    stub.isDoi.mockImplementation((v: unknown) => v === '10.1038/nature1')
    stub.snapshot.mockReturnValue({
      docs: [
        ...dois(3),
        { id: 'doc-no-doi', title: 'No DOI' }
      ],
      folders: []
    })
    const got = await refresh.refreshCitationCounts()
    expect(got.total).toBe(1)
    expect(stub.crossref).toHaveBeenCalledTimes(1)
    expect(stub.crossref).toHaveBeenCalledWith('10.1038/nature1')
    expect(stub.anonymous).toHaveBeenCalledTimes(1)
  })

  it('an item that throws is one failed paper, not the end of the run', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(4), folders: [] })
    stub.crossref.mockImplementation(async (doi: string) => {
      if (doi === '10.1038/nature1') throw new Error('offline')
      return 7
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const got = await refresh.refreshCitationCounts()
    expect(got).toEqual({ done: 4, total: 4, recorded: 3, failed: 1, stopped: false })
    const counts = await table.loadCitationCounts()
    expect(Object.keys(counts).sort()).toEqual(['doc-0', 'doc-2', 'doc-3'])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('never has more papers in flight than the shared batch pool', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(9), folders: [] })
    let inFlight = 0
    let peak = 0
    stub.crossref.mockImplementation(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight -= 1
      return 7
    })
    const got = await refresh.refreshCitationCounts()
    expect(got.done).toBe(9)
    expect(peak).toBe(CITATION_REFRESH_LANES)
  })

  it('sixty papers land in three coalesced table writes, not sixty', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(60), folders: [] })
    stub.crossref.mockResolvedValue(1)
    const writes = vi.spyOn(fsp, 'writeFile')
    try {
      const got = await refresh.refreshCitationCounts()
      expect(got).toEqual({ done: 60, total: 60, recorded: 60, failed: 0, stopped: false })
      expect(writes).toHaveBeenCalledTimes(Math.ceil(60 / CITATION_WRITE_BATCH_SIZE))
      expect(Object.keys(await table.loadCitationCounts())).toHaveLength(60)
    } finally {
      writes.mockRestore()
    }
  })

  it('publishes at most twenty beats even for a long run', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(120), folders: [] })
    stub.crossref.mockResolvedValue(1)
    const beats: CitationRefreshProgress[] = []
    const got = await refresh.refreshCitationCounts({ onProgress: (p) => beats.push(p) })
    expect(got.total).toBe(120)
    expect(beats.length).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 1)
    expect(beats[0]).toEqual({ done: 0, total: 120, recorded: 0 })
    expect(beats.slice(1).map((b) => b.done)).toEqual(
      [...new Set(beats.slice(1).map((b) => b.done))]
    )
    expect(beats[beats.length - 1]?.done).toBe(120)
  })
})

describe('a stop and a second press', () => {
  it('lets in-flight papers finish, claims no new ones and keeps what landed', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(9), folders: [] })
    const gates = new Map<string, ReturnType<typeof deferred<number | undefined>>>()
    stub.crossref.mockImplementation(async (doi: string) => {
      const gate = deferred<number | undefined>()
      gates.set(doi, gate)
      return gate.promise
    })
    stub.anonymous.mockResolvedValue([])
    const run = refresh.refreshCitationCounts()
    await vi.waitFor(() => expect(gates.size).toBe(CITATION_REFRESH_LANES))
    expect(refresh.stopCitationRefresh()).toBe(true)
    for (const gate of gates.values()) gate.resolve(4)
    const got = await run
    expect(got.stopped).toBe(true)
    expect(got.done).toBe(CITATION_REFRESH_LANES)
    expect(got.recorded).toBe(CITATION_REFRESH_LANES)
    expect(got.failed).toBe(0)
    expect(gates.size).toBe(CITATION_REFRESH_LANES)
    expect(Object.keys(await table.loadCitationCounts())).toHaveLength(CITATION_REFRESH_LANES)
    expect(refresh.stopCitationRefresh()).toBe(false)
  })

  it('a second press receives the answer of the run already in flight', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(2), folders: [] })
    stub.crossref.mockResolvedValue(7)
    const beats: CitationRefreshProgress[] = []
    const first = refresh.refreshCitationCounts({ onProgress: (p) => beats.push(p) })
    const second = refresh.refreshCitationCounts()
    expect(second).toBe(first)
    expect(await second).toEqual({ done: 2, total: 2, recorded: 2, failed: 0, stopped: false })
    expect(stub.crossref).toHaveBeenCalledTimes(2)
    expect(beats.length).toBeGreaterThan(0)
  })

  it('a batch sink receives one message per drain, in arrival order', async () => {
    const size = CITATION_WRITE_BATCH_SIZE * 3
    stub.snapshot.mockReturnValue({ docs: dois(size), folders: [] })
    stub.crossref.mockResolvedValue(7)
    const beats: string[][] = []
    const singles: number[] = []
    const got = await refresh.refreshCitationCounts({
      onChanges: (changes) => beats.push(changes.map((c) => c.docId)),
      onChange: () => singles.push(1)
    })
    expect(got.recorded).toBe(size)
    expect(got.failed).toBe(0)
    expect(beats.length).toBe(3)
    expect(beats.every((b) => b.length === CITATION_WRITE_BATCH_SIZE)).toBe(true)
    expect(beats.flat().length).toBe(size)
    expect(new Set(beats.flat())).toEqual(new Set(Array.from({ length: size }, (_, i) => `doc-${i}`)))
    // A caller that asks for the batch shape does not get both shapes.
    expect(singles).toEqual([])
    expect(Object.keys(await table.loadCitationCounts())).toHaveLength(size)
  })

  it('a window that closed mid-run cannot turn a written batch into a failure', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(CITATION_WRITE_BATCH_SIZE), folders: [] })
    stub.crossref.mockResolvedValue(7)
    const beats: CitationRefreshProgress[] = []
    const got = await refresh.refreshCitationCounts({
      // `webContents.send` throws "Object has been destroyed" while the run
      // is still publishing. The notification sits after the disk write and
      // inside the worker's finally, so both accountings must stay honest.
      onChange: () => { throw new Error('Object has been destroyed') },
      onProgress: (p) => beats.push(p)
    })
    expect(got).toEqual({
      done: CITATION_WRITE_BATCH_SIZE, total: CITATION_WRITE_BATCH_SIZE,
      recorded: CITATION_WRITE_BATCH_SIZE, failed: 0, stopped: false
    })
    expect(Object.keys(await table.loadCitationCounts())).toHaveLength(CITATION_WRITE_BATCH_SIZE)
    expect(beats.length).toBeGreaterThan(0)
  })

  it('another press starts a fresh pass over whatever is still unanswered', async () => {
    stub.snapshot.mockReturnValue({ docs: dois(1), folders: [] })
    stub.crossref.mockResolvedValue(undefined)
    stub.anonymous.mockResolvedValue([])
    expect((await refresh.refreshCitationCounts()).total).toBe(1)
    stub.crossref.mockResolvedValue(9)
    stub.anonymous.mockImplementation(async (doi: string, fetchedAt: string) => [
      { count: 10, source: 'openalex', doi, fetchedAt },
      { count: 11, source: 'semantic-scholar', doi, fetchedAt }
    ])
    const got = await refresh.refreshCitationCounts()
    expect(got).toEqual({ done: 1, total: 1, recorded: 3, failed: 0, stopped: false })
    const row = (await table.loadCitationCounts())['doc-0']
    expect(row?.crossref?.count).toBe(9)
    expect(row?.openalex?.count).toBe(10)
    expect(row?.['semantic-scholar']?.count).toBe(11)
    expect((await refresh.refreshCitationCounts()).total).toBe(0)
  })
})

describe('the command-line twin', () => {
  it('the entry point and the launcher agree on one explicit flag', () => {
    const entry = fs.readFileSync(path.join(ROOT, 'electron/main/launchMode.ts'), 'utf-8')
    expect(entry).toContain("process.argv.includes('--citation-refresh')")
    expect(entry).toContain('runCitationRefreshCli()')
    const pkg = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')
    expect(pkg).toContain('"citation:refresh"')
    expect(pkg).toContain('--citation-refresh')
  })

  it('a CLI run takes the single-instance lock, unlike the development flags', () => {
    const instance = fs.readFileSync(path.join(ROOT, 'electron/main/instance.ts'), 'utf-8')
    expect(instance).not.toContain("'--citation-refresh'")
    const cli = fs.readFileSync(path.join(ROOT, 'electron/main/citationRefreshCli.ts'), 'utf-8')
    expect(cli).toContain('refreshCitationCounts(')
    expect(cli).toContain('loadCitationCounts()')
  })
})
