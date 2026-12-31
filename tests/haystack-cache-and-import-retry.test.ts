/**
 * A render that only rebuilds the rows it has to, and a batch that can be
 * retried without finding the files again.
 *
 * Both changes are answer-preserving: the four search tables must equal the
 * old four-memo answer byte for byte, and the import report must still name
 * the same papers in the same order. These cases hold those comparisons,
 * then pin the wiring that keeps the rules at the boundary.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  IMPORT_PDF_TOO_LARGE,
  isImportPdfSizeAllowed,
  isImportPdfTooLargeError,
  MAX_CLIPBOARD_TEXT,
  MAX_IMPORT_PDF_BYTES
} from '../shared/ipcInputCaps'
import { createHayCache } from '../src/lib/haystacks'
import { compactForComparison, foldSeparators } from '../src/lib/searchMatch'
import { scopeHay, SEARCH_SCOPES, type SearchScope } from '../src/lib/searchScope'
import {
  retryableImportPdfFiles,
  summarizeImportAnswers,
  type ImportPdfAnswer,
  type ImportPdfSource
} from '../src/lib/importPdfBatch'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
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

const docs: Doc[] = [
  {
    id: 'a',
    title: 'Fusion-Mamba  for  Cross-Modality Object Detection',
    abstract: 'A state space model for RGB-T detection.',
    authors: [{ first_name: 'Yunhang', last_name: 'Shen' }],
    source: 'CVPR',
    keywords: ['multimodal', 'detection'],
    tags: ['to-read'],
    starred: true
  },
  { id: 'b', title: '短标题', abstract: '', authors: [], citation_key: 'shen2024', doi: '10.1/x' },
  { id: 'c', title: '', type: 'journal_article', keywords: ['   spaced\twords '] }
]
const notes: Record<string, string> = { a: '读第十二页的图三', c: 'note without a title' }
const noteFor = (id: string): string | undefined => notes[id]

/** The four memos App used to hold, kept here as the reference answer. */
function reference(d: readonly Doc[], scope: SearchScope, note: (id: string) => string | undefined) {
  const haystack = new Map<string, string>()
  for (const doc of d) haystack.set(doc.id, scopeHay(doc, scope, note(doc.id)))
  const foldedHay = new Map<string, string>()
  for (const [id, h] of haystack) foldedHay.set(id, foldSeparators(h))
  const corpusWords = new Set<string>()
  for (const folded of foldedHay.values()) {
    for (const word of folded.split(' ')) if (word) corpusWords.add(word)
  }
  const compactFoldedHay = new Map<string, string>()
  for (const [id, folded] of foldedHay) compactFoldedHay.set(id, compactForComparison(folded))
  return { haystack, foldedHay, compactFoldedHay, corpusWords }
}
const sameMaps = <T>(a: Map<string, T>, b: Map<string, T>) =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)

describe('per-document hay cache', () => {
  it('matches the four old memos for every scope', () => {
    for (const scope of SEARCH_SCOPES) {
      const got = createHayCache().build(docs, scope, noteFor)
      const want = reference(docs, scope, noteFor)
      expect(sameMaps(got.haystack, want.haystack), scope).toBe(true)
      expect(sameMaps(got.foldedHay, want.foldedHay), scope).toBe(true)
      expect(sameMaps(got.compactFoldedHay, want.compactFoldedHay), scope).toBe(true)
      expect([...got.corpusWords].sort()).toEqual([...want.corpusWords].sort())
    }
  })

  it('formsFor uses exactly the three pure rules', () => {
    const cache = createHayCache()
    for (const scope of ['all', 'title', 'abstract'] as const) {
      for (const d of docs) {
        const note = noteFor(d.id)
        const forms = cache.formsFor(d, scope, note)
        const hay = scopeHay(d, scope, note)
        expect(forms.hay).toBe(hay)
        expect(forms.folded).toBe(foldSeparators(hay))
        expect(forms.compact).toBe(compactForComparison(forms.folded))
        expect(forms.words).toEqual(forms.folded.split(' ').filter(Boolean))
      }
    }
  })

  it('a second build of identical rows reuses every forms object', () => {
    const cache = createHayCache()
    cache.build(docs, 'all', noteFor)
    const before = docs.map((d) => cache.formsFor(d, 'all', noteFor(d.id)))
    cache.build(docs, 'all', noteFor)
    const after = docs.map((d) => cache.formsFor(d, 'all', noteFor(d.id)))
    expect(after.every((f, i) => f === before[i])).toBe(true)
  })

  it('does not reuse words contributed by a duplicate row after that row is removed', () => {
    const cache = createHayCache()
    const duplicate = { ...docs[0]!, title: 'retiredword' }
    const before = cache.build([duplicate, ...docs], 'title', noteFor)
    expect(before.corpusWords.has('retiredword')).toBe(true)
    expect(cache.build(docs, 'title', noteFor).corpusWords.has('retiredword')).toBe(false)
  })

  it('a single-row edit recomputes only that row', () => {
    const cache = createHayCache()
    cache.build(docs, 'all', noteFor)
    const before = docs.map((d) => cache.formsFor(d, 'all', noteFor(d.id)))
    const changed = docs.map((d, i) => (i === 1 ? { ...d, starred: true } : d))
    cache.build(changed, 'all', noteFor)
    expect(cache.formsFor(changed[0]!, 'all', noteFor('a'))).toBe(before[0])
    expect(cache.formsFor(changed[2]!, 'all', noteFor('c'))).toBe(before[2])
    expect(cache.formsFor(changed[1]!, 'all', noteFor('b'))).not.toBe(before[1])
    // A flag does not change the haystack text, only the object identity.
    expect(cache.formsFor(changed[1]!, 'all', noteFor('b')).hay).toBe(before[1]!.hay)
  })

  it('skips the full word walk on a flag edit and rechecks late notes and row order', () => {
    const cache = createHayCache()
    const first = cache.build(docs, 'all', noteFor)
    const untouched = cache.formsFor(docs[0]!, 'all', noteFor('a'))
    const words = untouched.words
    let walks = 0
    untouched.words = new Proxy(words, {
      get(target, key, receiver) {
        if (key === Symbol.iterator) walks++
        return Reflect.get(target, key, receiver)
      }
    })
    const flags = docs.map((d, i) => i === 1 ? { ...d, starred: true } : d)
    expect(cache.build(flags, 'all', noteFor)).toBe(first)
    expect(walks).toBe(0)
    const reads: string[] = []
    const changed = cache.build(flags, 'all', id => {
      reads.push(id)
      return id === 'c' ? 'newword' : noteFor(id)
    })
    expect(reads).toEqual(['a', 'b', 'c'])
    expect(changed.corpusWords.has('newword')).toBe(true)
    expect(first.corpusWords.has('newword')).toBe(false)
    expect(changed.corpusVersion).toBe(first.corpusVersion + 1)
    const reversed = cache.build([...docs].reverse(), 'all', noteFor)
    expect([...reversed.haystack.keys()]).toEqual(['c', 'b', 'a'])
    expect(reversed.corpusWords).toEqual(first.corpusWords)
  })

  it('a note or scope change still invalidates the same row', () => {
    const cache = createHayCache()
    const first = cache.formsFor(docs[0]!, 'all', notes.a)
    expect(cache.formsFor(docs[0]!, 'all', notes.a)).toBe(first)
    expect(cache.formsFor(docs[0]!, 'all', '另一条笔记')).not.toBe(first)
    expect(cache.formsFor(docs[0]!, 'title', notes.a)).not.toBe(first)
    expect(cache.formsFor(docs[0]!, 'all', undefined)).not.toBe(first)
  })

  it('App owns one cached walk instead of four string-building memos', () => {
    const app = readAppSource(read)
    expect(app).toContain('createHayCache()')
    expect(app).toContain('hayCache.build(docs, scope, (id) => noteMap[id])')
    expect(app).not.toContain('const corpusWords = useMemo(')
    expect(app).not.toContain('const compactFoldedHay = useMemo(')
    expect(read('src/lib/haystacks.ts')).toContain('new WeakMap<Doc, Cached>()')
    expect(read('tsconfig.node.json')).toContain('src/lib/haystacks.ts')
  })
})

describe('import size bounds and the honest report', () => {
  it('accepts real sizes and refuses the boundary, negatives and non-numbers', () => {
    expect(isImportPdfSizeAllowed(0)).toBe(true)
    expect(isImportPdfSizeAllowed(1024)).toBe(true)
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES)).toBe(true)
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES + 1)).toBe(false)
    expect(isImportPdfSizeAllowed(-1)).toBe(false)
    expect(isImportPdfSizeAllowed(Infinity)).toBe(false)
    expect(isImportPdfSizeAllowed('1024')).toBe(false)
    expect(isImportPdfSizeAllowed(undefined)).toBe(false)
    expect(isImportPdfSizeAllowed(100, 100)).toBe(true)
    expect(isImportPdfSizeAllowed(101, 100)).toBe(false)
  })

  it('recognises the main-process verdict through the IPC prefix', () => {
    expect(isImportPdfTooLargeError(new Error(IMPORT_PDF_TOO_LARGE))).toBe(true)
    expect(isImportPdfTooLargeError(`Error invoking remote method 'doc:importPdf': Error: ${IMPORT_PDF_TOO_LARGE}`)).toBe(true)
    expect(isImportPdfTooLargeError({ error: IMPORT_PDF_TOO_LARGE })).toBe(true)
    expect(isImportPdfTooLargeError(new Error('fetch failed'))).toBe(false)
    expect(isImportPdfTooLargeError(null)).toBe(false)
  })

  it('oversized files are reported separately from failures', () => {
    const answers: ImportPdfAnswer[] = [
      { name: 'ok.pdf', doc: { id: 'x' } },
      { name: 'huge.pdf', tooLarge: true },
      { name: 'bad.pdf', error: new Error('read failed') }
    ]
    const out = summarizeImportAnswers(answers)
    expect(out.docs.map((d) => d.id)).toEqual(['x'])
    expect(out.failed).toEqual(['bad.pdf'])
    expect(out.tooLarge).toEqual(['huge.pdf'])
    expect(String(out.firstError)).toContain('read failed')
  })

  it('the retry keeps failures and the untouched tail, but not oversized files', () => {
    const files: ImportPdfSource[] = Array.from({ length: 6 }, (_, i) => ({
      name: `p${i}.pdf`,
      readBytes: async () => new ArrayBuffer(1)
    }))
    const answers: ImportPdfAnswer[] = [
      { name: 'p0.pdf', doc: { id: 'a' } },
      { name: 'p1.pdf', error: new Error('offline') },
      { name: 'p2.pdf', tooLarge: true },
      { name: 'p3.pdf', doc: { id: 'b' } }
    ]
    expect(retryableImportPdfFiles(files, answers, 4).map((f) => f.name))
      .toEqual(['p1.pdf', 'p4.pdf', 'p5.pdf'])
    expect(retryableImportPdfFiles(files, answers.slice(0, 2), 2).map((f) => f.name))
      .toEqual(['p1.pdf', 'p2.pdf', 'p3.pdf', 'p4.pdf', 'p5.pdf'])
    const allImported = files.map((f) => ({ name: f.name, doc: { id: f.name } }))
    expect(retryableImportPdfFiles(files, allImported, files.length)).toEqual([])
  })

  it('the verdict stays at both ends of the channel', () => {
    expect(read('electron/main/ipc/docs.ts'))
      .toContain('if (!isImportPdfSizeAllowed(bytes?.byteLength)) throw new Error(IMPORT_PDF_TOO_LARGE)')
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('if (!isWithinLength(value, MAX_CLIPBOARD_TEXT)) return false')
    expect(MAX_CLIPBOARD_TEXT).toBe(64 * 1024 * 1024)
  })
})

describe('one-press retry and its wording', () => {
  it('the button and its sentence are dictionary keys in both languages', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    for (const key of [
      '{n} 个 PDF 超过 {size} MB，已跳过：{names}。',
      '有 {n} 个文件还没导入',
      '不用重新找文件，直接再试一次',
      '重试这些文件'
    ]) {
      expect(keys.has(key), key).toBe(true)
    }
    expect(en('有 {n} 个文件还没导入', { n: 3 })).toBe('3 files were not imported')
    expect(en('{n} 个 PDF 超过 {size} MB，已跳过：{names}。', {
      n: 2, size: 256, names: 'a.pdf、b.pdf'
    })).toBe('Skipped 2 PDFs larger than 256 MB: a.pdf、b.pdf.')
  })

  it('the retry row is a real control outside a running batch', () => {
    const app = read('src/components/AppHeader.tsx')
    expect(app).toContain('className="import-retry"')
    expect(app).toContain('<span role="status">{translator(\'有 {n} 个文件还没导入\'')
    expect(app).toContain('{retryImport && !importRun && (')
    expect(app).toContain('void importPdfFiles(sources)')
    const css = read('src/styles/first-run.css')
    expect(css).toContain('.import-retry {')
    expect(css).toContain('gap: 8px;')
    expect(css).toContain('.import-retry > .pane-head-btn')
  })
})
