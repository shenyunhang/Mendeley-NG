import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_WORK_QUEUE_LIMIT,
  MAX_WORK_LANES,
  MAX_WORK_QUEUE_LIMIT,
  normalizedLaneLimit,
  normalizedQueueLimit
} from '../shared/workQueueCeiling'
import { createDownloadLimiter } from '../shared/downloadLanes'
import { createLookupFlights } from '../shared/lookupFlights'
import { buildTree, MAX_FOLDER_DEPTH } from '../src/lib/tree'
import { parseBibtex, parseRis } from '../src/lib/importText'
import { allDocumentFields } from '../src/lib/allDocumentFields'
import { createCitationCountWriteBatch } from '../src/lib/citationCountBatch'
import { MAX_IMPORT_TEXT_ENTRIES } from '../shared/importFileRules'
import { MAX_CLOUD_BODY_ARRAY } from '../shared/ipcInputCaps'
import { FAILURE, failureCounts } from '../shared/failures'
import type { Folder, Doc } from '../shared/types'

/** Git on Windows checks text files out with CRLF. */
const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf-8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const at = css.lastIndexOf(selector)
  expect(at).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('the active lane pools get the ceiling the waiting FIFO already had', () => {
  it('normalises a lane count the same way, with a smaller named maximum', () => {
    expect(MAX_WORK_LANES).toBe(8)
    expect(MAX_WORK_LANES).toBeLessThan(MAX_WORK_QUEUE_LIMIT)
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBe(24)
    expect(normalizedLaneLimit(undefined)).toBe(1)
    expect(normalizedLaneLimit(Number.NaN)).toBe(1)
    expect(normalizedLaneLimit(Number.POSITIVE_INFINITY)).toBe(1)
    expect(normalizedLaneLimit(-4)).toBe(1)
    expect(normalizedLaneLimit(2.7)).toBe(2)
    expect(normalizedLaneLimit(3)).toBe(3)
    expect(normalizedLaneLimit(1e9)).toBe(MAX_WORK_LANES)
    // The waiting FIFO keeps its own, larger ceiling and its own fallback.
    expect(normalizedQueueLimit(1e9)).toBe(MAX_WORK_QUEUE_LIMIT)
    expect(normalizedQueueLimit(undefined)).toBe(DEFAULT_WORK_QUEUE_LIMIT)
  })

  it('both pools call one shared rule instead of trusting Number.isFinite', () => {
    const ceiling = read('shared/workQueueCeiling.ts')
    expect(ceiling).toContain('Math.min(MAX_WORK_LANES, Math.max(1, Math.floor(raw as number)))')
    for (const file of ['shared/downloadLanes.ts', 'shared/lookupFlights.ts']) {
      const src = read(file)
      expect(src).toContain('normalizedLaneLimit,')
      expect(src).not.toContain('Number.isFinite(lanes)')
    }
    expect(read('shared/lookupFlights.ts')).toContain('const maxActive = normalizedLaneLimit(lanes)')
    expect(read('shared/downloadLanes.ts')).toContain('const limit = normalizedLaneLimit(lanes)')
  })

  it('a finite-but-absurd download lane count cannot open an unbounded pool', async () => {
    const limiter = createDownloadLimiter<number>(1e9, MAX_WORK_QUEUE_LIMIT)
    let running = 0
    let peak = 0
    const works = Array.from({ length: MAX_WORK_LANES + 12 }, (_, i) =>
      limiter.run(async () => {
        running += 1
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, 1))
        running -= 1
        return i
      }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(limiter.active()).toBe(MAX_WORK_LANES)
    expect(limiter.queued()).toBe(12)
    expect(await Promise.all(works)).toHaveLength(MAX_WORK_LANES + 12)
    expect(peak).toBe(MAX_WORK_LANES)
    expect(limiter.active()).toBe(0)
  })

  it('the lookup pool drains at the same ceiling', async () => {
    const flights = createLookupFlights<number>(1e9, 0, MAX_WORK_QUEUE_LIMIT)
    let running = 0
    let peak = 0
    const answers = Array.from({ length: MAX_WORK_LANES + 4 }, (_, i) =>
      flights.answer(`key-${i}`, async () => {
        running += 1
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, 1))
        running -= 1
        return i
      }))
    expect(flights.active()).toBe(MAX_WORK_LANES)
    expect(flights.waiting()).toBe(4)
    expect(await Promise.all(answers)).toHaveLength(MAX_WORK_LANES + 4)
    expect(peak).toBe(MAX_WORK_LANES)
    expect(flights.active()).toBe(0)
  })
})

describe('a cloud-shaped folder chain cannot exhaust the render stack', () => {
  const chain = (n: number): Folder[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `f${i}`,
      name: `Folder ${i}`,
      parent_id: i === 0 ? null : `f${i - 1}`
    }))

  it('buildTree walks at most MAX_FOLDER_DEPTH levels', () => {
    const tree = buildTree(chain(MAX_FOLDER_DEPTH * 3))
    expect(tree.roots.map((f) => f.id)).toEqual(['f0'])
    expect(tree.depth.get('f0')).toBe(0)
    expect(tree.subtree.get('f0')?.length).toBeLessThanOrEqual(MAX_FOLDER_DEPTH + 1)
    expect(tree.depth.get(`f${MAX_FOLDER_DEPTH + 1}`)).toBeUndefined()
    // An ordinary three-level tree keeps its exact shape.
    const small = buildTree(chain(3))
    expect(small.subtree.get('f0')).toEqual(['f0', 'f1', 'f2'])
    expect(small.depth.get('f2')).toBe(2)
  })

  it('the row flattening uses the very same ceiling', () => {
    const tree = read('src/lib/tree.ts')
    expect(tree).toContain('export const MAX_FOLDER_DEPTH = 64')
    expect(tree).toContain('if (d > MAX_FOLDER_DEPTH) return')
    const component = read('src/components/FolderTree.tsx')
    expect(component).toContain("import { MAX_FOLDER_DEPTH } from '../lib/tree'")
    const visit = component.slice(component.indexOf('const visit = (f: Folder, depth: number)'))
    expect(visit.slice(0, 450)).toContain('if (depth > MAX_FOLDER_DEPTH) return')
    expect(visit.slice(0, 450)).toContain('if (seen.has(f.id)) return')
    // The two independent compositionKey import lines are literal guards.
    expect(component).toContain("import { shouldCommitOnEnter } from '../lib/compositionKey'")
  })
})

describe('the three import readers share one entry ceiling', () => {
  it('MAX_IMPORT_TEXT_ENTRIES bounds the byte-capped text answer', () => {
    expect(MAX_IMPORT_TEXT_ENTRIES).toBe(20_000)
    expect(read('shared/importFileRules.ts')).toContain('export const MAX_IMPORT_TEXT_ENTRIES = 20_000')
    const text = read('src/lib/importText.ts')
    expect(text).toContain('while (out.length < MAX_IMPORT_TEXT_ENTRIES && (m = re.exec(text)))')
    expect(text).toContain('line < MAX_IMPORT_TEXT_ENTRIES && at < text.length')
    expect(text).not.toMatch(/text\.split\(\/\\r\?\\n\/\)/)
    const endnote = read('src/lib/import.ts')
    expect(endnote).toContain('i < records.length && out.length < MAX_IMPORT_TEXT_ENTRIES')
    expect(endnote).toContain('authors.length < MAX_CLOUD_BODY_ARRAY')
    expect(endnote).toContain('keywords.length < MAX_CLOUD_BODY_ARRAY')
    expect(endnote).not.toContain('Array.from(doc.getElementsByTagName')
  })

  it('a long BibTeX file stops at the ceiling', () => {
    const text = Array.from({ length: MAX_IMPORT_TEXT_ENTRIES + 10 }, (_, i) =>
      `@article{k${i}, title={Title ${i}}}`).join(' ')
    expect(parseBibtex(text)).toHaveLength(MAX_IMPORT_TEXT_ENTRIES)
  })

  it('a long RIS file stops at the ceiling without materialising its lines', () => {
    const one = 'TY  - JOUR\r\nTI  - Title\r\nER  - \r\n'
    const text = one.repeat(MAX_IMPORT_TEXT_ENTRIES)
    const got = parseRis(text)
    expect(got.length).toBeLessThanOrEqual(MAX_IMPORT_TEXT_ENTRIES)
    expect(got.length).toBeGreaterThan(0)
    expect(got.every((e) => e.title === 'Title')).toBe(true)
  })

  it('an ordinary CRLF RIS round trip is unchanged', () => {
    const got = parseRis('TY  - JOUR\r\nTI  - One Two\r\nAU  - Smith, John\r\nKW  - topic\r\nER  - \r\n')
    expect(got).toHaveLength(1)
    expect(got[0]?.title).toBe('One Two')
    expect(got[0]?.authors[0]?.last_name).toBe('Smith')
    expect(got[0]?.keywords).toEqual(['topic'])
  })

  it('one RIS record cannot hand the cloud gate more authors or keywords', () => {
    const lines = ['TY  - JOUR']
    for (let i = 0; i < MAX_CLOUD_BODY_ARRAY + 20; i++) lines.push('AU  - Doe, Jane', 'KW  - topic')
    lines.push('ER  - ')
    const got = parseRis(lines.join('\n'))
    expect(got[0]?.authors).toHaveLength(MAX_CLOUD_BODY_ARRAY)
    expect(got[0]?.keywords).toHaveLength(MAX_CLOUD_BODY_ARRAY)
  })
})

describe('the last write-side, answer-side and state-surface convergence', () => {
  it('the field expansion answers with the domain its own edit side refuses', () => {
    const doc = {
      id: 'd', title: 'T', tags: Array.from({ length: MAX_CLOUD_BODY_ARRAY + 40 }, () => 'tag'),
      authors: Array.from({ length: MAX_CLOUD_BODY_ARRAY + 40 }, () => ({ last_name: 'Doe', first_name: 'J' }))
    } as unknown as Doc
    const rows = allDocumentFields(doc)
    expect(rows.filter((r) => r.name.startsWith('tags['))).toHaveLength(MAX_CLOUD_BODY_ARRAY)
    expect(rows.find((r) => r.name === 'authors')?.value.split('; ')).toHaveLength(MAX_CLOUD_BODY_ARRAY)
  })

  it('the save dialog is the third config writer with the same path domain', () => {
    const system = read('electron/main/ipc/system.ts')
    expect((system.match(/isWithinLength\((?:pdfDir|dir), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
    const handler = system.slice(system.lastIndexOf("'dialog:saveText',"))
    expect(handler.slice(0, 3600)).toContain('const exportDirFromDialog = path.dirname(r.filePath)')
    expect(handler.slice(0, 3600)).toContain('if (isWithinLength(exportDirFromDialog, MAX_EXPORT_PATH_LENGTH)) {')
    expect(handler.indexOf('if (isWithinLength(exportDirFromDialog, MAX_EXPORT_PATH_LENGTH)) {'))
      .toBeLessThan(handler.indexOf('exportDir: exportDirFromDialog'))
  })

  it('the four cloud error bodies use one named ceiling', () => {
    const client = read('electron/main/mendeley.ts')
    expect(client).toContain('const MAX_CLOUD_ERROR_TEXT = 200')
    expect(client).toContain('function errorDetail(value: unknown): string')
    expect((client.match(/errorDetail\(/g) ?? [])).toHaveLength(5)
    expect(client).not.toContain('slice(0, 300)')
    expect(client).not.toContain('slice(0, 200)')
  })

  it('the three remaining derived tails go through a named door', async () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(viewer.indexOf("'[mendeley-ng] annotation page sizes:'") - 220)
    expect(block.slice(0, 400)).toContain('ignoreFailure(FAILURE.pageMeasurementOptional, e)')
    const continuous = read('src/lib/hooks/useContinuousPages.ts')
    const sizes = continuous.slice(continuous.indexOf("'[mendeley-ng] continuous page sizes:'") - 220)
    expect(sizes.slice(0, 400)).toContain('ignoreFailure(FAILURE.pageMeasurementOptional, e)')
    const batch = read('src/lib/citationCountBatch.ts')
    expect(batch).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    const before = failureCounts()[FAILURE.settledAnswerTail]?.ignored ?? 0
    const writeBatch = createCitationCountWriteBatch(async () => { throw new Error('disk is gone') }, 1)
    await writeBatch.add('doc-1', [{ count: 1, source: 'crossref', doi: '10.1/a', fetchedAt: '' }])
    expect((failureCounts()[FAILURE.settledAnswerTail]?.ignored ?? 0)).toBeGreaterThan(before)
    // A refused drain still lets the answers collected afterwards land.
    const drained: string[] = []
    let first = true
    const recovering = createCitationCountWriteBatch(async (rows) => {
      if (first) { first = false; throw new Error('disk is gone') }
      drained.push(...rows.map((r) => r.docId))
    }, 1)
    await recovering.add('a', [{ count: 1, source: 'crossref', doi: '10.1/a', fetchedAt: '' }])
    await recovering.add('b', [{ count: 1, source: 'crossref', doi: '10.1/b', fetchedAt: '' }])
    await recovering.flush()
    expect(drained).toEqual(['b'])
  })

  it('the last three washes and forced-colour presses name their ink', () => {
    const overlays = read('src/styles/overlays.css')
    expect(rule(overlays, '.col-views .ol-row:focus-within {')).toContain('--fg-dim: var(--fg)')
    expect(rule(overlays, '.col-row:focus-within {')).toContain('--star-off: var(--fg-dim)')
    expect(rule(overlays, '.col-row label:active {')).toContain('--fg-dim: var(--fg)')
    const base = read('src/styles/base.css')
    const forced = base.slice(base.indexOf('@media (forced-colors: active)'))
    expect(forced).toContain('.res-row:active,')
    expect(forced).toContain('.row:active,')
    expect(forced).toContain('outline: 1px solid GrayText')
    expect((forced.match(/border-bottom: 2px solid Highlight/g) ?? [])).toHaveLength(2)
  })
})
