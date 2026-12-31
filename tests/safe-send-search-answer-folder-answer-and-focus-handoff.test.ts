/**
 * Four answers that had a rule in one place but not where the cost was paid.
 *
 * A long citation refresh sits inside the same `try` as the table write, so
 * a destroyed webContents could report a written batch as failed. The three
 * library-search answers were rebuilt on every call while every neighbour
 * already handed back its old answer. A folder PATCH replaced a whole row
 * array (and rewrote a twelve-megabyte library) for a no-op rename. And two
 * controls that unmount on their own press left keyboard focus on <body>.
 *
 * Pure rules with fixed inputs, plus source-string checks that only witness
 * the wiring. No Electron window and no browser.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { safeSend } from '../shared/safeSend'
import {
  computeLibrarySearch,
  type LibrarySearchInput
} from '../src/lib/librarySearch'
import { createLibrarySearchAnswerCache } from '../src/lib/librarySearchAnswer'
import { LIST_FILTERS, type ListFilter } from '../src/lib/filters'
import {
  applyFolderAnswer,
  libraryWithFolderAnswer,
  patchedFolder
} from '../shared/folderPatchAnswer'
import { nextActivePaper, paperTabFocusId, type OpenPaper } from '../src/lib/openPapers'
import { shouldHandoffFocus } from '../src/lib/focusTrap'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc, Folder, Library } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const HAYS = [
  'Attention Is All You Need 2017 Vaswani network',
  'Qwen-CUA: Scaling Verifiable Training Environments qwen cua',
  'Deep Residual Learning for Image Recognition He Zhang',
  '中文文献 标题 摘要 神经网络 模型 训练',
  'Language Models are Few-Shot Learners'
]

function makeInput(query: string): LibrarySearchInput {
  const haystack = new Map<string, string>()
  const foldedHay = new Map<string, string>()
  const compactFoldedHay = new Map<string, string>()
  const corpusWords = new Set<string>()
  const docs: Doc[] = []
  for (const [i, text] of HAYS.entries()) {
    const id = `d${i}`
    const folded = text.replace(/[-:.]/g, ' ')
    haystack.set(id, text)
    foldedHay.set(id, folded)
    compactFoldedHay.set(id, folded.toLowerCase())
    for (const word of folded.toLowerCase().split(' ')) if (word) corpusWords.add(word)
    docs.push({
      id,
      title: text,
      starred: i % 2 === 0,
      read: i % 3 === 0,
      localPdf: i % 2 === 0 ? `C:/pdf/${id}.pdf` : undefined,
      folder_uuids: i % 2 === 0 ? ['f1'] : []
    } as Doc)
  }
  return {
    docs, query, filters: [], folderIds: null,
    haystack, foldedHay, compactFoldedHay, corpusWords, metadataScope: true
  }
}

const serialise = (r: ReturnType<typeof computeLibrarySearch>) => JSON.stringify({
  matched: r.matched.map((d) => d.id),
  counts: LIST_FILTERS.map((k) => r.counts[k]),
  nearTerms: [...r.nearTerms.entries()].map(([id, terms]) => [id, terms])
})

const folder = (id: string, name: string, extra: Partial<Folder> = {}): Folder =>
  ({ id, name, ...extra })

const paper = (id: string): OpenPaper =>
  ({ id, doc: { id, title: id } as Doc, page: null, tab: 'details', preview: false })

describe('a notification cannot change the answer of a long run', () => {
  it('swallows a destroyed webContents and still reports the failure to the caller', () => {
    const send = vi.fn(() => { throw new Error('Object has been destroyed') })
    const onFailure = vi.fn()
    expect(() => safeSend(send, onFailure)).not.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'Object has been destroyed' }))
  })

  it('calls a healthy send exactly once and reports nothing', () => {
    const send = vi.fn()
    const onFailure = vi.fn()
    safeSend(send, onFailure)
    expect(send).toHaveBeenCalledTimes(1)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('both refresh channels and the two sinks inside the run use the one rule', () => {
    const ipc = read('electron/main/ipc/citationCounts.ts')
    expect(ipc).toContain("import { safeSend } from '../../../shared/safeSend'")
    expect((ipc.match(/safeSend\(/g) ?? [])).toHaveLength(2)
    const run = read('electron/main/citationRefresh.ts')
    expect(run).toContain("import { safeSend } from '../../shared/safeSend'")
    expect(run).toContain('push(() => sink.onChanges?.(changes))')
    expect(run).toContain('push(() => sink.onChange?.(docId, entries))')
    expect(run).toContain('each((s) => s.onProgress?.({')
    expect(run).toContain('activeRefresh.sinks.push(sinks)')
    const batch = run.slice(run.indexOf('const writeBatch'), run.indexOf('await parallelInOrder'))
    expect(batch.split('\n').filter((line) => line.includes('sink.onChanges')).length)
      .toBeGreaterThanOrEqual(2)
    expect(batch.split('\n').find((line) => line.includes('sink.onChanges?.(')))
      .toContain('push(')
  })
})

describe('the search answer is stable by value, not by the object that carries it', () => {
  it('matches the reference walk value by value across queries and filters', () => {
    const cache = createLibrarySearchAnswerCache()
    const filterSets: ListFilter[][] = [[], ['star'], ['star', 'unread'], ['nopdf']]
    for (const query of ['', 'network', 'qwen cua', 'qwen cud', '中文文献', 'zzzz']) {
      for (const filters of filterSets) {
        const input = { ...makeInput(query), filters }
        expect(serialise(cache.compute(input))).toBe(serialise(computeLibrarySearch(input)))
      }
    }
  })

  it('hands back the very same result when nothing about the answer changed', () => {
    const cache = createLibrarySearchAnswerCache()
    const input = makeInput('network')
    const first = cache.compute(input)
    // A new input object whose rows are the same Doc objects: the answer is
    // still the same three values, so the reference is handed straight back.
    expect(cache.compute({ ...input })).toBe(first)
  })

  it('reuses an unchanged counts object and an unchanged nearTerms Map separately', () => {
    const cache = createLibrarySearchAnswerCache()
    const a = cache.compute(makeInput('network'))
    const starred: LibrarySearchInput = { ...makeInput('network'), filters: ['star'] }
    const b = cache.compute(starred)
    expect(b.matched).not.toBe(a.matched)
    expect(b.counts).toBe(a.counts)
    expect(b.nearTerms).toBe(a.nearTerms)
    expect(cache.compute({ ...starred })).toBe(b)
  })

  it('App owns one cache and passes the one-walk input to it', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    expect(app).toContain('const searchAnswer = useMemo(() => createLibrarySearchAnswerCache(), [])')
    expect(app).toContain('searchAnswer.compute({')
    expect(read('tsconfig.node.json')).toContain('"src/lib/librarySearchAnswer.ts"')
  })
})

describe('a folder PATCH keeps the row, the array and the disk answer', () => {
  const rows = [
    folder('f1', 'Reading'),
    folder('f2', 'To read', { document_count: 12 }),
    folder('f3', 'Archive', { parent_id: 'f1' })
  ]

  it('a cloud echo of the same name is the same row and the same array', () => {
    const answer = folder('f2', 'To read', { document_count: 12 })
    expect(patchedFolder(rows[1], answer)).toBe(rows[1])
    expect(applyFolderAnswer(rows, answer)).toBe(rows)
    expect(libraryWithFolderAnswer({ docs: [], folders: rows, syncedAt: 'x' }, answer)?.folders)
      .toBe(rows)
  })

  it('a real rename replaces one row, keeps order and does not clone the others', () => {
    const next = applyFolderAnswer(rows, folder('f2', 'Reading soon'))
    expect(next).not.toBe(rows)
    expect(next.map((f) => f.name)).toEqual(['Reading', 'Reading soon', 'Archive'])
    expect(next[0]).toBe(rows[0])
    expect(next[2]).toBe(rows[2])
    const lib: Library = { docs: [], folders: rows, syncedAt: 'x' }
    const withAnswer = libraryWithFolderAnswer(lib, folder('f2', 'Reading soon'))
    expect(withAnswer).not.toBe(lib)
    expect(lib.folders).toBe(rows)
  })

  it('a late answer folds into the current row instead of rolling a field back', () => {
    const current = [rows[0]!, { ...rows[1]!, document_count: 19 }, rows[2]!]
    const answer = folder('f2', 'To read', { document_count: 12, parent_id: null })
    const next = applyFolderAnswer(current, answer)
    expect(next[1]?.document_count).toBe(12)
    expect(next[1]?.parent_id).toBe(null)
    expect(next[1]?.name).toBe('To read')
  })

  it('an id that is not in the local table is appended, not dropped', () => {
    const next = applyFolderAnswer(rows, folder('f4', 'Late answer'))
    expect(next).toHaveLength(4)
    expect(next[3]?.name).toBe('Late answer')
    expect(rows).toHaveLength(3)
    expect(libraryWithFolderAnswer(null, folder('f4', 'Late answer'))).toBe(null)
  })

  it('the main process and the renderer use the same rule', () => {
    expect(read('electron/main/ipc/docs.ts'))
      .toContain('lib.folders = applyFolderAnswer(lib.folders, f)')
    const app = readAppSource(read)
    expect(app).toContain("import { applyFolderAnswer, libraryWithFolderAnswer } from '../../../shared/folderPatchAnswer'")
    expect((app.match(/setFolders\(\(fs\) => applyFolderAnswer\(fs, f\)\)/g) ?? [])).toHaveLength(2)
    expect((app.match(/setLib\(\(l\) => libraryWithFolderAnswer\(l, f\)\)/g) ?? [])).toHaveLength(2)
  })
})

describe('a press that unmounts its own control hands focus back', () => {
  it('closing the active tab names a neighbour, closing another names the active one', () => {
    const list = [paper('a'), paper('b'), paper('c')]
    expect(paperTabFocusId(list, 'b', 'b')).toBe(nextActivePaper(list, 'b')?.id)
    expect(paperTabFocusId(list, 'a', 'b')).toBe('b')
    expect(paperTabFocusId([paper('a')], 'a', 'a')).toBe(null)
    expect(paperTabFocusId([], 'a', 'a')).toBe(null)
  })

  it('the handoff only takes focus when nobody else owns it', () => {
    expect(shouldHandoffFocus({ tagName: 'BODY' })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: false })).toBe(true)
    expect(shouldHandoffFocus({ isConnected: true, tagName: 'BUTTON' })).toBe(false)
  })

  it('the tab bar and F2 rename box both wire the handoff', () => {
    const app = readAppSource(read)
    expect(app).toContain('paperFocusAfterClose.current = paperTabFocusId(openPapers, id, selId)')
    expect(app).toContain("onClick={(e) => closePaper(p.id, e.currentTarget)}")
    expect(app).toContain("tab.querySelector<HTMLElement>('.paper-tab-label')?.focus()")
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('renameReturnId.current = f.id')
    expect(tree).toContain('shouldHandoffFocus(document.activeElement)')
    expect(tree).toContain('data-folder-id={f.id}')
    // One tree, built once: App passes it down instead of both panes rebuilding it.
    expect(tree).not.toContain('const tree = useMemo(() => buildTree(folders)')
    expect(read('src/components/LibrarySidebar.tsx')).toContain('tree={tree}')
  })
})

describe('the three clipped status strips carry their whole sentence', () => {
  it('visible text and title come from the same string', () => {
    expect(read('src/components/AddByIdView.tsx'))
      .toContain('<div className="pdf-msg" role="status" title={msg}>{msg}</div>')
    expect(read('src/components/AppHeader.tsx'))
      .toContain('<div className="pdf-msg" role="status" title={importMsg}>{importMsg}</div>')
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('const doneLine = done')
    expect(view).toContain('<div className="pdf-msg" role="status" title={doneLine}>')
    expect(view).toContain('{doneLine}')
  })

  it('the longest sentence has an English answer with its next step intact', () => {
    const en = makeTranslator('en')
    const line = en('这批查完了，还剩 {n} 条留在输入框里。先添加选中项，再点「查询」继续。', { n: 7 })
    expect(line).toContain('7')
    expect(line.length).toBeGreaterThan(20)
    expect(line).not.toBe('这批查完了，还剩 {n} 条留在输入框里。先添加选中项，再点「查询」继续。')
  })
})
