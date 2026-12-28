/**
 * The tolerant config read is deliberately shape-tolerant, and `config:get`
 * plus `config:set` already clean it before the renderer or the disk sees it.
 * This round wires the same path and template domains into the six sibling
 * consumers that read `loadConfig()` directly: the protocol trust boundary,
 * the PDF name flights, the name matcher, the naming template producer, the
 * native dialog start paths and the four remaining config writers.
 *
 * Pure rules are exercised with fixed inputs; the wiring is checked with
 * exact source strings so a later edit cannot silently drop one door.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { canServePdf, pdfPathKey } from '../shared/pathPolicy'
import { MAX_EXPORT_PATH_LENGTH, MAX_PDF_NAME_TEMPLATE } from '../shared/ipcInputCaps'
import { DEFAULT_PDF_TEMPLATE } from '../shared/types'
import { restoreConfigAnswer } from '../shared/configRead'
import { reattachListingError } from '../shared/pdfNameListing'
import {
  createPdfNameFlights,
  matchPdfFiles,
  readPdfNames,
  readPdfNamesStrict,
  type MatchResult
} from '../electron/main/pdfindex'
import { pdfNameFor } from '../electron/main/pdfname'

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
const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  return a < 0 ? '' : src.slice(a, b < 0 ? src.length : b)
}

const LONG = 'C:\\Library\\' + 'a'.repeat(MAX_EXPORT_PATH_LENGTH)
const ROOT_DIR = 'C:\\Library\\Downloaded'
const CANDIDATE = ROOT_DIR + '\\a.pdf'

describe('both sides of the protocol path comparison read one domain', () => {
  it('serves a PDF under an ordinary root', () => {
    expect(canServePdf({ candidate: CANDIDATE, roots: [ROOT_DIR] }, 'win32')).toBe(true)
  })

  it('refuses a root longer than the configured path cap', () => {
    expect(canServePdf({ candidate: CANDIDATE, roots: [LONG] }, 'win32')).toBe(false)
    expect(canServePdf({ candidate: CANDIDATE, roots: [LONG, ROOT_DIR] }, 'win32')).toBe(true)
  })

  it('refuses an over-long registered attachment but keeps the cached key set', () => {
    const outside = 'D:\\Papers\\moved.pdf'
    expect(canServePdf({ candidate: outside, roots: [], knownFiles: [LONG] }, 'win32')).toBe(false)
    expect(canServePdf({ candidate: outside, roots: [], knownFiles: [outside] }, 'win32')).toBe(true)
    expect(canServePdf({ candidate: outside, roots: [], knownSet: new Set([pdfPathKey(outside, 'win32')]) }, 'win32')).toBe(true)
  })

  it('still ignores empty and missing roots', () => {
    expect(canServePdf({ candidate: CANDIDATE, roots: [undefined, null, ''] }, 'win32')).toBe(false)
  })
})

describe('the PDF folder answer is bounded before any filesystem work', () => {
  it('the in-flight reader is still shared for ordinary directories', async () => {
    let calls = 0
    const flights = createPdfNameFlights(async (dir: string) => {
      calls++
      return { dir }
    })
    expect(flights.pending()).toBe(0)
    const first = flights.read('/pdfs')
    const second = flights.read('/pdfs')
    expect(await first).toEqual({ dir: '/pdfs' })
    expect(await second).toEqual({ dir: '/pdfs' })
    expect(calls).toBe(1)
    expect(flights.pending()).toBe(0)
  })

  it('the tolerant reader answers an empty list for an over-long directory', async () => {
    expect(await readPdfNames(LONG)).toEqual([])
  })

  it('the strict reader answers a failure verdict, not an empty success', async () => {
    const listing = await readPdfNamesStrict(LONG)
    expect(listing.ok).toBe(false)
    expect(reattachListingError(listing)).not.toBeNull()
    expect(listing.names).toEqual([])
  })

  it('the ordinary directory keeps its success verdict', async () => {
    const listing = await readPdfNamesStrict('')
    expect(listing.ok).toBe(true)
    expect(reattachListingError(listing)).toBeNull()
  })

  it('the matcher refuses an over-long directory without touching a row', () => {
    const rows = [{ id: 'one', title: 'A real title', year: 2020, localPdf: undefined as string | undefined }]
    const answer: MatchResult = matchPdfFiles(rows, LONG, ['Author - 2020 - A real title.pdf'])
    expect(answer).toEqual({ matched: 0, total: 0, unmatchedFiles: [] })
    expect(rows[0].localPdf).toBeUndefined()
  })

  it('the matcher still attaches an ordinary directory', () => {
    const rows = [{ id: 'one', title: 'A real title', year: 2020, localPdf: undefined as string | undefined }]
    const answer = matchPdfFiles(rows, ROOT_DIR, ['Author - 2020 - A real title.pdf'])
    expect(answer.matched).toBe(1)
    expect(rows[0].localPdf).toBe(path.join(ROOT_DIR, 'Author - 2020 - A real title.pdf'))
  })
})

describe('the naming template obeys its cap at the split itself', () => {
  const doc = {
    id: 'one',
    title: 'A real title',
    year: 2020,
    authors: [{ first_name: 'Ada', last_name: 'Lovelace' }]
  }

  it('an over-long template falls back to the default template', () => {
    const long = '{title} - '.repeat(MAX_PDF_NAME_TEMPLATE)
    expect(long.length).toBeGreaterThan(MAX_PDF_NAME_TEMPLATE)
    expect(pdfNameFor(doc, undefined, long)).toBe(pdfNameFor(doc, undefined, DEFAULT_PDF_TEMPLATE))
  })

  it('a legal template keeps its segments and unknown placeholders', () => {
    expect(pdfNameFor(doc, undefined, '{notAField} - {title}')).toBe('A real title.pdf')
    expect(pdfNameFor(doc, undefined, '{authors} - {year} - {title}')).toBe('Lovelace - 2020 - A real title.pdf')
  })
})

describe('every config writer merges onto the cleaned answer', () => {
  it('restoreConfigAnswer drops an unknown key and an over-long path', () => {
    const answer = restoreConfigAnswer(
      { pdfDir: LONG, exportDir: LONG, pdfNameTemplate: '{title} - '.repeat(200), unknownKey: 'kept?' },
      { pdfDir: '/pdfs', fontSize: 15 }
    )
    expect(answer.pdfDir).toBe('/pdfs')
    expect(answer.exportDir).toBeUndefined()
    expect(answer.pdfNameTemplate).toBeUndefined()
    expect('unknownKey' in answer).toBe(false)
  })

  it('the pull watermark writer uses the cleaned base', () => {
    const library = read('electron/main/library.ts')
    expect(library).toContain("import { restoreConfigAnswer } from '../../shared/configRead'")
    expect(library).toContain('saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), lastSync:')
  })

  it('the three OS-dialog writers use the cleaned base', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('configFallback, DEFAULT_PDF_DIR, loadConfig')
    expect((system.match(/saveConfig\(\{ \.\.\.restoreConfigAnswer\(loadConfig\(\), configFallback\(\)\), /g) ?? [])).toHaveLength(3)
    expect(system).not.toContain('saveConfig({ ...loadConfig(),')
  })

  it('the two OS folder answers still obey the config cap before the write', () => {
    const system = read('electron/main/ipc/system.ts')
    expect((system.match(/isWithinLength\((?:pdfDir|dir), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
    const pickPdfDir = between(system, "ipcMain.handle('dialog:pickPdfDir'", "ipcMain.handle('dialog:pickDir'")
    expect(pickPdfDir.indexOf('if (!isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH)) return null'))
      .toBeLessThan(pickPdfDir.indexOf('saveConfig({ ...restoreConfigAnswer('))
  })
})

describe('the remaining OS dialog answers are bounded before their first copy', () => {
  it('the protocol root keeps its shape check and adds the length domain', () => {
    const main = read('electron/main/index.ts')
    expect(main).toContain('const dir = loadConfig().pdfDir')
    expect(main).toContain("return typeof dir === 'string' && isWithinLength(dir, MAX_EXPORT_PATH_LENGTH) ? dir : ''")
    expect(main).toContain('roots: [knownPdfRoot()]')
  })

  it('the three native dialog start paths read the same domain', () => {
    const system = read('electron/main/ipc/system.ts')
    expect((system.match(/isWithinLength\(cfg\.(?:pdfDir|exportDir), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(3)
    expect(system.indexOf("path.join(cfg.exportDir")).toBeGreaterThan(system.indexOf('const safeName ='))
  })

  it('the imported token path is bounded before the synchronous read', () => {
    const system = read('electron/main/ipc/system.ts')
    const handler = between(system, "ipcMain.handle('dialog:importToken'", "ipcMain.handle('auth:authorize'")
    expect(handler).toContain('const tokenPath = r.filePaths[0]')
    expect(handler).toContain('if (!isWithinLength(tokenPath, MAX_EXPORT_PATH_LENGTH)) return null')
    expect(handler).toContain('const got = importTokenFrom(tokenPath)')
    expect(handler.indexOf('if (!isWithinLength(tokenPath, MAX_EXPORT_PATH_LENGTH)) return null'))
      .toBeLessThan(handler.indexOf('const got = importTokenFrom(tokenPath)'))
  })

  it('the picked-file lanes refuse an over-long path as a skipped file', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('if (p.length > MAX_EXPORT_PATH_LENGTH) return { skipped: name }')
    expect(system.indexOf('const name = path.basename(p)'))
      .toBeLessThan(system.indexOf('if (p.length > MAX_EXPORT_PATH_LENGTH) return { skipped: name }'))
    expect((system.match(/!isWithinLength\(p, MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
  })

  it('every producer names the same path-domain rule', () => {
    const pdfindex = read('electron/main/pdfindex.ts')
    expect((pdfindex.match(/isWithinLength\(pdfDir, MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(3)
    expect(pdfindex).toContain('return pdfNameFlights.read(pdfDir)')
    expect(pdfindex).toContain('pdfNameFailure(new Error(\'pdf folder path exceeded its ceiling\'))')
    const pdfname = read('electron/main/pdfname.ts')
    expect(pdfname).toContain('const boundedTemplate = isWithinLength(template, MAX_PDF_NAME_TEMPLATE)')
    expect(pdfname).toContain('const parts = boundedTemplate')
  })
})
