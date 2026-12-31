/**
 * This round closes the gap between the local row ceilings and the writers
 * that could cross them, takes the last three count sentences out of the
 * polite live region, cleans the reader's diagnostics off <html>, and gives
 * two reporting chains a named derived tail.
 *
 * The caps and the sample formatter are checked by value; the write doors
 * themselves are main-process chains that need a real userData directory, so
 * their wiring is checked against the exact source arms they add.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MAX_LOCAL_ANNOTATION_ROWS,
  MAX_LOCAL_NOTES_ROWS,
  MAX_LOCAL_READING_ROWS,
  MAX_REFS_CACHE_ENTRIES,
  MAX_FULLTEXT_META_ENTRIES
} from '../shared/readBudget'
import { MAX_DIALOG_TEXT, MAX_PUSH_HIGHLIGHTS } from '../shared/ipcInputCaps'
import { boundedSkipSampleName, makeSkipSample, recordSkipSample } from '../shared/skipSample'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** The slice of `src` between two anchors, so a needle cannot be satisfied
 *  by the same words in a different function of the same file. */
function around(src: string, start: string, end: string): string {
  const at = src.indexOf(start)
  expect(at, start).toBeGreaterThanOrEqual(0)
  const stop = src.indexOf(end, at + start.length)
  expect(stop, end).toBeGreaterThan(at)
  return src.slice(at, stop)
}

describe('the five local row tables share one ceiling', () => {
  it('every read ceiling is the same number, so a writer cannot disagree', () => {
    expect(MAX_LOCAL_NOTES_ROWS).toBe(20_000)
    expect(MAX_LOCAL_READING_ROWS).toBe(MAX_LOCAL_NOTES_ROWS)
    expect(MAX_LOCAL_ANNOTATION_ROWS).toBe(MAX_LOCAL_NOTES_ROWS)
    expect(MAX_REFS_CACHE_ENTRIES).toBe(MAX_FULLTEXT_META_ENTRIES)
    expect(MAX_FULLTEXT_META_ENTRIES).toBe(MAX_LOCAL_NOTES_ROWS)
  })
})

describe('the three store write doors check the ceiling they used to cross', () => {
  const store = read('electron/main/store.ts')

  it('a new note key is refused at the ceiling, before the whole-table write', () => {
    const block = around(
      store,
      'function updateNote(',
      'export async function loadReadingAsync('
    )
    expect(block).toContain('if (!tableEntryChanged(notes, docId, value || undefined)) return SKIP_JSON_WRITE')
    expect(block).toContain('if (value && !(docId in notes) && Object.keys(notes).length >= MAX_LOCAL_NOTES_ROWS)')
    expect(block.indexOf('MAX_LOCAL_NOTES_ROWS)'))
      .toBeLessThan(block.indexOf('if (value) notes[docId] = value'))
    expect(block).toContain("throw new Error('笔记条数超出上限，原文件未被替换。')")
    expect(block).toContain('updateNote(loadNotes(), docId, value)')
    expect(block).toContain('return updateNote(notes, docId, value)')
  })

  it('a new reading key is refused at the ceiling, before the write', () => {
    // 阅读位置已和笔记相邻，以下一个函数声明为界。
    const block = around(store, 'export async function setReadingAsync(', 'function annotationRowsFromRaw(')
    expect(block).toContain('if (!tableEntryChanged(reading, docId, next)) return SKIP_JSON_WRITE')
    expect(block).toContain('if (!(docId in reading) && Object.keys(reading).length >= MAX_LOCAL_READING_ROWS)')
    expect(block.indexOf('MAX_LOCAL_READING_ROWS)'))
      .toBeLessThan(block.indexOf('reading[docId] = next'))
  })

  it('the queued annotation transform applies the same raw guard as the overwrite door', () => {
    const block = around(store, 'if (!Array.isArray(next)) throw new Error', 'return changed ? next : SKIP_JSON_WRITE')
    expect(block).toContain('assertAnnotationRaw(next)')
    expect(block.indexOf('assertAnnotationRaw(next)'))
      .toBeLessThan(block.indexOf('annotationTableChanged(current, next)'))
    expect(store).toContain('assertAnnotationRaw(list)')
  })

  it('the two row ceilings are imported once from the shared read budget', () => {
    expect(store).toContain('MAX_LOCAL_NOTES_ROWS,')
    expect(store).toContain('MAX_LOCAL_READING_ROWS,')
    expect(store).toContain('MAX_LOCAL_ANNOTATION_ROWS,')
  })
})

describe('the references build counts new keys at the read-door ceiling', () => {
  const refs = read('electron/main/refsindex.ts')

  it('the counter starts from the adopted table and is checked in the pool', () => {
    expect(refs).toContain('let entryCount = Object.keys(c.entries).length')
    const block = around(refs, 'const prev = c.entries[d.id]', 'let reason: string | null = null')
    expect(block).toContain('if (prev === undefined && entryCount >= MAX_REFS_CACHE_ENTRIES)')
    expect(block).toContain('return `${d.id}: 索引条目已达上限`')
  })

  it('both entry-set arms increment only for a new id', () => {
    expect((refs.match(/if \(prev === undefined\) entryCount\+\+/g) ?? [])).toHaveLength(2)
    expect((refs.match(/bumpForEntrySet\(entrySetVersion, d\.id in c\.entries\)/g) ?? [])).toHaveLength(2)
    const empty = around(refs, '} else if (!got.found || !got.text) {', '} else if (!isWithinLength')
    expect(empty).toContain('if (prev === undefined) entryCount++')
    expect(empty).toContain('entriesVersion++')
    expect(empty).toContain('reason = `${d.id}: 未找到 References`')
  })

  it('the skipped sample still clamps the reason before it crosses IPC', () => {
    expect(refs).toContain('skipped.push(ipcErrorText(reason))')
  })
})

describe('the full-text writer stops before the meta it cannot read back', () => {
  const fulltext = read('electron/main/fulltext.ts')

  it('the count is keyed by the entry object, not recounted for every paper', () => {
    expect(fulltext).toContain('let entryCountOwner: Meta[\'entries\'] | null = null')
    expect(fulltext).toContain('if (entryCountOwner !== m.entries) {')
    expect(fulltext).toContain('entryCount = Object.keys(m.entries).length')
  })

  it('the early return precedes the corpus write and preserves the anchor', () => {
    const block = around(fulltext, '): Promise<Anchor> {', 'const next = {')
    expect(block).toContain('const isNewEntry = !(d.id in m.entries)')
    expect(block).toContain('if (isNewEntry && entryCount >= MAX_FULLTEXT_META_ENTRIES) return anchor')
    expect(block.indexOf('return anchor')).toBeLessThan(block.indexOf('await out.write('))
    expect(block).toContain('if (isNewEntry) entryCount++')
    expect(block).toContain('m.entries[d.id] = entry')
  })

  it('both build chains still call the one writer', () => {
    expect((fulltext.match(/await appendEntry\(handle/g) ?? [])).toHaveLength(2)
    expect(fulltext).toContain('MAX_FULLTEXT_META_ENTRIES,')
  })
})

describe('accumulators stop at the ceiling their pool already reads', () => {
  it('the start-up push pass copies only the rows the pool can use', () => {
    const marks = read('electron/main/ipc/marks.ts')
    const block = around(marks, 'const candidates: { id: string; pos: PdfPos[] }[] = []', 'const { merged } = mergeCloudAnnotations(')
    expect(block).toContain('if (candidates.length >= MAX_PUSH_HIGHLIGHTS) break')
    expect(block).toContain("if (!a.remoteId && !!a.pos?.length) candidates.push({ id: a.id, pos: a.pos! })")
    expect(block.indexOf('if (candidates.length >= MAX_PUSH_HIGHLIGHTS) break'))
      .toBeLessThan(block.indexOf('candidates.push('))
    expect(marks).toContain('candidates.slice(0, MAX_PUSH_HIGHLIGHTS)')
  })

  it('the leave failure sample clamps its name like the other five samples', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('recordSkipSample(failedSample, { from: boundedSkipSampleName(c.from), error: a.error }, MAX_LEAVE_FAILED_SAMPLE)')
    expect(boundedSkipSampleName('x'.repeat(4000))).toHaveLength(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(undefined)).toBe('')
    const samples = makeSkipSample<{ from: string; error: string }>()
    for (let i = 0; i < 40; i++) {
      recordSkipSample(samples, { from: boundedSkipSampleName(`/papers/${i}.pdf`), error: 'bad' }, 30)
    }
    expect(samples.rows).toHaveLength(30)
    expect(samples.total).toBe(40)
  })
})

describe('the last three head stats are visible-only', () => {
  for (const [name, needle] of [
    ['src/components/RefsView.tsx', 'className="pane-head-stat" title={headStat} role="status" aria-live="off"'],
    ['src/components/ImportView.tsx', 'className="pane-head-stat" title={headStat} role="status" aria-live="off"'],
    ['src/components/DupesView.tsx', 'className="pane-head-stat" title={headStat} role="status" aria-live="off"']
  ] as const) {
    it(`${name} keeps the sentence in title and text, out of the polite region`, () => {
      const view = read(name)
      expect(view).toContain(needle)
      expect(view).toContain('{headStat}')
    })
  }

  it('the already-quiet sibling panes are unchanged', () => {
    expect(read('src/components/NotesView.tsx')).toContain('className="pane-head-stat" title={headStat} role="status" aria-live="off"')
    expect(read('src/components/TrashView.tsx')).toContain('className="pane-head-stat" title={headStat} role="status" aria-live="off"')
    expect(read('src/components/FullTextView.tsx')).toContain('className="pane-head-stat" title={indexStat} role="status" aria-live="off"')
  })

  it('the one-shot selection status line stays announced', () => {
    expect(readAppSource(read)).toContain("<span role=\"status\">{translator('已选 {n} 条'")
    expect((readAppSource(read).match(/<div className="batch-bar" aria-live="off">/g) ?? [])).toHaveLength(5)
  })
})

describe('the reader deletes the diagnostics it wrote on <html>', () => {
  const viewer = read('src/components/PdfViewer.tsx')

  it('a stamp from an orphaned flight cannot write the old paper back', () => {
    const block = around(viewer, 'new PrefetchCache<HTMLCanvasElement>(6, (s) => {', 'd.pfWarm = s.warm.join')
    expect(block).toContain('if (!prefetchAlive.current) return')
  })

  it('the unmount cleanup deletes all five keys after clearing the cache', () => {
    const cleanup = around(viewer, 'const prefetchAlive = useRef(true)', 'const renderTo = useCallback(')
    expect(cleanup).toContain('prefetch.current.clear()')
    for (const key of ['pfSize', 'pfKeys', 'pfWarm', 'pfLast', 'renderSrc']) {
      expect(cleanup).toContain(`delete d.${key}`)
    }
  })

  it('the find layer uses the same document-element cleanup rule', () => {
    expect(read('src/lib/hooks/usePdfFind.ts')).toContain('delete d.findHits')
  })
})

describe('the two menu reporting chains name their derived tail', () => {
  const toolbar = read('src/components/Toolbar.tsx')

  it('the import-token chain keeps its reporter and adds one tail', () => {
    const block = around(toolbar, 'void userDialogAnswer(window.api.importToken())', '{ sep: true }')
    expect(block).toContain(".catch((e) => act('report', e))")
    expect(block).toContain('.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))')
  })

  it('the update chain keeps both scoped arms and adds one tail', () => {
    const block = around(toolbar, 'const installing = p.upd?.phase', '{ sep: true },')
    expect(block).toContain('if (failure) p.onErr(friendlyError(failure, what, t))')
    expect(block).toContain('if (!tokenScope.current.mayReport(from)) return')
    expect(block).toContain('.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))')
  })

  it('the failure reason comes from the one shared key set', () => {
    expect(toolbar).toContain("import { FAILURE, ignoreFailure } from '../../shared/failures'")
    expect(read('shared/failures.ts')).toContain("settledAnswerTail: 'the tail of a two-arm derived answer has no owner'")
  })
})
