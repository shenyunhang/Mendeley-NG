/**
 * This round's surfaces: a local edit whose row did not change hands back the
 * same library, a citation write batch answers with only the slots it wrote,
 * the main search box owns Escape like the three pane filters do, the scope
 * select names the label it just clipped, and a failed background index-add
 * publishes an idle terminal answer.
 *
 * The new pure rules are checked value by value against the expressions they
 * replaced. The rest are source-level wiring guards for the eight call sites,
 * the honest recorded count, the machine-readable key and the fault exit.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  filterDocumentAnswer,
  libraryDocsAnswer,
  mapDocumentAnswer,
  mapDocumentSetAnswer
} from '../shared/documentAnswers'
import { addFolderId, removeFolderId } from '../shared/folderMembership'
import { changedCitationSlots, mergeCitationCountRow, sameCitationCountEntry } from '../shared/citationCountsRow'
import { scopeOptions, scopeSelectHint } from '../src/lib/scopeOptions'
import { shouldClearPaneFilter, shouldClearSearchBox } from '../src/lib/paneFilterInput'
import { SHORTCUTS, SHORTCUT_ACCESSIBLE_KEYS, shortcutRows } from '../src/lib/shortcutHelp'
import { makeTranslator, translate } from '../src/lib/i18n'
import type { CitationCountEntry, CitationCountSource, Doc, Library } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const row = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: `Paper ${id}`, ...extra }) as Doc
const lib = (docs: Doc[]): Library => ({ docs, folders: [], syncedAt: 'T0' })
const entry = (count: number, fetchedAt = '2026-12-19T12:00:00.000Z',
  source: CitationCountSource = 'crossref'): CitationCountEntry => ({
    count, source, doi: '10.1038/nature14539', fetchedAt
  })
const slots = (...entries: CitationCountEntry[]): Map<CitationCountSource, CitationCountEntry> =>
  new Map(entries.map((e) => [e.source, e]))

describe('a local document edit answers with an identity when nothing changed', () => {
  it('a missing id and a mutator that returns the same row keep the array', () => {
    const docs = [row('a'), row('b')]
    expect(mapDocumentAnswer(docs, 'z', (x) => ({ ...x, title: 'other' }))).toBe(docs)
    expect(mapDocumentAnswer(docs, 'a', (x) => x)).toBe(docs)
  })

  it('a changed row replaces one cell and leaves order and neighbours alone', () => {
    const docs = [row('a'), row('b'), row('c')]
    const next = mapDocumentAnswer(docs, 'b', (x) => ({ ...x, localPdf: '/b.pdf' }))
    expect(next).not.toBe(docs)
    expect(next).toHaveLength(3)
    expect(next[0]).toBe(docs[0])
    expect(next[1]).not.toBe(docs[1])
    expect(next[1]?.localPdf).toBe('/b.pdf')
    expect(next[2]).toBe(docs[2])
    expect(docs[1]?.localPdf).toBeUndefined()
  })

  it('a set answer visits only the named ids and bails out on a quiet set', () => {
    const docs = [row('a'), row('b')]
    expect(mapDocumentSetAnswer(docs, new Set(), (x) => ({ ...x }))).toBe(docs)
    expect(mapDocumentSetAnswer(docs, new Set(['z']), (x) => ({ ...x }))).toBe(docs)
    expect(mapDocumentSetAnswer(docs, new Set(['a']), (x) => x)).toBe(docs)
    const next = mapDocumentSetAnswer(docs, new Set(['a', 'z']), (x) => ({ ...x, localPdf: '/a.pdf' }))
    expect(next[0]?.localPdf).toBe('/a.pdf')
    expect(next[1]).toBe(docs[1])
  })

  it('a quiet filter keeps the array and a real drop keeps the rest by identity', () => {
    const docs = [row('a'), row('b')]
    expect(filterDocumentAnswer(docs, (x) => x.id === 'z')).toBe(docs)
    const next = filterDocumentAnswer(docs, (x) => x.id === 'a')
    expect(next).not.toBe(docs)
    expect(next).toHaveLength(1)
    expect(next[0]).toBe(docs[1])
  })

  it('the library is the same object until a row really changes', () => {
    const docs = [row('a')]
    const current = lib(docs)
    expect(libraryDocsAnswer(null, (x) => x)).toBe(null)
    expect(libraryDocsAnswer(current, (x) => x)).toBe(current)
    expect(libraryDocsAnswer(current, (x) => mapDocumentAnswer(x, 'a', (d) => d))).toBe(current)
    const next = libraryDocsAnswer(current, (x) =>
      mapDocumentAnswer(x, 'a', (d) => ({ ...d, localPdf: '/a.pdf' })))
    expect(next).not.toBe(current)
    expect(next?.docs).not.toBe(docs)
    expect(next?.folders).toBe(current.folders)
    expect(next?.syncedAt).toBe('T0')
  })

  it('the folder membership rules supply the per-row identity the map needs', () => {
    const docs = [row('a', { folder_uuids: ['f'] }), row('b')]
    expect(mapDocumentSetAnswer(docs, new Set(['a']), (d) => addFolderId(d, 'f'))).toBe(docs)
    expect(mapDocumentSetAnswer(docs, new Set(['b']), (d) => removeFolderId(d, 'f'))).toBe(docs)
    const added = mapDocumentSetAnswer(docs, new Set(['b']), (d) => addFolderId(d, 'f'))
    expect(added[1]?.folder_uuids).toEqual(['f'])
    expect(added[0]).toBe(docs[0])
  })
})

describe('one per-slot rule decides the write, the push and the count', () => {
  it('a repeated answer is not news, a newer read of the same number is', () => {
    const existing = { crossref: entry(7) }
    expect(sameCitationCountEntry(existing.crossref, entry(7))).toBe(true)
    expect(changedCitationSlots(existing, slots(entry(7)))).toEqual([])
    expect(mergeCitationCountRow(existing, slots(entry(7)))).toBe(false)
    const newer = changedCitationSlots(existing, slots(entry(7, '2026-12-20T00:00:00.000Z')))
    expect(newer).toHaveLength(1)
    expect(existing.crossref?.fetchedAt).toBe('2026-12-20T00:00:00.000Z')
  })

  it('only changed slots come back, in arrival order, and the row is mutated', () => {
    const existing: Record<string, CitationCountEntry> = { crossref: entry(7) }
    const openalex = entry(11, '2026-12-20T01:00:00.000Z', 'openalex')
    const semantic = entry(13, '2026-12-20T01:00:00.000Z', 'semantic-scholar')
    const news = changedCitationSlots(existing,
      slots(entry(7), entry(8, '2026-12-20T01:00:00.000Z'), openalex, semantic))
    expect(news.map((e) => e.source)).toEqual(['crossref', 'openalex', 'semantic-scholar'])
    expect(news[0]?.count).toBe(8)
    expect(existing.crossref?.count).toBe(8)
    expect(existing.openalex).toBe(openalex)
    expect(changedCitationSlots(existing, slots(entry(8, '2026-12-20T01:00:00.000Z'), openalex, semantic))).toEqual([])
  })
})

const m = vi.hoisted(() => ({ dataDir: vi.fn() }))
vi.mock('../electron/main/store', () => ({ dataDir: m.dataDir }))

describe('the real write batch answers with only what it recorded', () => {
  let dir = ''
  let table!: typeof import('../electron/main/citationCounts')

  beforeEach(async () => {
    vi.resetModules()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-changed-slots-'))
    m.dataDir.mockReturnValue(dir)
    table = await import('../electron/main/citationCounts')
  })

  it('a repeated whole batch builds no changes and rewrites no file', async () => {
    const first = await table.recordCitationCountsBatch([
      { docId: 'a', entries: [entry(7)] },
      { docId: 'b', entries: [entry(9, '2026-12-20T01:00:00.000Z', 'openalex')] }
    ])
    expect([...first.keys()]).toEqual(['a', 'b'])
    const file = path.join(dir, 'citationCounts.json')
    const before = fs.statSync(file).mtimeMs
    const again = await table.recordCitationCountsBatch([
      { docId: 'a', entries: [entry(7)] },
      { docId: 'b', entries: [entry(9, '2026-12-20T01:00:00.000Z', 'openalex')] }
    ])
    expect(again.size).toBe(0)
    expect(fs.statSync(file).mtimeMs).toBe(before)
  })

  it('only the changed slots of a mixed batch are reported', async () => {
    await table.recordCitationCountsBatch([{ docId: 'a', entries: [entry(7), entry(9, '2026-12-20T01:00:00.000Z', 'openalex')] }])
    const mixed = await table.recordCitationCountsBatch([
      { docId: 'a', entries: [entry(7), entry(10, '2026-12-20T02:00:00.000Z', 'openalex')] },
      { docId: 'b', entries: [entry(3, '2026-12-20T02:00:00.000Z')] }
    ])
    expect([...mixed.keys()]).toEqual(['a', 'b'])
    expect(mixed.get('a')).toEqual([entry(10, '2026-12-20T02:00:00.000Z', 'openalex')])
    expect(mixed.get('b')).toEqual([entry(3, '2026-12-20T02:00:00.000Z')])
    expect(await table.loadCitationCounts()).toEqual({
      a: { crossref: entry(7), openalex: entry(10, '2026-12-20T02:00:00.000Z', 'openalex') },
      b: { crossref: entry(3, '2026-12-20T02:00:00.000Z') }
    })
  })

  it('the single-paper channel keeps its shape for an answer that is new', async () => {
    expect(await table.recordCitationCounts('a', [entry(7)])).toEqual([entry(7)])
    expect(await table.recordCitationCounts('a', [entry(7)])).toEqual([])
  })
})

describe('the write door, the push and the count use the same answers', () => {
  it('the queue head fills the recorded map instead of returning the accepted rows', () => {
    const counts = read('electron/main/citationCounts.ts')
    expect(counts).toContain("from '../../shared/citationCountsRow'")
    expect(counts).toContain('isCitationCount(e.count)')
    expect(counts).toContain('const recorded = new Map<string, CitationCountEntry[]>()')
    expect(counts).toContain('const news = changedCitationSlots(row, slots)')
    expect(counts).toContain('recorded.set(docId, news)')
    expect(counts).toContain('return changed ? c : SKIP_JSON_WRITE')
    expect(counts).toContain('return recorded')
    expect(counts).not.toContain('return new Map([...accepted]')
    const rowRule = read('shared/citationCountsRow.ts')
    expect(rowRule).toContain('export function changedCitationSlots(')
    expect(rowRule).toContain('return changedCitationSlots(row, accepted).length > 0')
  })

  it('the refresh count and its push still come off the same batch answer', () => {
    const refresh = read('electron/main/citationRefresh.ts')
    expect(refresh).toContain('const accepted = await recordCitationCountsBatch(rows)')
    expect(refresh).toContain('result.recorded += entries.length')
    expect(refresh).toContain('changes.push({ docId, entries })')
    expect(refresh).toContain('if (sink.onChanges && changes.length)')
  })

  it('the details pane keeps its single-paper push behind a non-empty answer', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('const recorded = await recordCitationCounts(answer.docId, answer.entries)')
    expect(docs).toContain('if (recorded.length)')
    expect(docs).toContain("'citationCounts:changed', { docId: answer.docId, entries: recorded }")
    expect(docs).toContain('await publishLookupCounts(lookupCounts.for(key))')
  })
})

describe('the eight local edit sites share one identity answer', () => {
  it('App uses the shared functions and no longer spreads the docs array', () => {
    const app = readAppSource(read)
    expect(app).toContain(
      "import { filterDocumentAnswer, libraryDocsAnswer, mapDocumentAnswer } from '../../../shared/documentAnswers'"
    )
    expect(app).toContain(
      "import { libraryDocsAnswer, mapDocumentSetAnswer } from '../../../shared/documentAnswers'"
    )
    expect(app).toContain("import { addFolderId, removeFolderId } from '../../../shared/folderMembership'")
    expect((app.match(/libraryDocsAnswer\(l, \(docs\) =>/g) ?? [])).toHaveLength(8)
    expect(app).not.toContain('docs: l.docs.map(')
    expect(app).not.toContain('docs: l.docs.filter(')
    expect(app).toContain('mapDocumentAnswer(docs, id, (d) => ({ ...d, ...restored }))')
    expect(app).toContain('mapDocumentSetAnswer(docs, movedSet, (d) =>')
    expect(app).toContain('filterDocumentAnswer(docs, (x) => x.id === id)')
    expect(app).toContain('const landed = new Set(g.keys())')
    expect(app).toContain('x.localPdf === p ? x : { ...x, localPdf: p }')
  })
})

describe('the main search box owns Escape and names its clipped scope', () => {
  it('the clear rule is the pane filter rule plus a non-empty box', () => {
    const press = { key: 'Escape' }
    expect(shouldClearSearchBox(press, false)).toBe(false)
    expect(shouldClearSearchBox(press, true)).toBe(true)
    expect(shouldClearPaneFilter(press)).toBe(true)
    for (const blocked of [
      { key: 'Escape', repeat: true },
      { key: 'Escape', altKey: true },
      { key: 'Escape', ctrlKey: true },
      { key: 'Escape', metaKey: true },
      { key: 'Escape', shiftKey: true },
      { key: 'Escape', isComposing: true },
      { key: 'Enter' }
    ]) {
      expect(shouldClearSearchBox(blocked, true)).toBe(false)
    }
  })

  it('the select tooltip writes out the very label the options show', () => {
    for (const language of ['zh', 'en'] as const) {
      const t = makeTranslator(language)
      for (const option of scopeOptions(t)) {
        expect(scopeSelectHint(t, option.value)).toContain(option.label)
      }
    }
    expect(scopeSelectHint(makeTranslator('zh'), 'abstract')).toContain('仅摘要')
    expect(scopeSelectHint(makeTranslator('en'), 'abstract')).toContain('Abstract only')
    expect(scopeSelectHint(makeTranslator('en'), 'abstract'))
      .toContain(translate('en', '选择这次搜索只查哪个范围'))
    expect(scopeSelectHint(makeTranslator('zh'), 'abstract')).not.toContain('undefined')
  })

  it('the box stops propagation and announces both keys it answers', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("import { scopeOptions, scopeSelectHint } from '../lib/scopeOptions'")
    expect(toolbar).toContain("import { shouldClearSearchBox } from '../lib/paneFilterInput'")
    expect(toolbar).toContain('const scopeHint = useMemo(() => scopeSelectHint(t, p.scope), [t, p.scope])')
    expect(toolbar).toContain('title={scopeHint}')
    expect(toolbar).toContain('aria-describedby="scope-select-hint"')
    expect(toolbar).toContain('<span id="scope-select-hint" className="sr-only">{scopeHint}</span>')
    expect(toolbar).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.searchBox}')
    expect(toolbar).toContain('shouldClearSearchBox(e, searching.length > 0)')
    expect(toolbar).toContain('e.stopPropagation()')
    expect(toolbar).toContain('p.onClearSearch()')
    expect(SHORTCUT_ACCESSIBLE_KEYS.searchBox).toBe('Control+F Escape')
    expect(SHORTCUT_ACCESSIBLE_KEYS.find).toBe('Control+F')
    expect(SHORTCUT_ACCESSIBLE_KEYS.paneFilter).toBe('Escape')
  })

  it('the shortcut sheet and the dictionary admit the fourth owner of Escape', () => {
    expect(SHORTCUTS.map(([, label]) => label))
      .toContain('关闭当前面板或回到列表；在筛选框或搜索框内清空输入')
    expect(translate('en', '关闭当前面板或回到列表；在筛选框或搜索框内清空输入'))
      .toBe('Close the top panel or return to the list; in a filter or search box, clear it first')
    expect(shortcutRows(makeTranslator('en')).find(([k]) => k === 'Esc')?.[1])
      .toContain('filter or search box')
  })
})

describe('a failed background add still publishes a terminal answer', () => {
  it('the catch reads the status through the async door and uses the same sink', () => {
    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain('ftStatusAsync,')
    expect(ftops).toContain(".catch(async (e) => {")
    expect(ftops).toContain("console.error('[ft] index-added failed', String(e))")
    expect(ftops).toContain('sendFtProgress(await ftStatusAnswerAsync())')
    expect(ftops).toContain('const ftStatusFlights = createIdentityAnswerFlights<FtStatus>()')
    expect((ftops.match(/ftDocs\(\)/g) ?? []).length).toBeLessThanOrEqual(4)
    expect((ftops.match(/statusAnswerAsync\(current\)/g) ?? [])).toHaveLength(1)
    expect((ftops.match(/safeSend\(/g) ?? [])).toHaveLength(2)
  })

  it('the real-window smoke checks the same fixed answers', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('a quiet edit keeps the library and a citation batch answers only its news')
    expect(smoke).toContain('quietLib === lib')
    expect(smoke).toContain('const news = changedCitationSlots(row, slots)')
    expect(smoke).toContain('shouldClearSearchBox(e, searching.length > 0)')
  })
})
