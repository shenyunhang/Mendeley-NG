/**
 * This round closes three kinds of gap: the waits that still held a busy
 * flag with no ceiling, one start-up cloud call that was queued behind a disk
 * write it did not depend on, and two cards whose state was visible only to
 * a pointer user. Behaviour tests use the real pure modules with injected
 * clocks and apis; everything that needs a live window or Electron main
 * process is a source guard, in the style of the rest of the suite.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { runBatch } from '../src/lib/batch'
import { writeAnnotationTable } from '../src/lib/annotationWrite'
import { raceUndoStep } from '../src/lib/undoStep'
import { DocumentNotes } from '../src/lib/documentNotes'
import { createDocumentLoad } from '../src/lib/documentScope'
import {
  BATCH_ITEM_TIMEOUT_MS,
  IPC_CLOUD_ACTION_TIMEOUT_MS,
  IPC_LOCAL_WRITE_TIMEOUT_MS,
  IPC_PDF_DOWNLOAD_TIMEOUT_MS,
  UNDO_TIMEOUT_MS
} from '../src/lib/timing'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

/** A clock whose timers only fire when a test says so. */
function fakeClock() {
  let current = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => {
      cleared++
      timers.delete(handle as number)
    }
  }
  return {
    clock,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size,
    cleared: () => cleared
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('a pool worker that never answers cannot hold the batch', () => {
  it('times out one item, finishes the others and keeps the retry order', async () => {
    const fake = fakeClock()
    const progress: number[] = []
    const items = [0, 1, 2, 3]
    const result = runBatch(
      items,
      String,
      async (item) => {
        if (item === 1) await new Promise<never>(() => {})
      },
      (done, total) => progress.push(done === total ? -1 : done),
      fake.clock
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(fake.pending()).toBeGreaterThan(0)
    fake.advance(BATCH_ITEM_TIMEOUT_MS)
    const answer = await result
    expect(answer.ok).toBe(3)
    expect(answer.failed).toEqual(['1'])
    expect(answer.failedItems).toEqual([1])
    expect(progress.at(-1)).toBe(-1)
    expect(fake.pending()).toBe(0)
  })

  it('leaves a healthy batch untouched and releases every ceiling', async () => {
    const fake = fakeClock()
    const seen: number[] = []
    const answer = await runBatch(
      [1, 2, 3], String,
      async (n) => { seen.push(n) },
      () => {},
      fake.clock
    )
    expect(answer.ok).toBe(3)
    expect(answer.failed).toEqual([])
    expect(seen).toEqual([1, 2, 3])
    expect(fake.pending()).toBe(0)
    expect(fake.cleared()).toBe(3)
  })

  it('the ceiling is one named cloud-action budget, not a second literal', () => {
    expect(BATCH_ITEM_TIMEOUT_MS).toBe(IPC_CLOUD_ACTION_TIMEOUT_MS)
    expect(read('src/lib/batch.ts')).toContain('BATCH_ITEM_TIMEOUT_MS')
    expect(read('src/lib/batch.ts')).toContain('raceWithTimeout(')
  })
})

describe('the write side of the annotation table has the same shaped door', () => {
  it('a stalled local write rejects with advice that does not blame the network', async () => {
    const fake = fakeClock()
    const api = { saveAnnotations: () => new Promise<{ ok: boolean }>(() => {}) }
    const pending = writeAnnotationTable([], api, IPC_LOCAL_WRITE_TIMEOUT_MS, fake.clock)
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(IPC_LOCAL_WRITE_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('IPC 未在')
    expect(classifyActionFailure(caught)).toBe('other')
    expect(friendlyError(caught, '保存高亮失败')).toContain('稍后重试')
    expect(friendlyError(caught, '保存高亮失败')).not.toContain('检查连接')
    expect(fake.pending()).toBe(0)
  })

  it('a fast write resolves and clears its ceiling', async () => {
    const fake = fakeClock()
    const calls: number[] = []
    const api = {
      saveAnnotations: async (list: { id: string }[]) => {
        calls.push(list.length)
        return { ok: true }
      }
    }
    await writeAnnotationTable([{ id: 'a' }] as never, api as never, IPC_LOCAL_WRITE_TIMEOUT_MS, fake.clock)
    expect(calls).toEqual([1])
    expect(fake.pending()).toBe(0)
    expect(fake.cleared()).toBe(1)
  })

  it('both reader-side doors and the App delete path use the shared modules', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('(docId) => readAnnotationRowsFor(docId)')
    expect(hook).not.toContain('readAnnotationTable()')
    expect(hook).toContain('await syncAnnotations(intent)')
    expect(hook).not.toContain('window.api.saveAnnotations(')
    expect(hook).toContain('return { docId, cloud, uploaded: pushedNow }')
    // The notes pane's delete is the third door: it sends one paper's intent
    // through the main process chain head rather than writing the table.
    expect(read('src/lib/hooks/useLibraryNotes.ts')).toContain('await editAnnotations(')
    expect(readAppSource(read)).not.toContain('await writeAnnotationTable(next)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/annotationWrite.ts"')
    expect(read('tsconfig.node.json')).toContain('"src/lib/editAnnotations.ts"')
  })
})

describe('a note that never reaches disk says so and can be retried', () => {
  it('the failed draft gets its retry button and the chain is not poisoned', async () => {
    const fake = fakeClock()
    let stall = true
    let stalled = deferred<{ ok: boolean }>()
    const api = {
      loadNotes: async () => ({ a: '旧' }),
      setNote: async () => (stall ? stalled.promise : { ok: true })
    }
    const notes = new DocumentNotes(api, () => {}, fake.clock)
    await notes.load()
    notes.edit('a', '新')
    const first = notes.save('a')
    await Promise.resolve()
    await Promise.resolve()
    expect(fake.pending()).toBe(1)
    fake.advance(IPC_LOCAL_WRITE_TIMEOUT_MS)
    await first
    expect(notes.failed('a')).toBe(true)
    expect(notes.text('a')).toBe('新')
    stall = false
    notes.edit('a', '新')
    await notes.save('a')
    expect(notes.failed('a')).toBe(false)
    expect(notes.text('a')).toBe('新')
    // The abandoned promise still has a handler through Promise.race.
    stalled.resolve({ ok: true })
    expect(fake.pending()).toBe(0)
  })
})

describe('a popped undo step cannot disappear silently', () => {
  it('a stalled inverse batch rejects with the connection advice', async () => {
    const fake = fakeClock()
    const pending = raceUndoStep(() => new Promise<void>(() => {}), fake.clock)
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(UNDO_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('timeout')
    expect(classifyActionFailure(caught)).toBe('network')
    expect(friendlyError(caught, '撤销失败')).toContain('检查连接')
    expect(fake.pending()).toBe(0)
  })

  it('the hook uses the bounded wait and keeps its one error line', () => {
    const hook = read('src/lib/hooks/useUndo.ts')
    expect(hook).toContain('raceUndoStep(top.run, top.budgetMs)')
    expect(hook).toContain('onError(e)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/undoStep.ts"')
  })
})

describe('a failed document read can be named, not just emptied', () => {
  it('reports only the current generation and keeps the empty answer', async () => {
    const old = deferred<number>()
    const fresh = deferred<number>()
    const reads: string[] = []
    const rendered: string[] = []
    const failed: string[] = []
    const load = createDocumentLoad<number>(
      (docId) => {
        reads.push(docId)
        return docId === 'a' ? old.promise : fresh.promise
      },
      (state) => rendered.push(`${state.docId}:${state.value}`),
      -1,
      (docId) => failed.push(docId)
    )
    load.start('a')
    load.start('b')
    old.reject(new Error('disk'))
    await Promise.resolve()
    await Promise.resolve()
    // 'a' was superseded: no error line for a pane the reader has left.
    expect(failed).toEqual([])
    fresh.reject(new Error('disk'))
    await Promise.resolve()
    await Promise.resolve()
    expect(failed).toEqual(['b'])
    expect(rendered).toEqual(['b:-1'])
    expect(reads).toEqual(['a', 'b'])
  })

  it('the reader shows a retry line instead of pretending the paper is empty', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('loadFailed,')
    expect(viewer).toContain('retryAnnotations')
    expect(viewer).toContain('role="alert"')
    expect(viewer).toContain("t('标注没读出来')")
    expect(viewer).toContain("t('重新读取标注')")
    expect(viewer).toContain('!annsByPage.length && !loadFailed')
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('onFailure')
    expect(hook).toContain('const retryAnnotations = () => {')
    const keys = new Set(translatedKeys())
    expect(keys.has('标注没读出来')).toBe(true)
    expect(keys.has('重新读取标注')).toBe(true)
    const en = makeTranslator('en')
    expect(en('标注没读出来')).toBe('Could not read the highlights')
    expect(en('重新读取标注')).toBe('Read highlights again')
    expect(read('src/styles/pdf.css')).toContain('.ann-load-failed {')
  })
})

describe('the two floating cards put their state in the accessibility tree', () => {
  it('a filter checkbox describes itself with the count as a whole sentence', () => {
    const card = read('src/components/FilterMenu.tsx')
    expect(card).toContain('aria-describedby={countId}')
    expect(card).toContain('const countId = `filter-count-${it.key}`')
    // A plain <span> cannot be named by aria-label; the sentence is the
    // text content of the described-by element instead, and the visible
    // number stays a plain last child for the smoke run's row reader.
    expect(card).toContain('<span className="sr-only" id={countId}>{row.count}</span>')
    expect(card).toContain('<span className="dim-text" aria-hidden="true">{counts[it.key]}</span>')
    expect(card).not.toContain('aria-label={row.count}')
    expect(read('src/lib/pickerLabels.ts')).toContain("count: t('{n} 篇', { n: counts[it.key] })")
    expect(card).toContain('className="dim-text"')
    expect(new Set(translatedKeys()).has('{n} 篇')).toBe(true)
    expect(makeTranslator('en')('{n} 篇', { n: 7 })).toBe('7 papers')
  })

  it('the sort set names itself and says which row is pressed', () => {
    const card = read('src/components/SortMenu.tsx')
    expect(card).toContain('role="group" aria-labelledby="sort-card-title"')
    expect(card).toContain('<b id="sort-card-title">')
    expect(card).toContain('aria-pressed={mine}')
    expect(card).toContain('aria-hidden="true"')
    expect(card).toContain('<span className="sort-dir">{labels.dirText}</span>')
    expect(read('src/lib/pickerLabels.ts')).toContain('dirText: t(sort.dir === 1 ? up : down)')
  })
})

describe('every press that owns a gate now has a named ceiling', () => {
  it('the bin restore and both ends of a duplicate merge are bounded', () => {
    const app = readAppSource(read)
    expect(app).toContain('window.api.restoreDoc(id),\n            IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect((app.match(/IPC_CLOUD_ACTION_TIMEOUT_MS/g) ?? []).length).toBeGreaterThan(6)
    expect(app).toContain('IPC_PDF_DOWNLOAD_TIMEOUT_MS')
    expect(app).toContain('window.api.importPdf(f.name, buf, ids),')
    expect(read('src/components/DupesView.tsx')).toContain('disabled={busy !== null}')
  })

  it('the clipboard press is bounded and always releases the pane-wide gate', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('raceWithTimeout(')
    expect(notes).toContain('IPC_STATUS_TIMEOUT_MS')
    expect(notes).toContain('if (!aliveRef.current) return')
    expect(notes).toContain('if (aliveRef.current) setCopying(false)')
  })

  it('the import ceiling leaves room for the main-process upload', () => {
    expect(IPC_PDF_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(IPC_CLOUD_ACTION_TIMEOUT_MS)
    expect(UNDO_TIMEOUT_MS).toBeGreaterThan(BATCH_ITEM_TIMEOUT_MS)
    expect(IPC_LOCAL_WRITE_TIMEOUT_MS).toBeGreaterThan(0)
  })
})

describe('the start-up marks pass starts the independent hash before the write', () => {
  it('holds the answer as a value and takes it at the old wait point', () => {
    const src = read('electron/main/ipc/marks.ts')
    const sync = src.indexOf('const syncDoc = async')
    const hashStart = src.indexOf('settledWork(c.fileHash(docId))', sync)
    const listStart = src.indexOf('await c.listAnnotations(docId)', sync)
    const write = src.indexOf('await queueAnnotationsTransform(', sync)
    const take = src.indexOf('takeSettled(await hashReady)', sync)
    expect(sync).toBeGreaterThan(-1)
    expect(hashStart).toBeGreaterThan(-1)
    // The two GETs are independent; the overlap was widened from "before
    // the queued write" to "before the annotation list" so each paper pays
    // one round trip instead of two end to end.
    expect(hashStart).toBeLessThan(listStart)
    expect(listStart).toBeLessThan(write)
    expect(take).toBeGreaterThan(write)
    expect(src).not.toContain('const hash = await c.fileHash(docId)')
  })
})
