/**
 * This round's surfaces: one in-flight answer per metadata key with a bounded
 * lane pool and a short LRU, the export bar's sending half finally using the
 * predicate its receiving half already owns, and the last five places where
 * an accessible name hid a whole sentence or a promised key.
 *
 * The new pure rule is driven with deferred promises so the lane bound, the
 * coalescing and the retry after a failure are answers about actual work
 * starts, not about a line existing in a file. The rest are source-level
 * wiring guards, including the exact citation-count strings that must stay on
 * the real lookup path.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createLookupFlights,
  LOOKUP_ANSWER_CACHE_LIMIT,
  LOOKUP_FLIGHT_LANES,
  lookupAnswerKey
} from '../shared/lookupFlights'
import { createProgressSender } from '../shared/progressSender'
import { RUN_PROGRESS_STEPS, runProgressShouldPublish } from '../src/lib/runProgressPush'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import type { LeaveProgress } from '../shared/types'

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

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('the metadata answer key names the document as it was read', () => {
  it('the four parts are ordered, escaped and unambiguous', () => {
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024)).toBe('["a","10.1/x","Paper A",2024]')
    expect(lookupAnswerKey('a')).toBe('["a","","",""]')
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .not.toBe(lookupAnswerKey('a', '10.1/y', 'Paper A', 2024))
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .not.toBe(lookupAnswerKey('a', '10.1/x', 'Paper B', 2024))
    // Crossref filters the title query by publication year: editing only the
    // year has to miss the answer cached under the old year.
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .not.toBe(lookupAnswerKey('a', '10.1/x', 'Paper A', 2025))
    expect(lookupAnswerKey('a', undefined, '"quoted"'))
      .not.toBe(lookupAnswerKey('a', '"', 'quoted'))
    expect(LOOKUP_FLIGHT_LANES).toBe(3)
    expect(LOOKUP_ANSWER_CACHE_LIMIT).toBe(24)
  })
})

describe('one lookup per key, three at a time', () => {
  it('a second press on the same key shares the in-flight promise', async () => {
    const flights = createLookupFlights<string>()
    const gate = deferred<string>()
    let starts = 0
    const work = () => { starts++; return gate.promise }
    const first = flights.answer('a', work)
    const second = flights.answer('a', work)
    expect(first).toBe(second)
    expect(starts).toBe(1)
    expect(flights.active()).toBe(1)
    gate.resolve('answer')
    expect(await first).toBe('answer')
    expect(await second).toBe('answer')
    expect(flights.cached('a')).toBe('answer')
    let again = 0
    expect(await flights.answer('a', () => { again++; return Promise.resolve('other') })).toBe('answer')
    expect(again).toBe(0)
    expect(flights.active()).toBe(0)
  })

  it('distinct keys wait in FIFO order and never exceed the lane bound', async () => {
    const flights = createLookupFlights<string>(2, 4)
    const gates = new Map<string, Deferred<string>>()
    const started: string[] = []
    const work = (key: string) => () => {
      started.push(key)
      const d = deferred<string>()
      gates.set(key, d)
      return d.promise
    }
    const pending = ['a', 'b', 'c', 'd', 'e'].map((k) => flights.answer(k, work(k)))
    expect(started).toEqual(['a', 'b'])
    expect(flights.active()).toBe(2)
    expect(flights.waiting()).toBe(3)
    gates.get('a')!.resolve('A')
    await pending[0]
    expect(started).toEqual(['a', 'b', 'c'])
    expect(flights.waiting()).toBe(2)
    gates.get('c')!.resolve('C')
    await pending[2]
    expect(started).toEqual(['a', 'b', 'c', 'd'])
    gates.get('b')!.resolve('B')
    gates.get('d')!.resolve('D')
    await Promise.all([pending[1], pending[3]])
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e'])
    gates.get('e')!.resolve('E')
    expect(await Promise.all(pending)).toEqual(['A', 'B', 'C', 'D', 'E'])
    expect(flights.active()).toBe(0)
    expect(flights.waiting()).toBe(0)
  })

  it('a refused lookup is not cached and the next press can retry', async () => {
    const flights = createLookupFlights<string>()
    const first = flights.answer('a', () => Promise.reject(new Error('429')))
    await expect(first).rejects.toThrow('429')
    expect(flights.cached('a')).toBeUndefined()
    expect(flights.active()).toBe(0)
    expect(await flights.answer('a', () => Promise.resolve(['ok'] as unknown as string)))
      .toEqual(['ok'])
    expect(flights.cached('a')).toEqual(['ok'])
  })

  it('a synchronous throw in the work function releases its lane', async () => {
    const flights = createLookupFlights<string>(1, 2)
    const bad = flights.answer('a', () => { throw new Error('sync') })
    await expect(bad).rejects.toThrow('sync')
    expect(flights.active()).toBe(0)
    expect(await flights.answer('b', () => Promise.resolve('B'))).toBe('B')
  })

  it('the answer cache is an LRU whose hits become most recent', async () => {
    const flights = createLookupFlights<string>(3, 2)
    for (const k of ['a', 'b']) await flights.answer(k, () => Promise.resolve(k.toUpperCase()))
    expect(flights.cached('a')).toBe('A')
    await flights.answer('c', () => Promise.resolve('C'))
    expect(flights.size()).toBe(2)
    expect(flights.cached('b')).toBeUndefined()
    expect(flights.cached('c')).toBe('C')
    const none = createLookupFlights<string>(1, 0)
    await none.answer('a', () => Promise.resolve('A'))
    expect(none.cached('a')).toBeUndefined()
    expect(none.size()).toBe(0)
  })
})

describe('the export bar sends only the beats the renderer would show', () => {
  const beat = (phase: LeaveProgress['phase'], done: number, total: number): LeaveProgress =>
    ({ phase, done, total, bytes: 0 })

  it('phase beats always pass and pdf beats use the same twenty steps', () => {
    const sender = createProgressSender<LeaveProgress>(runProgressShouldPublish)
    const sent: LeaveProgress[] = []
    const say = (p: LeaveProgress) => {
      if (p.phase === 'pdf' && !sender.shouldSend(p)) return
      if (p.phase !== 'pdf') sender.accept(p)
      sent.push(p)
    }
    say(beat('files', 0, 4))
    say(beat('files', 4, 4))
    say(beat('pdf', 0, 5000))
    for (let done = 50; done <= 5000; done += 50) say(beat('pdf', done, 5000))
    say(beat('done', 5000, 5000))
    const pdf = sent.filter((p) => p.phase === 'pdf')
    expect(RUN_PROGRESS_STEPS).toBe(20)
    expect(sent[0]?.phase).toBe('files')
    expect(sent[1]?.phase).toBe('files')
    expect(sent.at(-1)?.phase).toBe('done')
    expect(pdf.length).toBeLessThanOrEqual(RUN_PROGRESS_STEPS + 2)
    expect(pdf.length).toBeLessThan(100)
    expect(pdf.at(-1)?.done).toBe(5000)
  })

  it('a cancelled run still gets its terminal beat so the bar retires', () => {
    const sender = createProgressSender<LeaveProgress>(runProgressShouldPublish)
    sender.accept(beat('files', 0, 0))
    sender.accept(beat('pdf', 0, 5000))
    expect(runProgressShouldPublish({ done: 500, total: 5000, phase: 'pdf' }, beat('pdf', 700, 5000)))
      .toBe(false)
    const terminal = beat('done', 700, 5000)
    // The caller forces phase beats through the sender, so a done beat whose
    // count would have been dropped by the quantiser reaches the window. The
    // phase-aware predicate now says so itself instead of relying only on the
    // caller's bypass.
    expect(terminal.phase !== 'pdf').toBe(true)
    expect(runProgressShouldPublish({ done: 700, total: 5000, phase: 'pdf' }, terminal)).toBe(true)
    sender.accept(terminal)
    expect(sender.shouldSend(beat('pdf', 0, 10))).toBe(true)
    sender.reset()
    expect(sender.shouldSend(beat('pdf', 0, 0))).toBe(true)
  })
})

describe('the wiring keeps the real lookup, the leave door and the readable names', () => {
  it('meta:lookup gates only the candidate list', () => {
    const docs = read('electron/main/ipc/docs.ts')
    const module = read('shared/lookupFlights.ts')
    expect(docs).toContain("import { createLookupFlights, lookupAnswerKey } from '../../../shared/lookupFlights'")
    expect(docs).toContain('const lookupFlights = createLookupFlights<MetaCandidate[]>()')
    expect(docs).toContain('const doc = libraryDocById(docId)')
    expect(docs).toContain('const key = lookupAnswerKey(docId, documentDoi(doc)?.id, doc.title, doc.year)')
    expect(docs).toContain('const candidates = await lookupFlights.answer(key, async () => {')
    expect(docs).toContain('lookupCounts.remember(key, { docId, entries: answers })')
    expect(docs).toContain('await publishLookupCounts(lookupCounts.for(key))')
    expect(docs).toContain("candidates.find((c) => c.from === 'crossref-doi')")
    expect(docs).toContain('fetchAnonymousCitationCounts(cachedDoi, fetchedAt)')
    expect(docs).toContain('recordCitationCounts(answer.docId, answer.entries)')
    expect(docs).toContain("getWin()?.webContents.send('citationCounts:changed'")
    expect((docs.match(/safeSend\(/g) ?? [])).toHaveLength(1)
    expect(module).toContain('export const LOOKUP_FLIGHT_LANES = 3')
    expect(module).toContain('export const LOOKUP_ANSWER_CACHE_LIMIT = 24')
    expect(read('electron/main/smoke.ts')).toContain('ipcMain.removeHandler')
  })

  it('the leave sender shares the receiver predicate without eating phase beats', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain("import { runProgressShouldPublish } from '../../../src/lib/runProgressPush'")
    expect(system).toContain("import { createProgressSender } from '../../../shared/progressSender'")
    expect(system).toContain('createProgressSender<LeaveProgress>(runProgressShouldPublish)')
    expect(system).toContain("if (p.phase === 'pdf' && !leaveProgressSender.shouldSend(p)) return")
    expect(system).toContain("if (p.phase !== 'pdf') leaveProgressSender.accept(p)")
    expect(system).toContain("safeSend(() => getWin()?.webContents.send('leave:progress', p)")
    expect(system).toContain("say({ phase: 'done', done, total: safeCopies.length, bytes })")
  })

  it('the promised keys and hidden sentences are in the accessibility tree', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const app = read('src/components/LibraryList.tsx')
    const toolbar = read('src/components/Toolbar.tsx')
    const notes = read('src/components/NotesView.tsx')
    const trash = read('src/components/TrashView.tsx')
    expect(SHORTCUT_ACCESSIBLE_KEYS.find).toBe('Control+F')
    expect(SHORTCUT_ACCESSIBLE_KEYS.copyCitation).toBe('Control+Shift+C')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.find}')
    expect(app).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}')
    expect(toolbar).toContain('aria-describedby="cite-style-hint"')
    expect(toolbar).toContain('aria-describedby="scope-select-hint"')
    expect(toolbar).toContain('<span id="cite-style-hint" className="sr-only">{citeHint}</span>')
    expect(toolbar).toContain('<span id="scope-select-hint" className="sr-only">{scopeHint}</span>')
    expect(toolbar).toContain('title={citeHint}')
    expect(toolbar).toContain('title={scopeHint}')
    expect(notes).toContain('aria-describedby={textHintId}')
    expect(notes).toContain('const textHintId = useId()')
    expect(notes).toContain('aria-label={labels.openHint}')
    expect(trash).toContain('aria-describedby={metaHintId}')
    expect(trash).toContain('const metaHintId = useId()')
    expect(trash).toContain('aria-label={openHint}')
    expect(read('src/styles/statusbar.css')).toContain('clip-path: inset(50%);')
  })
})
