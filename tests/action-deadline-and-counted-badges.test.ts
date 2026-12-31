/**
 * Two runs that hold something the reader needs: an annotation sync holds
 * the paper's write queue, a batch edit holds a modal that blocks Esc and
 * Cancel. Neither used to have a clock of its own. And the last N×S hot path
 * behind a star toggle was the saved-search badge count.
 *
 * Behaviour tests use the real pure modules with injected clocks and real
 * derived haystacks; everything that needs a live window is a source guard.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { ActionDeadlineError, createActionDeadline } from '../src/lib/actionDeadline'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { createHayCache } from '../src/lib/haystacks'
import {
  countSavedSearches,
  createSavedCountCounter,
  type CountsInput
} from '../src/lib/savedCounts'
import { makeTranslator, translate, translatedKeys } from '../src/lib/i18n'
import {
  ANNOTATION_SYNC_TIMEOUT_MS,
  BATCH_APPLY_TIMEOUT_MS,
  MANUAL_SYNC_TIMEOUT_MS
} from '../src/lib/timing'
import type { Doc, SavedSearch } from '../shared/types'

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
function fakeClock(start = 0) {
  let current = start
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    now: () => current,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size
  }
}

describe('one clock for a whole cloud run', () => {
  it('check stops starting new work once the budget is spent', () => {
    const fake = fakeClock()
    const deadline = createActionDeadline(100, { now: fake.now })
    expect(deadline.remaining()).toBe(100)
    expect(deadline.expired()).toBe(false)
    fake.advance(40)
    expect(() => deadline.check()).not.toThrow()
    expect(deadline.remaining()).toBe(60)
    fake.advance(60)
    expect(deadline.expired()).toBe(true)
    expect(() => deadline.check()).toThrow(ActionDeadlineError)
  })

  it('race gives each step only the budget the run has left', async () => {
    const fake = fakeClock()
    let ceiling = 0
    const clock: TimeoutClock = {
      set: (fn, ms) => { ceiling = ms; return fake.clock.set(fn, ms) },
      clear: fake.clock.clear
    }
    const deadline = createActionDeadline(100, { now: fake.now, clock })
    fake.advance(30)
    const step = deadline.race(Promise.resolve('answered'))
    expect(ceiling).toBe(70)
    expect(await step).toBe('answered')
    expect(fake.pending()).toBe(0)

    fake.advance(70)
    await expect(deadline.race(Promise.resolve('late')))
      .rejects.toBeInstanceOf(ActionDeadlineError)
  })

  it('a stalled step rejects when the shared clock fires and clears its timer after a win', async () => {
    const fake = fakeClock()
    const deadline = createActionDeadline(50, { now: fake.now, clock: fake.clock })
    const step = deadline.race(new Promise<string>(() => {}))
    let caught: unknown = null
    void step.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(50)
    await expect(step).rejects.toMatchObject({ name: 'ActionDeadlineError', ms: 50 })
    expect(caught).toBeInstanceOf(ActionDeadlineError)
    expect(fake.pending()).toBe(0)
  })

  it('an exhausted budget reaches the connection advice in both languages', () => {
    const error = new ActionDeadlineError(180000)
    expect(classifyActionFailure(error)).toBe('network')
    expect(friendlyError(error, '同步失败')).toContain('检查连接')
    const en = makeTranslator('en')
    expect(friendlyError(error, 'Sync failed', en))
      .toBe('Sync failed: Could not reach the network. Check your connection and retry.')
  })

  it('Infinity is the explicit opt-out for a caller with its own clock', async () => {
    const fake = fakeClock()
    const deadline = createActionDeadline(Infinity, { now: fake.now, clock: fake.clock })
    fake.advance(1e9)
    expect(() => deadline.check()).not.toThrow()
    expect(deadline.expired()).toBe(false)
    expect(await deadline.race(Promise.resolve(7))).toBe(7)
    expect(fake.pending()).toBe(0)
  })

  it('both ceilings match the ceiling of a full manual pull', () => {
    expect(ANNOTATION_SYNC_TIMEOUT_MS).toBe(MANUAL_SYNC_TIMEOUT_MS)
    expect(BATCH_APPLY_TIMEOUT_MS).toBe(MANUAL_SYNC_TIMEOUT_MS)
    const timing = read('src/lib/timing.ts')
    expect(timing).toContain('export const ANNOTATION_SYNC_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS')
    expect(timing).toContain('export const BATCH_APPLY_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS')
    expect(read('tsconfig.node.json')).toContain('"src/lib/actionDeadline.ts"')
  })
})

describe('the annotation sync and the batch dialog are wired to the clock', () => {
  it('the sync bounds the run and every step, without a second queue entry', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('createActionDeadline(ANNOTATION_SYNC_TIMEOUT_MS)')
    expect(hook).toContain('const saved = await deadline.race(run)')
    expect(hook).toContain('deadline.race(window.api.pullAnnotations(docId))')
    expect(hook).toContain('deadline.race(window.api.fileHash(docId))')
    expect(hook).toContain('window.api.pushAnnotations(docId, docHash, items)')
    expect((hook.match(/deadline\.check\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4)
    expect((hook.match(/deadline\.race\(/g) ?? []).length).toBeGreaterThanOrEqual(4)
    expect(hook).toContain('syncHeld.current = true')
    expect(hook).toContain('void run.finally(() => { syncHeld.current = false })')
    expect(hook).toContain('if (syncHeld.current)')
    expect(hook).toContain('}, docId, false, (error) => { syncFailure = error })')
    expect(hook).toContain('o.onBusy(false)')
    expect(hook).toContain('if (settled) return')
    expect(hook).toContain('settled = true')
    expect(hook).toContain('if (report && alive.current && docIdRef.current === docId) {')
  })

  it('the second press says why rather than stacking another run', () => {
    const key = '上一次同步还在收尾，请稍后再试。'
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).toContain(`statusLine('${key}')`)
    expect(translatedKeys()).toContain(key)
    expect(translate('en', key)).toBe('The previous sync is still finishing. Please try again in a moment.')
    expect(translate('zh', key)).toBe(key)
  })

  it('the batch dialog releases busy and keeps its retry on a stalled apply', () => {
    const dialog = read('src/components/BatchEdit.tsx')
    expect(dialog).toContain('createActionDeadline(BATCH_APPLY_TIMEOUT_MS).race(onApply(op, val.trim()))')
    expect(dialog).toContain('friendlyError(e, t(\'批量修改失败\'), t)')
    expect(dialog).toContain('} finally {')
    expect(dialog).toContain('aria-busy={busy || undefined}')
    expect(dialog).toContain('{t(\'重试\')}')
  })
})

interface Row {
  id: string
  title?: string
  starred?: boolean
  read?: boolean
  folder_uuids?: string[] | null
  localPdf?: boolean
  tags?: string[]
  authors?: { first_name?: string; last_name?: string }[]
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

/** The exact shape App hands to the counter, from the real hay cache. */
function fixture(
  cache: ReturnType<typeof createHayCache>,
  docs: Row[],
  saved: SavedSearch[],
  subtree: Map<string, string[]>
) {
  const derived = cache.build(docs as unknown as Doc[], 'all', () => undefined)
  const input: CountsInput<Row> = {
    docs,
    saved,
    subtree,
    testFor,
    haystack: derived.haystack,
    foldedHay: derived.foldedHay,
    corpusWords: derived.corpusWords,
    compactFoldedHay: derived.compactFoldedHay
  }
  return {
    input,
    cached: {
      ...input,
      corpusVersion: derived.corpusVersion,
      versionFor: (d: Row) => cache.formsFor(d as unknown as Doc, 'all').version
    }
  }
}

describe('saved-search badges keep each row\'s answers', () => {
  it('matches the reference walk across edits, folder moves and rule changes', () => {
    const counter = createSavedCountCounter()
    const cache = createHayCache()
    const subtree = new Map([['f1', ['f1', 'f1a']]])
    let docs = rows
    const check = (saved: SavedSearch[], tree: Map<string, string[]>) => {
      const { input, cached } = fixture(cache, docs, saved, tree)
      expect([...counter.counts(cached)].sort())
        .toEqual([...countSavedSearches(input)].sort())
    }
    check(searches, subtree)
    check(searches, subtree) // identical render: every row is a hit

    // A star toggle replaces one object; the other three keep their identity.
    docs = docs.map((d) => d.id === 'b' ? { ...d, starred: true } : d)
    check(searches, subtree)
    // A saved search whose rule changed invalidates every row's answer.
    check(searches.map((s) => s.id === 's2' ? { ...s, query: 'state space' } : s), subtree)
    // A folder tree change expands the folder ids and does the same.
    check(searches, new Map([['f1', ['f1', 'f1a', 'f9']]]))
    // A new paper with a new word changes the corpus-wide near-match gate.
    docs = [...docs, { id: 'e', title: 'quokka habitats', starred: true, read: false }]
    check(searches, subtree)
    // Removing a row changes the count without leaving a stale answer behind.
    docs = docs.filter((d) => d.id !== 'c')
    check(searches, subtree)
  })

  it('a single-row edit asks the predicates for one row, not the whole library', () => {
    const counter = createSavedCountCounter()
    const subtree = new Map([['f1', ['f1', 'f1a']]])
    const first = fixture(createHayCache(), rows, searches, subtree)
    let calls = 0
    const countingTestFor = (key: string) => {
      calls++
      return testFor(key)
    }
    counter.counts({ ...first.cached, testFor: countingTestFor })
    const cold = calls
    expect(cold).toBeGreaterThan(rows.length)

    const changed = rows.map((d) => d.id === 'b' ? { ...d, starred: true } : d)
    // Reuse the same cache object for the derived forms: the fixture builds
    // a fresh one, so drive the cached input through one shared cache here.
    const cache = createHayCache()
    const inputFor = (list: Row[]) => {
      const derived = cache.build(list as unknown as Doc[], 'all', () => undefined)
      return {
        docs: list,
        saved: searches,
        subtree,
        testFor: countingTestFor,
        haystack: derived.haystack,
        foldedHay: derived.foldedHay,
        corpusWords: derived.corpusWords,
        compactFoldedHay: derived.compactFoldedHay,
        corpusVersion: derived.corpusVersion,
        versionFor: (d: Row) => cache.formsFor(d as unknown as Doc, 'all').version
      }
    }
    counter.counts(inputFor(rows))
    calls = 0
    const warm = counter.counts(inputFor(changed))
    expect(calls).toBeLessThan(cold / 2)
    expect([...warm].sort()).toEqual(
      [...countSavedSearches({ ...inputFor(changed) })].sort()
    )
  })

  it('the app hands the counter the per-row and corpus tokens', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    expect(app).toContain('createSavedCountCounter()')
    expect(app).toContain('savedCounter.counts({')
    expect(app).toContain('corpusVersion')
    expect(app).toContain('hayCache.formsFor(d, scope, noteMap[d.id]).version')
    const hay = read('src/lib/haystacks.ts')
    expect(hay).toContain('version: ++formVersion')
    expect(hay).toContain('corpusVersion++')
    expect(read('src/lib/savedCounts.ts')).toContain('createSavedCountCounter')
    expect(read('electron/main/smoke.ts')).toContain("appSrc.includes('savedCounter.counts({')")
  })
})
