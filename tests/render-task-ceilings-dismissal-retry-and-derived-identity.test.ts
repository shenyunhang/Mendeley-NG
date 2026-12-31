/**
 * Four surfaces this pass closed.
 *
 * - Three pdf.js promises that actually draw or open a paper had no ceiling:
 *   the loading task, the visible render and the continuous column's paint.
 *   Each one holds the only failure banner and the only busy-slot release
 *   behind it, so a worker that never answers took a path out for the session.
 * - The no-local-PDF failure line could not be dismissed and was the last
 *   press surface in that well without a 44px coarse answer area; the update
 *   error line told the reader to retry but had no button of its own.
 * - Two derived answers handed React new identities for a copy of `docs`
 *   that changed no row, forcing two O(N) walks and a whole-window repaint.
 *
 * The rules are pure; the rest are source-level guards for the wiring, the
 * compiler whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  RENDER_CANCELLED_NAME,
  boundedRenderTask,
  isRenderCancelled
} from '../src/lib/renderTaskCeiling'
import { PDF_PAGE_READ_TIMEOUT_MS } from '../src/lib/timing'
import { createHayCache, sameHayDerived, type HayDerived } from '../src/lib/haystacks'
import {
  countSavedSearches,
  createSavedCountCounter,
  type CachedCountsInput
} from '../src/lib/savedCounts'
import { updateIdleDelayMs } from '../src/lib/updateText'
import { translate } from '../src/lib/i18n'
import type { TimeoutClock } from '../shared/clocks'
import type { Doc, SavedSearch } from '../shared/types'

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

const fakeClock = () => {
  let seq = 0
  const timers = new Map<number, { fn: () => void; ms: number }>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = ++seq
      timers.set(handle, { fn, ms })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    fire: () => {
      for (const [handle, timer] of [...timers]) {
        timers.delete(handle)
        timer.fn()
      }
    },
    pending: () => [...timers.values()].map((t) => t.ms)
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type Row = {
  id: string
  title?: string
  starred?: boolean
  read?: boolean
  folder_uuids?: string[] | null
  localPdf?: boolean
}

const rows: Row[] = [
  { id: 'a', title: 'Fusion Mamba for cross modality detection', starred: true, read: true, folder_uuids: ['f1'], localPdf: true },
  { id: 'b', title: 'A state space model', starred: false, read: false, folder_uuids: ['f2'] },
  { id: 'c', title: 'Fusion Mamba revisited', starred: true, read: false, folder_uuids: ['f1'], localPdf: false },
  { id: 'd', title: '短标题', starred: false, read: true, folder_uuids: [] }
]
const searches: SavedSearch[] = [
  { id: 's1', name: 'star', query: '', starred: true, filters: ['star'] },
  { id: 's2', name: 'fusion', query: 'fusion mamba', starred: false, filters: ['unread'] },
  { id: 's3', name: 'f1', query: '', starred: false, folderId: 'f1' },
  { id: 's4', name: 'nofile', query: 'zzzz', starred: false, filters: ['nopdf'] }
] as unknown as SavedSearch[]
const testFor = (key: string) => {
  switch (key) {
    case 'star': return (d: Row) => !!d.starred
    case 'unread': return (d: Row) => !d.read
    case 'nopdf': return (d: Row) => !d.localPdf
    default: return undefined
  }
}
const subtree = new Map([['f1', ['f1', 'f1a']]])

/** The exact shape App builds: real hay answers plus the two tokens. */
function countsFor(cache: ReturnType<typeof createHayCache>, docs: Row[]): CachedCountsInput<Row> {
  const derived = cache.build(docs as unknown as Doc[], 'all', () => undefined)
  return {
    docs,
    saved: searches,
    subtree,
    testFor,
    haystack: derived.haystack,
    foldedHay: derived.foldedHay,
    corpusWords: derived.corpusWords,
    compactFoldedHay: derived.compactFoldedHay,
    corpusVersion: derived.corpusVersion,
    versionFor: (d) => cache.formsFor(d as unknown as Doc, 'all').version
  }
}

const derivedOf = (a: Map<string, string>, words: string[], version = 1): HayDerived => ({
  haystack: a,
  foldedHay: new Map([...a].map(([k, v]) => [k, v.toLowerCase()])),
  compactFoldedHay: new Map([...a].map(([k, v]) => [k, v.replaceAll(' ', '')])),
  corpusWords: new Set(words),
  corpusVersion: version
})

describe('a render task that never answers still reaches the failure path', () => {
  it('the shared ceiling is fifteen seconds and an ordinary task keeps its answer', async () => {
    expect(PDF_PAGE_READ_TIMEOUT_MS).toBe(15000)
    const clock = fakeClock()
    const answer = { page: 3 }
    expect(await boundedRenderTask({ promise: Promise.resolve(answer) }, 40, clock.clock)).toBe(answer)
    expect(clock.pending()).toEqual([])
    expect(await boundedRenderTask({ promise: Promise.resolve(answer) }, 40)).toBe(answer)
  })

  it('a stalled task answers with the neutral local error, not a network hint', async () => {
    const clock = fakeClock()
    const stalled = deferred<void>()
    const answered = boundedRenderTask({ promise: stalled.promise }, 60, clock.clock)
    expect(clock.pending()).toEqual([60])
    clock.fire()
    await expect(answered).rejects.toThrow('IPC')
    await expect(answered).rejects.toThrow(/60 ms/)
    // The classifier looks for the ASCII "timeout" marker to say "check the
    // connection". A local worker stall must not send the reader there.
    try { await answered } catch (e) {
      expect(String((e as Error).message)).not.toContain('timeout')
      expect(isRenderCancelled(e)).toBe(false)
    }
    expect(clock.pending()).toEqual([])
    // The loser of the race keeps a handler attached, so a late answer is safe.
    stalled.resolve()
    await Promise.resolve()
    const rejected = deferred<void>()
    const failed = boundedRenderTask({ promise: rejected.promise }, 60, clock.clock)
    rejected.reject(new Error('bad page'))
    await expect(failed).rejects.toThrow('bad page')
  })

  it('only a named pdf.js cancellation is swallowed', () => {
    expect(RENDER_CANCELLED_NAME).toBe('RenderingCancelledException')
    expect(isRenderCancelled({ name: RENDER_CANCELLED_NAME })).toBe(true)
    expect(isRenderCancelled(new Error('bad page'))).toBe(false)
    expect(isRenderCancelled({ name: 'IpcTimeoutError' })).toBe(false)
    for (const value of [null, undefined, 'RenderingCancelledException', 7, true]) {
      expect(isRenderCancelled(value)).toBe(false)
    }
  })

  it('all three tasks are wired and the previous read census is unchanged', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(viewer).toContain("import { boundedRenderTask, isRenderCancelled } from '../lib/renderTaskCeiling'")
    expect(hook).toContain("import { boundedRenderTask, isRenderCancelled } from '../renderTaskCeiling'")
    expect((viewer.match(/boundedRenderTask\(task\)/g) ?? [])).toHaveLength(2)
    expect((hook.match(/boundedRenderTask\(task\)/g) ?? [])).toHaveLength(1)
    expect((viewer.match(/isRenderCancelled\(e\)/g) ?? [])).toHaveLength(2)
    expect((hook.match(/isRenderCancelled\(e\)/g) ?? [])).toHaveLength(1)
    const opening = viewer.slice(viewer.indexOf('const task = pdfjs.getDocument('), viewer.indexOf('// Where the reader left off'))
    expect(opening).toContain('boundedRenderTask(task)')
    expect(opening).toContain(".then(async (p) => {")
    expect(opening).toContain('setErr(describeActionFailure(e, translatorRef.current))')
    // The four reads bounded in the previous pass are still bounded.
    expect((viewer.match(/boundedPdfPageRead\(/g) ?? [])).toHaveLength(4)
    expect((viewer.match(/getPage\(/g) ?? [])).toHaveLength(3)
    expect((hook.match(/getPage\(/g) ?? [])).toHaveLength(1)
    expect(viewer).not.toContain("name === 'RenderingCancelledException'")
    expect(hook).not.toContain("name === 'RenderingCancelledException'")
  })
})

describe('the last fault line is dismissible and the update error has a command', () => {
  it('the no-local-PDF failure is a focusable, dismissible 44px control', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const failure = (viewer.split('The download and credential-import failures')[1] ?? '').slice(0, 900)
    expect(failure).toContain('role="alert"')
    expect(failure).toContain('tabIndex={0}')
    expect(failure).toContain('aria-label={msg}')
    expect(failure).toContain('onClick={(e) => dismissMsg(e.currentTarget)}')
    expect(failure).toContain('isActivationKey(e)')
    expect(failure).toContain('e.stopPropagation()')
    // The pane is not mounted on this branch, so the caret goes to the one
    // action that is, not to paneRef.
    expect(failure).not.toContain('paneRef.current?.focus()')
    expect(viewer).toContain(".ft-empty-action:not(:disabled)")
    expect((viewer.match(/role="alert"/g) ?? [])).toHaveLength(4)
    const coarse = read('src/styles/first-run.css')
    expect(coarse).toContain('.pdf-msg[tabindex] {')
    expect(coarse.slice(coarse.indexOf('Fifteenth pass')).slice(0, 700))
      .toContain('min-height: 44px')
  })

  it('the error phase gets its own button and no retirement of its own', () => {
    const bar = read('src/components/StatusBar.tsx')
    expect(bar).toContain('onRetryUpdate?: () => void')
    expect(bar).toContain("upd?.phase === 'error' && onRetryUpdate && (")
    expect(bar).toContain('onClick={onRetryUpdate}')
    expect(bar).toContain("{t('重试')}")
    expect(bar).toContain('onClick={onRestartUpdate}')
    expect(translate('en', '重试')).toBe('Retry')
    expect(updateIdleDelayMs('error')).toBeNull()
    expect(updateIdleDelayMs('not-available')).not.toBeNull()
  })

  it('one stable guarded callback serves the status row and the settings sheet', () => {
    const app = readAppSource(read)
    expect(app).toContain('const retryUpdate = useCallback(')
    expect(app).toContain('onCheckUpdate={retryUpdate}')
    expect(app).toContain("onRetryUpdate={upd?.phase === 'error' ? retryUpdate : undefined}")
    expect((app.match(/actionGuard\.attempt\('检查更新'/g) ?? [])).toHaveLength(1)
    expect(app).toContain('onRestartUpdate={')
    expect(app).toContain('const restartUpdate = useCallback(')
  })
})

describe('derived answers keep their identity when the values did not change', () => {
  it('sameHayDerived compares three ordered maps, the word set and the token', () => {
    const a = derivedOf(new Map([['a', 'Fusion Mamba'], ['b', 'State Space']]), ['fusion', 'mamba', 'state', 'space'])
    expect(sameHayDerived(a, a)).toBe(true)
    expect(sameHayDerived(a, derivedOf(new Map([['a', 'Fusion Mamba'], ['b', 'State Space']]), ['fusion', 'mamba', 'state', 'space']))).toBe(true)
    const changed = (patch: (d: HayDerived) => void) => {
      const next = derivedOf(new Map([['a', 'Fusion Mamba'], ['b', 'State Space']]), ['fusion', 'mamba', 'state', 'space'])
      patch(next)
      return next
    }
    expect(sameHayDerived(a, changed((d) => { d.haystack.set('b', 'Changed') }))).toBe(false)
    expect(sameHayDerived(a, changed((d) => { d.foldedHay.set('a', 'changed') }))).toBe(false)
    expect(sameHayDerived(a, changed((d) => { d.compactFoldedHay.set('a', 'changed') }))).toBe(false)
    expect(sameHayDerived(a, changed((d) => { d.corpusWords.add('novel') }))).toBe(false)
    expect(sameHayDerived(a, changed((d) => { d.corpusVersion = 2 }))).toBe(false)
    // Insertion order is part of an id answer even when every value is equal.
    expect(sameHayDerived(a, derivedOf(new Map([['b', 'State Space'], ['a', 'Fusion Mamba']]), ['fusion', 'mamba', 'state', 'space']))).toBe(false)
  })

  it('a copied library or an identical replaced row hands back the same four tables', () => {
    const cache = createHayCache()
    const first = cache.build(rows as unknown as Doc[], 'all', () => undefined)
    const again = cache.build(rows as unknown as Doc[], 'all', () => undefined)
    expect(again).toBe(first)
    const copied = cache.build([...rows] as unknown as Doc[], 'all', () => undefined)
    expect(copied).toBe(first)
    const replaced = cache.build(
      rows.map((d) => d.id === 'b' ? { ...d } : d) as unknown as Doc[],
      'all', () => undefined
    )
    expect(replaced).toBe(first)
    expect(replaced.corpusVersion).toBe(first.corpusVersion)
    // The old model allocated four tables on every one of those calls.
    expect(first.haystack).not.toBe(new Map(first.haystack))
  })

  it('a new word, a changed scope or a new note still gives a fresh answer', () => {
    const cache = createHayCache()
    const first = cache.build(rows as unknown as Doc[], 'all', () => undefined)
    const withWord = cache.build(
      [...rows, { id: 'e', title: 'quokka habitats' }] as unknown as Doc[],
      'all', () => undefined
    )
    expect(withWord).not.toBe(first)
    expect(withWord.corpusVersion).toBeGreaterThan(first.corpusVersion)
    expect(withWord.corpusWords.has('quokka')).toBe(true)
    const warm = cache.build(
      [...rows, { id: 'e', title: 'quokka habitats' }] as unknown as Doc[],
      'all', () => undefined
    )
    expect(warm).toBe(withWord)
    expect(warm.corpusVersion).toBe(withWord.corpusVersion)
    const scoped = cache.build(rows as unknown as Doc[], 'body', () => undefined)
    expect(scoped).not.toBe(warm)
    const noted = cache.build(rows as unknown as Doc[], 'body', (id) => id === 'a' ? 'a note' : undefined)
    expect(noted).not.toBe(scoped)
  })

  it('saved-search badges keep the same Map until a number actually moves', () => {
    const cache = createHayCache()
    const counter = createSavedCountCounter()
    const first = counter.counts(countsFor(cache, rows))
    expect([...first].sort()).toEqual([...countSavedSearches(countsFor(cache, rows))].sort())
    expect(counter.counts(countsFor(cache, rows))).toBe(first)
    expect(counter.counts(countsFor(cache, [...rows]))).toBe(first)
    const starred = rows.map((d) => d.id === 'b' ? { ...d, starred: true } : d)
    const changed = counter.counts(countsFor(cache, starred))
    expect(changed).not.toBe(first)
    expect([...changed].sort()).toEqual([...countSavedSearches(countsFor(cache, starred))].sort())
    expect(changed.get('s1')).toBe((first.get('s1') ?? 0) + 1)
    expect(counter.counts(countsFor(cache, starred))).toBe(changed)
  })

  it('both call sites, the whitelist and the handoff name the rules', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    expect(app).toContain('hayCache.build(docs, scope, (id) => noteMap[id])')
    expect(app).toContain('savedCounter.counts({')
    expect(read('src/lib/haystacks.ts')).toContain('export function sameHayDerived(')
    expect(read('src/lib/savedCounts.ts')).toContain('sameAnswerMap(lastAnswer, next)')
    const config = JSON.parse(read('tsconfig.node.json')) as { include: string[] }
    expect(config.include).toContain('src/lib/renderTaskCeiling.ts')
    expect(config.include).toContain('src/lib/haystacks.ts')
    expect(config.include).toContain('src/lib/savedCounts.ts')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('最后三条 worker 往返')
    expect(handoff).toContain('没有本地 PDF 时的失败行可以收起')
    expect(handoff).toContain('更新失败行自带')
    expect(handoff).toContain('两次「什么都没改」的整窗重绘')
  })
})
