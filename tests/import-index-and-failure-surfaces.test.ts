/**
 * A preview-open scan, a sidebar count and a handful of failure paths that
 * used to fall through to the app-wide generic line. The pure parts are
 * checked against the old answer; the wiring parts are source-string guards
 * because these files are not mounted in the Node test runner.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  buildImportDuplicateIndex,
  foldImportTitle,
  isDuplicate,
  isDuplicateIn
} from '../src/lib/importDuplicateIndex'
import { countSavedSearches } from '../src/lib/savedCounts'
import { savedSearchMatches } from '../src/lib/savedSearch'
import { allowNearFor, compactForComparison } from '../src/lib/searchMatch'
import { normaliseQuery } from '../src/lib/searchScope'
import { AUTH_CANCELLED_MESSAGE, AUTH_TIMEOUT_MESSAGE } from '../shared/types'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc, SavedSearch } from '../shared/types'
import type { Entry } from '../src/lib/importText'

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

const app = () => readAppSource(read)
const imp = () => read('src/components/ImportView.tsx')
const dupes = () => read('src/components/DupesView.tsx')

const doc = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: '', ...extra }) as Doc

const entry = (patch: Partial<Entry> = {}): Entry =>
  ({ type: 'journal', authors: [], ...patch })

/** The rule the old `isDuplicate` implemented, kept as the oracle. */
function referenceDuplicate(e: Entry, docs: Doc[]): boolean {
  const doi = e.doi?.trim().toLowerCase()
  if (doi) return docs.some((d) => (d.identifiers?.doi ?? d.doi ?? '').toLowerCase() === doi)
  const title = foldImportTitle(e.title ?? '')
  if (!title) return false
  return docs.some((d) => foldImportTitle(d.title ?? '') === title)
}

describe('the import preview asks one lookup per entry', () => {
  const docs = [
    doc('one', { identifiers: { doi: '10.1000/ABC' }, title: 'Learning    Machines!' }),
    doc('two', { doi: '10.1000/old-style', title: 'A Paper Without Identifiers' }),
    doc('three', { title: 'Same Title' }),
    doc('four', { title: 'Same Title!' }),
    doc('five', { title: '' })
  ]
  const entries: Entry[] = [
    entry({ doi: ' 10.1000/abc ', title: 'Ignored when a DOI is present' }),
    entry({ doi: '10.1000/not-there' }),
    entry({ title: 'Learning Machines' }),
    entry({ title: 'A PAPER WITHOUT IDENTIFIERS!' }),
    entry({ title: 'Same Title' }),
    entry({ title: '!!!' }),
    entry({ title: '' }),
    entry()
  ]

  it('the index agrees with the old full-library scan for every entry', () => {
    const ix = buildImportDuplicateIndex(docs)
    for (const e of entries) {
      expect(isDuplicateIn(e, ix)).toBe(referenceDuplicate(e, docs))
      expect(isDuplicate(e, docs)).toBe(referenceDuplicate(e, docs))
    }
  })

  it('one library walk builds both sets and skips empty titles', () => {
    const ix = buildImportDuplicateIndex(docs)
    expect([...ix.doi].sort()).toEqual(['10.1000/abc', '10.1000/old-style'])
    expect(ix.title.has('learningmachines')).toBe(true)
    expect(ix.title.has('')).toBe(false)
    expect(foldImportTitle('  A_b-c  ')).toBe('abc')
  })

  it('the view memoises the index and no longer scans inside the initialiser', () => {
    const src = imp()
    expect(src).toContain('const duplicateIndex = useMemo(() => buildImportDuplicateIndex(docs), [docs])')
    expect(src).toContain('isDuplicateIn(e, duplicateIndex)')
    expect(src).not.toContain('isDuplicate(e, docs)')
    expect(src).toContain("console.warn('[mendeley-ng] createDoc:', failureDetail(e))")
  })

  it('the pure rule is in a DOM-free module so both tsconfigs can read it', () => {
    const src = read('src/lib/importDuplicateIndex.ts')
    expect(src).not.toContain('DOMParser')
    expect(src).toContain('export function isDuplicate(e: Entry, docs: Doc[])')
    expect(read('src/lib/import.ts')).toContain("export { isDuplicate } from './importDuplicateIndex'")
    expect(read('tsconfig.node.json')).toContain('"src/lib/importDuplicateIndex.ts"')
  })
})

describe('saved-search badges come from one walk over the library', () => {
  const docs = [
    doc('a', { title: 'Qwen CUA', starred: true, folder_uuids: ['f1'] }),
    doc('b', { title: 'A Paper About Qwen', starred: false, folder_uuids: ['f1', 'f2'] }),
    doc('c', { title: 'Nothing Relevant', starred: true, folder_uuids: ['f2'] }),
    doc('d', { title: 'Another Qwen Note', starred: false, folder_uuids: [] })
  ]
  const haystack = new Map(docs.map((d) => [d.id, `${d.title} ${d.id}`.toLowerCase()]))
  const foldedHay = new Map(haystack)
  const subtree = new Map([['f1', ['f1', 'f1-child']], ['f2', ['f2']]])
  const saved: SavedSearch[] = [
    { id: 's1', name: 'star', query: '', folderId: null, starred: true },
    { id: 's2', name: 'qwen', query: 'qwen', folderId: null, starred: false },
    { id: 's3', name: 'in f1', query: '', folderId: 'f1', starred: false },
    { id: 's4', name: 'nonsense', query: 'zzzz', folderId: null, starred: false },
    { id: 's5', name: 'nothing', query: '', folderId: 'missing', starred: false }
  ]
  const testFor = (k: string) => (k === 'starred' ? (d: Doc) => !!d.starred : undefined)

  /** The old shape: one `docs.filter` and one near-match gate per saved search. */
  function referenceCounts(): Map<string, number> {
    const m = new Map<string, number>()
    for (const s of saved) {
      const ids = s.folderId ? new Set(subtree.get(s.folderId) ?? [s.folderId]) : null
      const allowNear = allowNearFor(haystack.values(), normaliseQuery(s.query))
      m.set(s.id, docs.filter((d) => savedSearchMatches(
        d, s, testFor, haystack, ids, { foldedHay, allowNear }
      )).length)
    }
    return m
  }

  const counted = () => countSavedSearches({
    docs, saved, subtree, testFor, haystack, foldedHay
  })

  it('answers exactly what the old per-search scans answered', () => {
    expect([...counted()]).toEqual([...referenceCounts()])
  })

  it('keeps a zero entry for every saved search, including empty and unknown folders', () => {
    const m = counted()
    expect(m.size).toBe(saved.length)
    expect(m.get('s5')).toBe(0)
    expect(m.get('s4')).toBe(0)
    expect(m.get('s1')).toBe(2)
    expect(m.get('s3')).toBe(2)
  })

  it('the corpus-wide accelerators change no badge and need only one haystack walk', () => {
    const corpusWords = new Set(
      [...foldedHay.values()].flatMap((h) => h.split(' ')).filter(Boolean)
    )
    const compactFoldedHay = new Map(
      [...foldedHay].map(([id, h]) => [id, compactForComparison(h)])
    )
    const withAccelerators = countSavedSearches({
      docs, saved, subtree, testFor, haystack, foldedHay, corpusWords, compactFoldedHay
    })
    expect([...withAccelerators]).toEqual([...referenceCounts()])
    // The near-match gate is now derived from one walk over the haystack,
    // not one `allowNearFor(haystack.values(), …)` per saved search.
    const src = read('src/lib/savedCounts.ts')
    const gate = read('src/lib/allowNearCache.ts')
    expect(gate).toContain('for (const hay of haystack.values())')
    expect(gate).toContain('const pending = new Set(')
    expect(src).toContain('createAllowNearCache')
    expect(src).not.toContain('allowNearFor(haystack.values()')
    expect(app()).toContain('corpusWords, compactFoldedHay')
  })

  it('a saved query with no corpus word cannot near-match any paper', () => {
    const corpusWords = new Set(
      [...foldedHay.values()].flatMap((h) => h.split(' ')).filter(Boolean)
    )
    const compactFoldedHay = new Map(
      [...foldedHay].map(([id, h]) => [id, compactForComparison(h)])
    )
    expect(savedSearchMatches(docs[0]!, { query: 'qwen', starred: false }, testFor,
      haystack, null, { foldedHay, allowNear: true, corpusWords, compactFoldedHay })).toBe(true)
    expect(savedSearchMatches(docs[2]!, { query: 'zzzz', starred: false }, testFor,
      haystack, null, { foldedHay, allowNear: true, corpusWords, compactFoldedHay })).toBe(false)
  })

  it('walks docs once and never builds an intermediate filtered array', () => {
    expect(app()).toContain('savedCounter.counts({')
    expect(app()).toContain('subtree: tree.subtree')
    expect(app()).not.toMatch(/docs\.filter\(\(d\) =>\s*savedSearchMatches\(/)
    const src = read('src/lib/savedCounts.ts')
    expect(src).toContain('for (const d of input.docs)')
    expect(src).toContain('for (const r of rules)')
    expect(src).not.toContain('docs.filter(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/savedCounts.ts"')
  })

  it('the row menu uses an id map and asks for its head once', () => {
    const src = app()
    expect(src).toContain('const docsById = useMemo(() => documentIndexes.docsById(docs), [docs, documentIndexes])')
    expect(src).toContain('const d = docsById.get(id)')
    expect(src).toContain('}, [openPaper])')
    expect(src).toContain('const d = docsByIdRef.current.get(id)')
    expect(src).toContain('const menuHead = (() => {')
    expect(src).toContain('head={menuHead}')
    expect(src).not.toContain('docs.find((d) => d.id === menu.docId)')
  })
})

describe('native dialogs speak the language the reader chose', () => {
  it('the OS filter names and save title come from the renderer', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('dialogLabel(labels?.all, ')
    expect(system).toContain('dialogLabel(labels?.pdf, ')
    expect(system).toContain('dialogLabel(labels?.references, ')
    expect(system).toContain('title: dialogLabel(title, ')
    expect(system).toContain('MAX_DIALOG_LABEL')
    expect(app()).toContain("all: translator('参考文献与 PDF')")
    expect(read('src/lib/hooks/useExport.ts')).toContain("t('导出为 {kind}', { kind })")
    expect(read('src/global.d.ts')).toContain('openRefFiles: (labels?: DialogFilterLabels)')
    expect(read('electron/preload/index.ts')).toContain("ipcRenderer.invoke('dialog:openFiles', labels)")
    expect(read('shared/types.ts')).toContain('export interface DialogFilterLabels')
  })

  it('the two new sentences are real dictionary entries', () => {
    const en = makeTranslator('en')
    expect(en('参考文献与 PDF')).toBe('References and PDFs')
    expect(en('参考文献')).toBe('References')
    expect(en('导出为 {kind}', { kind: 'BibTeX' })).toBe('Export as BibTeX')
    expect(makeTranslator('zh')('导出为 {kind}', { kind: 'BibTeX' })).toBe('导出为 BibTeX')
  })
})

describe('faults outside a handler get a local, actionable surface', () => {
  it('the duplicate merge is awaited as a promise and caught in the pane', () => {
    const src = dupes()
    expect(src).toContain('onMerge: (g: DupeGroup, keeper: Doc) => Promise<void>')
    expect(src).toContain('setMergeError(null)')
    expect(src).toContain("console.warn('[mendeley-ng] merge:', failureDetail(e))")
    expect(src).toContain('text: describeActionFailure(e, t)')
    expect(src).toContain('<div className="refs-error" role="alert" title={mergeError.detail}>')
    // The error bar's dismiss label comes from the pane's one fixed
    // sentence table now, so a merge fault does not pay a dictionary
    // lookup on every render of the duplicate browser.
    expect(src).toContain('{labels.errorIgnore}')
  })

  it('the two measuring loops log a rejection and re-check cancellation', () => {
    for (const file of ['src/lib/hooks/useContinuousPages.ts', 'src/components/PdfViewer.tsx']) {
      const src = read(file)
      expect(src, file).toContain('})().catch(')
      expect(src, file).toContain('void (async () => {')
      // The lane pool asks the flag before it starts each batch, rather than
      // the old loop checking it after every awaited batch.
      expect(src, file).toContain('runBatchLanes(')
      expect(src, file).toContain('() => dead')
    }
    expect(read('src/components/PdfViewer.tsx')).toContain('if (dead) return')
  })

  it('the batch download and the import preview keep the reason in the console', () => {
    expect(app()).toContain("console.warn('[mendeley-ng] downloadPdf:', failureDetail(e))")
    expect(imp()).toContain("console.warn('[mendeley-ng] createDoc:', failureDetail(e))")
  })

  it('closing the authorization window is a shared, language-free sentinel', () => {
    expect(AUTH_CANCELLED_MESSAGE).toBe('authorization cancelled')
    expect(AUTH_CANCELLED_MESSAGE).not.toMatch(/[\u4e00-\u9fff]/)
    expect(AUTH_CANCELLED_MESSAGE).not.toBe(AUTH_TIMEOUT_MESSAGE)
    expect(read('electron/main/auth.ts')).toContain('error: AUTH_CANCELLED_MESSAGE')
    expect(app()).toContain('AUTH_CANCELLED_MESSAGE')
    expect(app()).toContain('authorizeDecision(')
    expect(app()).not.toContain('取消了授权')
  })
})
