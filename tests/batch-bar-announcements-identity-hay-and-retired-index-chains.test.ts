/**
 * Fourth polish pass: behaviour checks where the fix is a pure rule or a
 * queue state machine, source checks where only a real window / Electron
 * main process can drive the wiring.
 *
 * Covered here: the five App batch bars no longer announce every increment,
 * a view-driven scope change retires the saved-search highlight, the notes
 * filter's haystack is cached by identity without changing any answer, the
 * async door for `library:sync`, the in-flight key for the PDF trust guard,
 * the epoch on the background index-added chain, and the ceiling on
 * read-modify-write chains (including the checkpoint exemption).
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { filterNoteRows, sortedNoteRows, type NoteRow } from '../src/lib/notesRows'
import { normaliseQuery } from '../src/lib/searchScope'
import { queryMatches } from '../src/lib/searchMatch'
import { SKIP_JSON_WRITE, queueJsonWrite, queueJsonTransform } from '../shared/jsonWriteQueue'
import { DEFAULT_WORK_QUEUE_LIMIT } from '../shared/workQueueCeiling'
import type { Annotation, Doc } from '../shared/types'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')
const flush = async (times = 12) => {
  for (let i = 0; i < times; i++) await Promise.resolve()
}
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const doc = (id: string, title: string, source = 'Journal'): Doc =>
  ({ id, title, source }) as Doc
const mark = (id: string, docId: string, note: string, text = ''): Annotation =>
  ({ id, docId, note, text, created: '2026-01-01T00:00:00.000Z' }) as Annotation

/** The answer the filter gave before the hay cache existed. */
function reference(
  rows: readonly NoteRow[],
  query: string,
  label: (a: Annotation) => string
): readonly NoteRow[] {
  const s = normaliseQuery(query)
  if (!s) return rows
  return rows.filter(({ a, doc: d }) => queryMatches(
    normaliseQuery([label(a), a.note ?? '', a.text ?? '', d?.title ?? '', d?.source ?? ''].join(' ')),
    s,
    true
  ))
}

describe('the cross-document notes filter keeps its identity haystack', () => {
  const anns = [
    mark('a1', 'd1', 'deep  learning', 'chapter one'),
    mark('a2', 'd1', '', 'attention is all you need'),
    mark('a3', 'd2', 'a note about graphs', ''),
    mark('a4', 'd3', '', 'nothing here')
  ]
  const byId = new Map<string, Doc>([
    ['d1', doc('d1', 'Neural Networks', 'NeurIPS')],
    ['d2', doc('d2', 'Graph Theory', 'AMS')],
    ['d3', doc('d3', 'Short Title')]
  ])
  const rows = sortedNoteRows(anns, byId, false)
  const label = (a: Annotation) => `标注 ${String(a.note ?? '').replace(/\s+/g, ' ')}`

  it('answers exactly what the uncached filter answered', () => {
    for (const q of ['', 'deep', 'neural', 'graphs', 'attention is', 'note about graphs', 'zzz']) {
      expect(filterNoteRows(rows, q, label)).toEqual(reference(rows, q, label))
    }
    // The empty query must still hand back the very same array so the
    // grouping memo below it keeps its answer.
    expect(filterNoteRows(rows, '', label)).toBe(rows)
  })

  it('builds each row hay once across deferred keystrokes', () => {
    const counted = vi.fn(label)
    const first = filterNoteRows(rows, 'neural', counted)
    const calls = counted.mock.calls.length
    expect(calls).toBe(rows.length)
    expect(filterNoteRows(rows, 'graphs', counted)).toEqual(reference(rows, 'graphs', label))
    expect(filterNoteRows(rows, 'attention', counted)).toEqual(reference(rows, 'attention', label))
    expect(counted).toHaveBeenCalledTimes(calls)
    expect(first).toEqual(reference(rows, 'neural', label))
  })

  it('invalidates when the document, the mark or the translator changes', () => {
    const counted = vi.fn(label)
    const base = filterNoteRows(rows, 'neural', counted)
    expect(base).toEqual(reference(rows, 'neural', label))
    const renamed = new Map(byId)
    renamed.set('d1', doc('d1', 'Renamed Networks', 'NeurIPS'))
    const withNewDoc = sortedNoteRows(anns, renamed, false)
    expect(filterNoteRows(withNewDoc, 'neural', counted)).toEqual([])
    expect(filterNoteRows(withNewDoc, 'renamed', counted)).toEqual(reference(withNewDoc, 'renamed', label))
    expect(counted.mock.calls.length).toBeGreaterThan(rows.length)

    const otherLabel = (a: Annotation) => `OTHER ${String(a.note ?? '')}`
    expect(filterNoteRows(rows, 'OTHER', otherLabel)).toEqual(reference(rows, 'OTHER', otherLabel))
    const replaced = [mark('a1', 'd1', 'a different note'), ...anns.slice(1)]
    const newRows = sortedNoteRows(replaced, byId, false)
    expect(filterNoteRows(newRows, 'different', label)).toEqual(reference(newRows, 'different', label))
  })
})

describe('read-modify-write chains have a ceiling', () => {
  it('refuses overflow, exempts checkpoints and retires every slot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-write-queue-'))
    const file = path.join(dir, 'table.json')
    try {
      const gates = Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT }, () => deferred<unknown>())
      const runs = gates.map((g) => queueJsonTransform(file, () => g.promise))
      const overflow = queueJsonTransform(file, () => ({ late: true }))
      await expect(overflow).rejects.toThrow('json-write-transform queue is full')
      // `queueJsonWrite` is the checkpoint / index-table door: refusing it
      // would change crash-recovery semantics, so it stays exempt.
      const checkpoint = queueJsonWrite(file, { checkpoint: true })
      expect(checkpoint).toBeInstanceOf(Promise)
      for (const g of gates) g.resolve(SKIP_JSON_WRITE)
      await Promise.allSettled(runs)
      await checkpoint
      expect(fs.existsSync(file)).toBe(true)

      // Both a successful and a failed transform must give the slot back.
      const failed = queueJsonTransform(file, () => { throw new Error('disk full') })
      await expect(failed).rejects.toThrow('disk full')
      const after = queueJsonTransform(file, () => ({ ok: true }))
      await expect(after).resolves.toBeUndefined()
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ ok: true })

      const second = Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT }, () => deferred<unknown>())
      const again = second.map((g) => queueJsonTransform(file, () => g.promise))
      await expect(queueJsonTransform(file, () => 0)).rejects.toThrow('json-write-transform queue is full')
      for (const g of second) g.resolve(SKIP_JSON_WRITE)
      await Promise.allSettled(again)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the ceiling rule is shared and the transform door owns the waiting map', () => {
    const src = read('shared/jsonWriteQueue.ts')
    expect(src).toContain('queueAtCeiling(waiting, DEFAULT_WORK_QUEUE_LIMIT)')
    expect(src).toContain("queueOverflowError('json-write-transform')")
    expect(src).toContain('const transformWaiting = new Map<string, number>()')
    expect(src).toContain('void run.then(retire, retire)')
    // 变换写现在额外传递最终文本校验，普通写仍不占变换队列名额。
    expect(src).toContain('const run = enqueue(file, transform, space, tmpSuffix, checkText)')
    expect(src).toContain('return enqueue(file, () => value, space, tmpSuffix)')
    expect(src).toContain('if (value === SKIP_JSON_WRITE) return')
    const cap = read('shared/workQueueCeiling.ts')
    expect(cap).toContain('export const DEFAULT_WORK_QUEUE_LIMIT = 24')
  })
})

describe('the five App batch bars are visible-only', () => {
  it('announces the stage once and keeps the two one-shot status lines', () => {
    const app = readAppSource(read)
    expect((app.match(/<div className="batch-bar" aria-live="off">/g) ?? [])).toHaveLength(5)
    expect(app).toContain('<span className="sr-only" role="status" aria-live="polite">{batchStage}</span>')
    expect(app).toContain('<div className="pdf-msg" aria-live="off" title={batchProgressLine}>')
    for (const line of [
      '正在导入 PDF {done} / {total}…',
      '正在下载 PDF {done} / {total}…',
      '正在按新模板改名本地 PDF {done} / {total}…',
      '正在补查被引次数 {done} / {total}…',
      '复制 PDF {done}/{total}…'
    ]) {
      const at = app.indexOf(line)
      expect(at).toBeGreaterThan(0)
      const before = app.lastIndexOf('<div className="batch-bar"', at)
      expect(app.slice(before, at)).toContain('aria-live="off"')
      expect(app.slice(before, at)).not.toContain('role="status"')
    }
    expect(app).toContain("<span role=\"status\">{translator('有 {n} 个文件还没导入'")
    expect(app).toContain("<span role=\"status\">{translator('已选 {n} 条'")
  })

  it('a view-driven scope change drops the saved-search highlight', () => {
    const app = readAppSource(read)
    const block = app.slice(app.indexOf('const selectView = useCallback('), app.indexOf('  return {\n    folderId, setFolderId'))
    expect(block).toContain("if (v.kind === 'fulltext') {")
    expect(block).toContain("setScope('body')")
    expect(block).toContain("else if (view.kind === 'fulltext') {")
    expect(block).toContain("setScope('all')")
    expect((block.match(/setActiveSearch\(null\)/g) ?? [])).toHaveLength(2)
    expect(block).toContain('}, [view.kind])')
  })
})

describe('the last cold read and the two in-flight answers', () => {
  it('a pull reads the snapshot through the async door', () => {
    const lib = read('electron/main/library.ts')
    expect(lib).toContain('readLibraryForUpdateAsync, saveConfig, saveLibraryFromSync')
    expect(lib).toContain('const prev = await readLibraryForUpdateAsync()')
    expect(lib).not.toContain('const prev = readLibraryForUpdate()')
    for (const t of ['tests/main-library.test.ts', 'tests/sync-folders.test.ts']) {
      expect(read(t)).toContain('readLibraryForUpdateAsync: async () => stub.state.library')
    }
    const store = read('electron/main/store.ts')
    expect(store).toContain('export async function readLibraryForUpdateAsync()')
  })

  it('the PDF trust guard shares one rebuild per snapshot and directory', () => {
    const src = read('electron/main/ipc/system.ts')
    const block = src.slice(src.indexOf('let pdfGuardCache: PdfGuardCache'), src.indexOf('export function registerSystemIpc'))
    expect(block).toContain('createIdentityAnswerFlights<(p: string) => boolean>()')
    expect(block).toContain('function pdfGuardPair(')
    expect(block).toContain('return pdfGuardFlights.answer(pdfGuardPair(lib, cfg.pdfDir), () => {')
    expect(block).toContain('pdfGuardCacheHit(pdfGuardCache, lib, cfg.pdfDir)')
    expect(block).toContain('pdfGuardCache = { lib, pdfDir: cfg.pdfDir, allowed }')
    expect(block).toContain('async function libraryPdfGuard(): Promise<(p: string) => boolean>')
    const flights = read('shared/pdfGuardFlights.ts')
    expect(flights).toContain('if (held && held.lib === lib) return held.promise')
    expect(flights).toContain('void promise.then(release, release)')
  })
})

describe('an explicit index command retires the background add chain', () => {
  it('the epoch is exported, bumped by every command and read at the chain head', () => {
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('export function ftCommandEpoch(): number')
    expect(fulltext).toContain('let commandEpoch = 0')
    const cancel = fulltext.slice(fulltext.indexOf('export function ftCancel()'), fulltext.indexOf('export async function ftBuild('))
    expect(cancel).toContain('commandEpoch++')
    const build = fulltext.slice(fulltext.indexOf('export async function ftBuild('), fulltext.indexOf('export async function ftBuild(') + 420)
    expect(build).toContain('commandEpoch++')
    const clear = fulltext.slice(fulltext.indexOf('export function ftClear()'), fulltext.indexOf('export function ftClear()') + 420)
    expect(clear).toContain('commandEpoch++')

    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain('ftCommandEpoch,')
    expect(ftops).toContain('const epoch = ftCommandEpoch()')
    expect(ftops).toContain('const answer = ftAddedAnswer(await statusAnswerAsync(current), localPdfTotal(current), wasVoid)')
    expect(ftops).toContain('if (ftCommandEpoch() !== epoch) {')
    expect(ftops).toContain('sendFtProgress(await ftStatusAnswerAsync())')
    expect((ftops.match(/statusAnswerAsync\(current\)/g) ?? [])).toHaveLength(1)
    expect(ftops).toContain('if (answer.shouldBuild) await startBuildAsync()')
    expect(ftops.indexOf('if (ftCommandEpoch() !== epoch)')).toBeLessThan(ftops.indexOf('ftProgressSender.accept(answer.publish)'))
  })
})
