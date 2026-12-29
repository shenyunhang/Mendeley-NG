/**
 * A sixty-sixth pass: the last exits of six existing domains (parsed arrays,
 * EndNote escaping, the refresh collection, the settings picker, the PDF
 * protocol path and identifier entrances), plus the last lifecycle and
 * iteration arms. Pure rules and source guards: no browser, no Electron
 * window, no real library file, no real network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CLOUD_INPUT_REFUSED,
  MAX_CLOUD_BODY_ARRAY,
  MAX_EXPORT_PATH_LENGTH,
  isCloudCredentialAllowed,
  isCloudPatchAllowed
} from '../shared/ipcInputCaps'
import { MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import { parseBibtex, parseRis } from '../src/lib/importText'
import { toEndnoteXml } from '../src/lib/export'
import {
  CITATION_REFRESH_MAX_DOCUMENTS,
  citationRefreshTargets
} from '../shared/citationRefreshPlan'
import { DEFAULT_CITE_STYLE, isCiteStyle } from '../src/lib/cite'
import { canServePdf, pdfPathKey } from '../shared/pathPolicy'
import { resolveIdentifier } from '../electron/main/lookup'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const importText = () => read('src/lib/importText.ts')
const exportSrc = () => read('src/lib/export.ts')
const refresh = () => read('electron/main/citationRefresh.ts')
const settings = () => read('src/components/Settings.tsx')
const pathPolicy = () => read('shared/pathPolicy.ts')
const lookup = () => read('electron/main/lookup.ts')
const system = () => read('electron/main/ipc/system.ts')
const useLibrary = () => read('src/lib/hooks/useLibrary.ts')
const batchEdit = () => read('src/components/BatchEdit.tsx')
const auth = () => read('electron/main/auth.ts')

const many = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word}${i}`)

describe('BibTeX reads the same array ceiling as the other two importers', () => {
  it('a single record cannot hand the patch gate more authors', () => {
    const authors = many(MAX_CLOUD_BODY_ARRAY + 12, 'Doe, A').join(' and ')
    const entries = parseBibtex(`@article{key, title = {T}, author = {${authors}}}`)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.authors).toHaveLength(MAX_CLOUD_BODY_ARRAY)
    expect(entries[0]!.authors[0]!.last_name).toBeTruthy()
    expect(isCloudPatchAllowed({ type: 'generic', title: 'T', authors: entries[0]!.authors })).toBe(true)
  })

  it('a single record cannot hand the patch gate more keywords', () => {
    const keywords = many(MAX_CLOUD_BODY_ARRAY + 12, 'tag').join('; ')
    const entries = parseBibtex(`@article{key, title = {T}, keywords = {${keywords}}}`)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.keywords).toHaveLength(MAX_CLOUD_BODY_ARRAY)
    expect(isCloudPatchAllowed({ type: 'generic', title: 'T', keywords: entries[0]!.keywords })).toBe(true)
  })

  it('the gate rejects an uncapped array, so the prefix is what matters', () => {
    expect(isCloudPatchAllowed({ type: 'generic', title: 'T', authors: many(MAX_CLOUD_BODY_ARRAY + 1, 'x') })).toBe(false)
    expect(isCloudPatchAllowed({ type: 'generic', title: 'T', authors: many(MAX_CLOUD_BODY_ARRAY, 'x') })).toBe(true)
  })

  it('both new exits use the same imported constant and the RIS door is intact', () => {
    const src = importText()
    expect((src.match(/\.slice\(0, MAX_CLOUD_BODY_ARRAY\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('splitList(f.keywords, /[,;]/).slice(0, MAX_CLOUD_BODY_ARRAY)')
    expect(src).toContain('bibAuthors(f.author ?? \'\').slice(0, MAX_CLOUD_BODY_ARRAY)')
    expect(src).toContain('if (cur.authors.length < MAX_CLOUD_BODY_ARRAY) cur.authors.push(splitPersonName(v))')
  })

  it('the three importers agree on the same ceiling', () => {
    const ris = Array.from({ length: MAX_CLOUD_BODY_ARRAY + 5 }, () => 'AU  - Doe, Jane').join('\r\n')
    const entries = parseRis(`TY  - JOUR\r\nTI  - T\r\n${ris}\r\nER  -`)
    expect(entries[0]!.authors).toHaveLength(MAX_CLOUD_BODY_ARRAY)
    expect(read('src/lib/import.ts'))
      .toContain('authorNodes.length && authors.length < MAX_CLOUD_BODY_ARRAY')
  })
})

describe('EndNote XML escapes its last unescaped field', () => {
  it('a markup-bearing year does not break the record', () => {
    const doc = { id: 'd', title: 'T', type: 'generic', year: '<2020&' } as unknown as Doc
    const xml = toEndnoteXml([doc])
    expect(xml).toContain('<year>&lt;2020&amp;</year>')
    expect(xml).not.toContain('<year><2020&</year>')
    expect(xml).toContain('<title>T</title>')
  })

  it('a legal numeric year keeps the byte-identical shape', () => {
    const doc = { id: 'd', title: 'T', type: 'generic', year: 2020 } as unknown as Doc
    expect(toEndnoteXml([doc])).toContain('<dates><year>2020</year></dates>')
  })

  it('the escaping helper is used by the year and the nested URL', () => {
    const src = exportSrc()
    expect(src).toContain("d.year ? `<dates>${el('year', d.year)}</dates>` : ''")
    expect(src).toContain('<urls><related-urls><url>${esc(d.url)}</url></related-urls></urls>')
    expect(src).not.toContain('<dates><year>${d.year}</year></dates>')
  })
})

describe('the citation refresh collects no more rows than its plan asks for', () => {
  it('the plan still stops at its own ceiling', () => {
    const docs = many(CITATION_REFRESH_MAX_DOCUMENTS + 12, 'doc').map((id) => ({ id, doi: '10.1000/' + id }))
    expect(citationRefreshTargets(docs, {})).toHaveLength(CITATION_REFRESH_MAX_DOCUMENTS)
  })

  it('the collecting loop carries the same break before it returns', () => {
    const src = refresh()
    expect(src).toContain('CITATION_REFRESH_MAX_DOCUMENTS,')
    expect(src).toContain('if (out.length >= CITATION_REFRESH_MAX_DOCUMENTS) break')
    const loop = src.slice(src.indexOf('async function documentsWithDoi('), src.indexOf('function readRefreshInputs('))
    expect(loop.indexOf('if (out.length >= CITATION_REFRESH_MAX_DOCUMENTS) break'))
      .toBeLessThan(loop.indexOf('return out'))
    expect(src).toContain('documentsWithDoi(), loadCitationCounts()')
  })
})

describe('the citation-style picker reads the value its hint describes', () => {
  it('an out-of-domain config answer falls back to the default', () => {
    expect(isCiteStyle('author-year')).toBe(true)
    expect(isCiteStyle('made-up')).toBe(false)
    expect(DEFAULT_CITE_STYLE).toBe('author-year')
  })

  it('the select and the hint use the same normalisation', () => {
    const src = settings()
    expect(src).toContain('value={isCiteStyle(citeStyle) ? citeStyle : DEFAULT_CITE_STYLE}')
    expect(src).toContain('citeStyleHint(t, isCiteStyle(citeStyle) ? citeStyle : DEFAULT_CITE_STYLE)')
    expect(src).not.toContain('title={citeHint} value={citeStyle}')
  })
})

describe('the PDF protocol path bounds all three sides of canServePdf', () => {
  it('a legal absolute path is still served through the known set', () => {
    const file = '/library/paper.pdf'
    expect(canServePdf({ candidate: file, roots: [], knownSet: new Set([pdfPathKey(file, 'posix')]) }, 'posix')).toBe(true)
  })

  it('an oversized candidate is refused before it reaches resolve or fold', () => {
    const long = '/' + 'a'.repeat(MAX_EXPORT_PATH_LENGTH + 1) + '/paper.pdf'
    expect(canServePdf({ candidate: long, roots: ['/'], knownSet: new Set([pdfPathKey(long, 'posix')]) }, 'posix')).toBe(false)
  })

  it('the candidate door sits beside the root and file doors', () => {
    const src = pathPolicy()
    expect(src).toContain('!isWithinLength(candidate, MAX_EXPORT_PATH_LENGTH)')
    expect((src.match(/isWithinLength\((?:root|file), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
  })
})

describe('the last identifier and title entrances ask their own domain', () => {
  it('a title longer than the search ceiling returns without a request', async () => {
    expect(MAX_SEARCH_QUERY).toBeGreaterThan(0)
    expect(await resolveIdentifier('x'.repeat(MAX_SEARCH_QUERY + 1))).toEqual([])
  })

  it('both entrances carry their shared doors', () => {
    const src = lookup()
    expect(src).toContain('if (!bearer || !cloudId(doi)) return []')
    const catalog = src.slice(src.indexOf('async function catalogByDoi(')).slice(0, 500)
    expect(catalog).toContain('if (!bearer || !cloudId(doi)) return []')
    expect(catalog.indexOf('if (!bearer || !cloudId(doi)) return []'))
      .toBeLessThan(catalog.indexOf('const j = (await getJson('))
    expect(src).toContain('if (!v || !isWithinLength(v, MAX_SEARCH_QUERY)) return []')
    expect(src.indexOf('if (!v || !isWithinLength(v, MAX_SEARCH_QUERY)) return []'))
      .toBeLessThan(src.indexOf('return resolveDoi(doi, bearer)'))
  })
})

describe('an export plan cannot spend an unbounded ladder on one row', () => {
  it('the hop ceiling is the bounded plan length and a stale name is skipped', () => {
    const src = system()
    expect(src).toContain('limitExportPlanFiles(Array.isArray(files) ? files : [])')
    expect(src).toContain('let hops = 0')
    expect(src).toContain('while (taken.has(name.toLowerCase()) && hops++ < planFiles.length) name = nameFor(++n)')
    expect(src).toContain('if (taken.has(name.toLowerCase())) continue')
    const loop = src.slice(src.indexOf('const nextSuffix = new Map<string, number>()'), src.indexOf('return { copies, bytes, overflow: plan.overflow }'))
    expect(loop.indexOf('if (taken.has(name.toLowerCase())) continue'))
      .toBeLessThan(loop.indexOf('nextSuffix.set(folded, n)'))
  })
})

describe('the manual sync and the batch dialog gate their last tails', () => {
  it('a late manual pull cannot publish into an unmounted hook', () => {
    const src = useLibrary()
    expect(src).toContain('const startupAlive = useRef(true)')
    const sync = src.slice(src.indexOf('const sync = useCallback('), src.indexOf('const startedSync = useRef(false)'))
    expect(sync).toContain('if (startupAlive.current) {')
    expect(sync).toContain('applyPull(r, started, startedFolders)')
    expect(sync).toContain('return r')
    expect(sync.indexOf('if (startupAlive.current) {'))
      .toBeLessThan(sync.indexOf('onError({ reason: r.error, full })'))
    expect(sync).toContain('setBusy(busyCount.current > 0)')
  })

  it('the start-up gate still precedes its own applyPull', () => {
    const src = useLibrary()
    const gate = src.indexOf('if (!startupAlive.current) return')
    expect(gate).toBeGreaterThan(0)
    expect(gate).toBeLessThan(src.indexOf('applyPull(r, started, startedFolders)', gate))
  })

  it('the batch dialog closes only while it is still mounted', () => {
    const src = batchEdit()
    const run = src.slice(src.indexOf('const run = async () => {')).split('  return (')[0]!
    expect(run).toContain('if (alive.current) onClose()')
    expect(run.slice(run.indexOf('} finally {'))).not.toContain('onClose()')
  })
})

describe('the exported authorization function owns the credential door', () => {
  it('the shared helper refuses an overlong id or secret', () => {
    expect(isCloudCredentialAllowed('id', 'secret')).toBe(true)
    expect(isCloudCredentialAllowed('x'.repeat(501), 'secret')).toBe(false)
    expect(CLOUD_INPUT_REFUSED).toBe('cloud input refused')
  })

  it('the refusal is before the in-flight identity key and uses the IPC text', () => {
    const src = auth()
    const body = src.slice(src.indexOf('export async function authorize('), src.indexOf('function openAuthorizationWindow('))
    expect(body).toContain('if (!isCloudCredentialAllowed(id, secret)) return { ok: false, error: CLOUD_INPUT_REFUSED }')
    expect(body.indexOf('if (!isCloudCredentialAllowed(id, secret))'))
      .toBeLessThan(body.indexOf('const key = id +'))
    expect(body.indexOf('if (held.key !== key)'))
      .toBeLessThan(body.indexOf('const run = openAuthorizationWindow'))
  })
})
