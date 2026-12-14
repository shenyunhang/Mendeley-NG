import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  attachPdfs,
  attachPdfsAsync,
  matchPdfFiles,
  readPdfNames
} from '../electron/main/pdfindex'
import {
  keepLocalPdfPathsAsync,
  LOCAL_PDF_YIELD_EVERY,
  localPdfPathsToCheck
} from '../shared/librarySync'
import type { Doc } from '../shared/types'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, title: string, year?: number): Doc =>
  ({ id, title, year } as Doc)

describe('reading the PDF folder is off the main thread', () => {
  it('lists only PDF names and treats a missing folder as an empty answer', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-pdfindex-'))
    try {
      fs.writeFileSync(path.join(dir, 'A - 2020 - attention.pdf'), '%PDF')
      fs.writeFileSync(path.join(dir, 'B - 2021 - graphs.PDF'), '%PDF')
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a pdf')
      fs.mkdirSync(path.join(dir, 'nested.pdf'))
      const names = await readPdfNames(dir)
      expect(names.sort()).toEqual(['A - 2020 - attention.pdf', 'B - 2021 - graphs.PDF'])
      expect(await readPdfNames(path.join(dir, 'does-not-exist'))).toEqual([])
      expect(await readPdfNames('')).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the pure match and both wrappers agree on every answer', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-pdfindex-'))
    try {
      fs.writeFileSync(path.join(dir, 'Authors - 2020 - attention is all you need.pdf'), '%PDF')
      fs.writeFileSync(path.join(dir, 'Authors - 2021 - graph networks.pdf'), '%PDF')
      const rows = [doc('a', 'Attention Is All You Need', 2020), doc('b', 'Graph Networks')]
      const sync = attachPdfs(rows.map((d) => ({ ...d })), dir)
      const pure = matchPdfFiles(rows.map((d) => ({ ...d })), dir, await readPdfNames(dir))
      const asyncAnswer = await attachPdfsAsync(rows.map((d) => ({ ...d })), dir)
      expect(pure).toEqual(sync)
      expect(asyncAnswer).toEqual(sync)
      expect(sync.matched).toBe(2)
      expect(sync.total).toBe(2)
      expect(sync.unmatchedFiles).toEqual([])
      expect(matchPdfFiles(rows, '', [])).toEqual({
        matched: 0,
        total: 0,
        unmatchedFiles: []
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the async reader is the one the pull and the trash list use', () => {
    // The pull starts the cloud /files walk and the directory listing together
    // through pullPdfTail; the bin starts the same shared readdir before its
    // cloud answer arrives and matches against the held promise afterwards.
    expect(read('electron/main/library.ts')).toContain('pdf = await pullPdfTail(')
    expect(read('electron/main/library.ts')).toContain('(rows) => attachPdfsAsync(rows, cfg.pdfDir)')
    expect(read('electron/main/ipc/docs.ts')).toContain(
      'const namesReady = cfg.pdfDir ? settledWork(readPdfNames(cfg.pdfDir)) : null'
    )
    expect(read('electron/main/ipc/docs.ts')).toContain(
      'matchPdfFiles(docs, cfg.pdfDir, takeSettled(await namesReady))'
    )
    expect(read('electron/main/pdfindex.ts')).toContain(
      'await fsp.readdir(pdfDir, { withFileTypes: true })'
    )
    // The synchronous wrapper is only for pure checks now; production IPC
    // handlers match against names read before the queued write.
    for (const file of [
      'electron/main/library.ts',
      'electron/main/ipc/files.ts',
      'electron/main/ipc/docs.ts'
    ]) {
      const src = read(file)
      expect(src, file).not.toContain('existsSync(p)')
      expect(src, file).not.toContain('readdirSync(')
      expect(src, file).not.toContain('attachPdfs(')
    }
  })
})

describe('the cached PDF path check is bounded and asynchronous', () => {
  const previous = [
    { id: 'a', localPdf: '/papers/a.pdf' },
    { id: 'b', localPdf: '/papers/a.pdf' },
    { id: 'c', localPdf: '/papers/c.pdf' },
    { id: 'd', localPdf: '/papers/d.pdf' }
  ]
  const docs = [
    { id: 'a', localPdf: undefined as string | undefined },
    { id: 'b', localPdf: undefined as string | undefined },
    { id: 'c', localPdf: '/papers/new.pdf' },
    { id: 'd', localPdf: undefined as string | undefined }
  ]

  it('asks each distinct candidate path once and skips rows that have one', () => {
    expect(localPdfPathsToCheck(previous, docs)).toEqual(['/papers/a.pdf', '/papers/d.pdf'])
    expect(localPdfPathsToCheck([], docs)).toEqual([])
  })

  it('applies the same rule with a bounded number of checks in flight', async () => {
    const asked: string[] = []
    let inFlight = 0
    let peak = 0
    await keepLocalPdfPathsAsync(
      previous,
      docs,
      async (p) => {
        asked.push(p)
        inFlight++
        peak = Math.max(peak, inFlight)
        await Promise.resolve()
        inFlight--
        return p.endsWith('a.pdf')
      },
      2
    )
    expect(asked.sort()).toEqual(['/papers/a.pdf', '/papers/d.pdf'])
    expect(peak).toBeLessThanOrEqual(2)
    expect(docs[0].localPdf).toBe('/papers/a.pdf')
    expect(docs[1].localPdf).toBe('/papers/a.pdf')
    expect(docs[2].localPdf).toBe('/papers/new.pdf')
    expect(docs[3].localPdf).toBeUndefined()
  })

  it('a stat that throws counts as a missing file and does not fail the pull', async () => {
    const rows = [{ id: 'a', localPdf: undefined as string | undefined }]
    await expect(
      keepLocalPdfPathsAsync(previous, rows, async () => {
        throw new Error('EACCES')
      })
    ).resolves.toBeUndefined()
    expect(rows[0].localPdf).toBeUndefined()
  })

  it('lets a queued event through during a long run of cached answers', async () => {
    const n = LOCAL_PDF_YIELD_EVERY * 4
    const before = Array.from({ length: n }, (_, i) => ({
      id: `p${i}`, localPdf: `/papers/${i}-old.pdf`
    }))
    const rows = Array.from({ length: n }, (_, i) => ({
      id: `p${i}`, localPdf: undefined as string | undefined
    }))
    let eventRan = false
    let seenAfterEvent = false
    setImmediate(() => { eventRan = true })
    await keepLocalPdfPathsAsync(before, rows, async () => {
      if (eventRan) seenAfterEvent = true
      return true
    }, 4)
    // Without a macrotask yield, every already-resolved stat would finish
    // before the queued immediate, so the main process would answer nothing
    // else for the whole batch.
    expect(eventRan).toBe(true)
    expect(seenAfterEvent).toBe(true)
    expect(rows.every((d, i) => d.localPdf === `/papers/${i}-old.pdf`)).toBe(true)
  })

  it('the pull uses the async check and an async stat', () => {
    const src = read('electron/main/library.ts')
    expect(src).toContain('await keepLocalPdfPathsAsync(prev.docs, docs,')
    expect(src).toContain('await fsp.access(p)')
    expect(src).not.toContain('fs.existsSync')
    expect(read('shared/librarySync.ts')).toContain('export async function keepLocalPdfPathsAsync')
  })
})
