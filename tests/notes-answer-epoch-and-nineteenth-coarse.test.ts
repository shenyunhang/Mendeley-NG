/**
 * The three surfaces this pass closed.
 *
 * - `DocumentNotes` is the one snapshot behind `text()`, the notes haystack,
 *   the export menu and the cross-document notes pane. A window-focus reload
 *   that started before a local save could answer afterwards and put the
 *   pre-write table back, so a note that was already on disk vanished from
 *   all four. A read now claims a generation; a confirmed write observes it.
 * - A second focus event while a read was in the air started another IPC
 *   round trip and made the first answer old news. One `readInFlight` rule
 *   coalesces them, and a stale failure no longer raises the retry banner.
 * - Settings and BatchEdit still used the generic 29px control geometry on
 *   touch while the switches and dismissal buttons in the same sheet were
 *   already 44px. The nineteenth coarse pass closes those.
 *
 * The epoch and the two answers are pure; the rest are behaviour tests for
 * `DocumentNotes` and source-level guards for wiring, CSS, whitelist and
 * handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { DocumentNotes } from '../src/lib/documentNotes'
import {
  createNotesAnswerEpoch,
  notesReadDecision,
  notesReadShouldStart,
  type NotesStatus
} from '../src/lib/notesAnswer'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const notesSrc = () => read('src/lib/documentNotes.ts')
const css = () => read('src/styles/first-run.css')

/** A deferred answer so completion order is decided by the test. */
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type Table = Record<string, string>
const api = (load: () => Promise<Table>, write: () => Promise<{ ok: boolean }> = async () => ({ ok: true })) => ({
  loadNotes: load,
  setNote: write
})

describe('one rule for which notes answer is current', () => {
  it('a claim, an observed write and an invalidation each move the answer on', () => {
    const epoch = createNotesAnswerEpoch()
    const first = epoch.claim()
    expect(epoch.isCurrent(first)).toBe(true)
    const second = epoch.claim()
    expect(epoch.isCurrent(first)).toBe(false)
    expect(epoch.isCurrent(second)).toBe(true)
    epoch.observe()
    expect(epoch.isCurrent(second)).toBe(false)
    const third = epoch.claim()
    expect(epoch.isCurrent(third)).toBe(true)
    epoch.invalidate()
    expect(epoch.isCurrent(third)).toBe(false)
  })

  it('the start rule coalesces an in-flight read and keeps the initial read one-shot', () => {
    const statuses: NotesStatus[] = ['idle', 'loading', 'ready', 'error']
    for (const status of statuses) {
      expect(notesReadShouldStart(true, status, true)).toBe(false)
      expect(notesReadShouldStart(true, status, false)).toBe(false)
    }
    expect(notesReadShouldStart(false, 'idle', true)).toBe(true)
    expect(notesReadShouldStart(false, 'loading', true)).toBe(false)
    expect(notesReadShouldStart(false, 'ready', true)).toBe(false)
    // The retry button is exactly a plain read from `error`.
    expect(notesReadShouldStart(false, 'error', true)).toBe(true)
    for (const status of statuses) expect(notesReadShouldStart(false, status, false)).toBe(true)
  })

  it('the decision grid keeps stale answers completely silent', () => {
    const phases = ['answer', 'failure'] as const
    for (const phase of phases) {
      for (const changed of [false, true]) {
        for (const ready of [false, true]) {
          expect(notesReadDecision(false, phase, changed, ready)).toEqual({
            applySnapshot: false, status: null, notify: false, reportFailure: false
          })
        }
      }
    }
    expect(notesReadDecision(true, 'answer', false, true)).toEqual({
      applySnapshot: false, status: null, notify: false, reportFailure: false
    })
    expect(notesReadDecision(true, 'answer', true, true)).toEqual({
      applySnapshot: true, status: null, notify: true, reportFailure: false
    })
    expect(notesReadDecision(true, 'answer', false, false)).toEqual({
      applySnapshot: false, status: 'ready', notify: true, reportFailure: false
    })
    expect(notesReadDecision(true, 'answer', true, false)).toEqual({
      applySnapshot: true, status: 'ready', notify: true, reportFailure: false
    })
    expect(notesReadDecision(true, 'failure', true, true)).toEqual({
      applySnapshot: false, status: 'error', notify: true, reportFailure: true
    })
  })

  it('the old model would have overwritten the local write and rebuilt the haystack', () => {
    // Old behaviour: every read writes the snapshot and wakes React, and a
    // failure always sets `error`, regardless of what landed in between.
    const oldRead = (changed: boolean) => ({ apply: changed, notify: true, status: 'error' })
    expect(oldRead(true).apply).toBe(true)
    expect(notesReadDecision(false, 'answer', true, true).applySnapshot).toBe(false)
    expect(notesReadDecision(false, 'failure', false, true).status).toBe(null)
  })
})

describe('a slow focus reload cannot take a saved note back', () => {
  it('a stale read that resolves after a save drops nothing and does not notify', async () => {
    const first = deferred<Table>()
    const slow = deferred<Table>()
    const loadNotes = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(slow.promise)
    const notes = new DocumentNotes(api(() => loadNotes()), vi.fn())
    const loading = notes.load()
    first.resolve({ a: '旧' })
    await loading
    const subscriber = vi.fn()
    notes.subscribe(subscriber)

    const reloading = notes.reload()
    notes.edit('a', '新笔记')
    await notes.save('a')
    const afterWrite = subscriber.mock.calls.length
    slow.resolve({ a: '外部旧值', b: '外部新增' })
    await reloading
    expect(notes.status).toBe('ready')
    expect(notes.savedNotes()).toEqual({ a: '新笔记' })
    expect(notes.text('a')).toBe('新笔记')
    // Only the write itself woke the store; no second full-library rebuild.
    expect(subscriber.mock.calls.length).toBe(afterWrite)
    // The in-flight flag is released, so the next focus picks up the disk.
    loadNotes.mockResolvedValueOnce({ a: '新笔记', b: '外部新增' })
    await notes.reload()
    expect(notes.savedNotes()).toEqual({ a: '新笔记', b: '外部新增' })
  })

  it('a stale failure raises no banner, no retry state and no rejection', async () => {
    const first = deferred<Table>()
    const slow = deferred<Table>()
    const loadNotes = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(slow.promise)
    const notes = new DocumentNotes(api(() => loadNotes()), vi.fn())
    const loading = notes.load()
    first.resolve({ a: '旧' })
    await loading
    const subscriber = vi.fn()
    notes.subscribe(subscriber)

    const reloading = notes.reload()
    notes.edit('a', '新笔记')
    await notes.save('a')
    const afterWrite = subscriber.mock.calls.length
    slow.reject(Error('读取失败'))
    await expect(reloading).resolves.toBeUndefined()
    expect(notes.status).toBe('ready')
    expect(notes.savedNotes().a).toBe('新笔记')
    expect(subscriber.mock.calls.length).toBe(afterWrite)
  })

  it('a current failure still reports the retry state', async () => {
    const first = deferred<Table>()
    const loadNotes = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(Error('读取失败'))
    const notes = new DocumentNotes(api(() => loadNotes()), vi.fn())
    const loading = notes.load()
    first.resolve({ a: '旧' })
    await loading
    await expect(notes.reload()).rejects.toThrow('读取失败')
    expect(notes.status).toBe('error')
    expect(notes.savedNotes()).toEqual({ a: '旧' })
    loadNotes.mockResolvedValueOnce({ a: '新' })
    await notes.reload()
    expect(notes.status).toBe('ready')
    expect(notes.savedNotes()).toEqual({ a: '新' })
  })

  it('two focus events while one read is in the air send one IPC round trip', async () => {
    const first = deferred<Table>()
    const slow = deferred<Table>()
    const loadNotes = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(slow.promise)
    const notes = new DocumentNotes(api(() => loadNotes()), vi.fn())
    const loading = notes.load()
    first.resolve({ a: '旧' })
    await loading

    const reloading = notes.reload()
    await notes.reload()
    void notes.load() // the one-shot init must not stack on a focus read either
    expect(loadNotes).toHaveBeenCalledTimes(2)
    slow.resolve({ a: '外部写入', b: '另一篇' })
    await reloading
    expect(notes.savedNotes()).toEqual({ a: '外部写入', b: '另一篇' })
    expect(notes.status).toBe('ready')
  })

  it('the initial read still disables editing while it is in the air', async () => {
    const gate = deferred<Table>()
    const notes = new DocumentNotes(api(() => gate.promise), vi.fn())
    const loading = notes.load()
    expect(notes.status).toBe('loading')
    notes.edit('a', '按下的字')
    expect(notes.text('a')).toBe('')
    gate.resolve({ a: '旧' })
    await loading
    expect(notes.status).toBe('ready')
    expect(notes.text('a')).toBe('旧')
  })

  it('an identical snapshot is not a new answer', async () => {
    const loadNotes = vi.fn(async () => ({ a: '旧' }))
    const notes = new DocumentNotes(api(loadNotes), vi.fn())
    await notes.load()
    const subscriber = vi.fn()
    notes.subscribe(subscriber)
    await notes.reload()
    expect(subscriber).not.toHaveBeenCalled()
    expect(notes.status).toBe('ready')
  })
})

describe('the wiring, CSS, whitelist and handoff keep the same answers', () => {
  it('the three rules are wired into the one notes store', () => {
    const src = notesSrc()
    expect(src).toContain("from './notesAnswer'")
    expect(src).toContain('createNotesAnswerEpoch()')
    expect((src.match(/notesReadShouldStart\(/g) ?? []).length).toBe(1)
    expect((src.match(/notesReadDecision\(/g) ?? []).length).toBe(2)
    expect(src).toContain('const mine = this.reads.claim()')
    expect(src).toContain('this.reads.observe()')
    expect(src).toContain('this.readInFlight = false')
    expect(src).toContain("if (decision.reportFailure) throw e")
    expect(src).toContain('sameNotes(this.saved, next)')
  })

  it('the write door, the ceiling and the draft protection stay as they were', () => {
    const src = notesSrc()
    expect(src).toContain('IPC_LOCAL_WRITE_TIMEOUT_MS')
    expect(src).toContain('IPC_STATUS_TIMEOUT_MS')
    expect(src).toContain('this.api.setNote(id, text)')
    expect(src).toContain('if (!answer.ok) throw new Error')
    expect(src).toContain('this.drafts.get(id) === draft')
    expect(src).toContain('if (this.status !== \'ready\') return')
    expect(src).toContain('async reload() {')
    expect(src).toContain('async load() {')
  })

  it('the nineteenth coarse pass grows only the touch controls', () => {
    const text = css()
    const coarse = text.slice(text.indexOf('@media (pointer: coarse)'))
    expect(coarse).toMatch(
      /\.set-row button,\s*\.about-upd button \{\s*min-height: 44px;\s*min-width: 44px;\s*\}/
    )
    expect(coarse).toMatch(
      /\.set-row select,\s*\.set-row input:not\(\[type="checkbox"\]\),\s*\.be-row select,\s*\.be-row input \{\s*min-height: 44px;\s*\}/
    )
    expect(coarse).toContain('Nineteenth pass')
    // The mouse-driven window keeps the shared geometry and row grid.
    const mouse = text.slice(0, text.indexOf('@media (pointer: coarse)'))
    expect(mouse).not.toContain('.set-row button,')
    expect(mouse).not.toContain('.be-row select,')
  })

  it('the pure module is in the Node whitelist and the handoff', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/notesAnswer.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('src/lib/notesAnswer.ts')
    expect(handoff).toContain('src/lib/documentNotes.ts')
    expect(handoff).toContain('第十九批 coarse 触控')
    expect(handoff).toContain('notesReadShouldStart')
    expect(handoff).toContain('notesReadDecision')
  })
})
