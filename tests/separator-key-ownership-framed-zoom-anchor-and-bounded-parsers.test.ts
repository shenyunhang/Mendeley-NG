/**
 * A twenty-second pass: the separator that answered a key twice, the status
 * line that still used a hand-written key list, the global dataset keys with
 * no unmount cleanup, the arXiv split whose ceiling arrived after the
 * allocation, the update check whose promise was discarded by `void`, a
 * three-way merge with no recursion valve, and the folder rename whose name
 * cap was 500 times the create cap. Pure rules plus source-shape guards;
 * no browser, no Electron, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { startUpdateSchedule } from '../electron/main/updateSchedule'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'
import {
  isFolderPatchAllowed,
  MAX_CLOUD_BODY_STRING,
  MAX_SEARCH_QUERY
} from '../shared/ipcInputCaps'
import { MAX_CANONICAL_DEPTH, mergeDocFields } from '../shared/libraryReconcile'
import { isComposingKey } from '../src/lib/compositionKey'
import { isActivationKey, isClaimedFocus, isTypingFocus } from '../src/lib/keyboardScope'
import { resetKeyEventAction } from '../src/lib/resetPress'
import { STARTUP_UPDATE_CHECK_DELAY_MS } from '../src/lib/timing'
import { MAX_ARXIV_ENTRIES } from '../shared/readBudget'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('a focused separator owns the key it already answered', () => {
  it('调宽手柄也保留未处理的列表按键，静态菜单分隔线不接管', () => {
    const handle = { closest: (s: string) => s.includes('[role="separator"][tabindex]') }
    expect(isClaimedFocus(handle)).toBe(true)
    expect(isTypingFocus(handle)).toBe(false)
    expect(isClaimedFocus({ closest: (s: string) => s.split(', ').includes('[role="separator"]') })).toBe(false)
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    expect(app).toContain('const claimed = isClaimedFocus(e.target)')
    expect(app).toContain('libraryKeysActive(view.kind) && !claimed && !inTreeRow')
  })

  it('Splitter stops the press before the window sees it', () => {
    const src = read('src/components/Splitter.tsx')
    expect(src).toContain('if (e.target !== e.currentTarget) return')
    expect(src).toContain('const action = resetKeyEventAction(e)')
    expect(src).toContain('if (!action) return')
    expect(src).toContain('e.stopPropagation()')
    expect(src).toContain("if (action === 'reset') {")
    expect(src.indexOf('e.stopPropagation()'))
      .toBeLessThan(src.indexOf("if (action === 'reset') {"))
    expect(src.indexOf('e.stopPropagation()'))
      .toBeLessThan(src.indexOf('onNudge(-16)'))
    // The column grip is the reference implementation of the same rule.
    expect(read('src/components/DocTable.tsx')).toContain('e.stopPropagation()')
  })

  it('the shared rule keeps arrow repeats live and refuses held resets', () => {
    const event = (key: string, repeat = false) => ({ key, repeat })
    expect(resetKeyEventAction(event('Home'))).toBe('reset')
    expect(resetKeyEventAction(event('Home', true))).toBeNull()
    expect(resetKeyEventAction(event('Enter', true))).toBeNull()
    expect(resetKeyEventAction(event('ArrowLeft', true))).toBe('nudge-left')
    expect(resetKeyEventAction(event('Unidentified'))).toBeNull()
    expect(resetKeyEventAction({ key: 'Enter', isComposing: true })).toBeNull()
  })
})

describe('the second message line uses the same activation rule as the first', () => {
  const statusLine = () => {
    const src = read('src/components/PdfViewer.tsx')
    const start = src.indexOf('className="pdf-msg"')
    const end = src.indexOf('className="pdf-msg paint-fail"')
    return src.slice(start, end)
  }

  it('no hand-written Enter/Space/Escape list survives', () => {
    const block = statusLine()
    expect(block).toContain('role="status"')
    expect(block).toContain('if (isComposingKey(e)) return')
    expect(block).toContain('const activation = isActivationKey(e)')
    expect(block).toContain("e.key === 'Escape' && !e.repeat")
    expect(block).toContain('e.stopPropagation()')
    expect(block).not.toContain("e.key === 'Enter' || e.key === ' '")
  })

  it('the shared rules reject repeat, composition and child targets', () => {
    const press = (extra: Record<string, unknown>) => ({
      key: 'Enter', repeat: false, target: 'line', currentTarget: 'line', ...extra
    })
    expect(isActivationKey(press({}))).toBe(true)
    expect(isActivationKey(press({ repeat: true }))).toBe(false)
    expect(isActivationKey(press({ target: 'child' }))).toBe(false)
    expect(isActivationKey(press({ key: 'Escape' }))).toBe(false)
    expect(isComposingKey({ key: 'Enter', isComposing: true })).toBe(true)
    expect(isComposingKey({ key: 'Enter', nativeEvent: { keyCode: 229 } })).toBe(true)
    expect(isComposingKey({ key: 'Enter' })).toBe(false)
  })

  it('both message lines still hand the caret back to the pane', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('paneRef.current?.focus()')
    expect(src).toContain('const wasHere = document.activeElement === box')
  })
})

describe('the global find dataset keys die with the hook', () => {
  it('the publishing effect has a cleanup for all three keys', () => {
    const src = read('src/lib/hooks/usePdfFind.ts')
    expect(src).toContain('d.findPages = String(findPageCount)')
    expect(src).toContain('delete d.findHits')
    expect(src).toContain('delete d.findPages')
    expect(src).toContain('delete d.findPage')
    const effect = src.slice(src.indexOf('const d = document.documentElement.dataset'))
    expect(effect.indexOf('return () => {'))
      .toBeGreaterThan(effect.indexOf('d.findPage ='))
    expect(effect.indexOf('delete d.findPage'))
      .toBeLessThan(effect.indexOf('}, [findHits, findAt, findPageCount])'))
  })
})

describe('the arXiv feed is bounded at the split, not after it', () => {
  it('a huge feed allocates at most the ceiling worth of segments', () => {
    const feed = '<entry><title>x</title></entry>'.repeat(20_000)
    const bounded = feed.split('<entry>', MAX_ARXIV_ENTRIES + 1)
    const unbounded = feed.split('<entry>')
    expect(bounded).toHaveLength(MAX_ARXIV_ENTRIES + 1)
    expect(unbounded.length).toBeGreaterThan(MAX_ARXIV_ENTRIES * 100)
    expect(bounded.slice(1)).toHaveLength(MAX_ARXIV_ENTRIES)
    expect(feed.split('<entry>', 2)).toHaveLength(2)
  })

  it('both readers use the split limit', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain("split('<entry>', MAX_ARXIV_ENTRIES + 1).slice(1)")
    expect(src).toContain("split('<entry>', 2)[1]")
    expect((src.match(/split\('<entry>'/g) ?? [])).toHaveLength(2)
    expect(src.indexOf("split('<entry>', MAX_ARXIV_ENTRIES + 1)"))
      .toBeGreaterThan(src.indexOf('readBoundedResponseText(r)'))
  })
})

describe('the installed update check keeps its promise answer', () => {
  it('the callback returns the check instead of discarding it', () => {
    const src = read('electron/main/index.ts')
    expect(src).toContain('installUpdateSchedule(() => checkForUpdate(true))')
    expect(src).not.toContain('void checkForUpdate(true)')
    expect(read('electron/main/updateSchedule.ts'))
      .toContain('ignoreFailure(FAILURE.updateCheckOptional, e)')
  })

  it('a rejected thenable reaches the named ignore gate', async () => {
    vi.useFakeTimers({ now: new Date(2024, 0, 1, 12) })
    try {
      resetFailureCounts()
      const schedule = startUpdateSchedule(
        () => Promise.reject(new Error('updater cycle')) as unknown as void
      )
      vi.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS)
      await Promise.resolve()
      await Promise.resolve()
      expect(failureCounts()[FAILURE.updateCheckOptional]?.ignored).toBe(1)
      schedule.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the three-way merge refuses a deep canonical walk', () => {
  const deep = (leaf: unknown) => {
    let v: unknown = leaf
    for (let i = 0; i < 10; i++) v = { nested: v }
    return v
  }
  type Doc = { id: string; blob?: unknown; meta?: { a: number; b: number } }

  it('the valve is exported and wired into both recursive arms', () => {
    expect(MAX_CANONICAL_DEPTH).toBe(4)
    const src = read('shared/libraryReconcile.ts')
    expect(src).toContain('const canonical = (v: unknown, depth = 0): string =>')
    expect(src).toContain('if (depth > MAX_CANONICAL_DEPTH)')
    expect(src).toContain('canonical(x, depth + 1)')
    expect(src).toContain('canonical(o[k], depth + 1)')
    expect(src).toContain('canonicalDepthRefusals')
  })

  it('a deep field cannot overflow the stack or win a local edit', () => {
    const base: Doc = { id: '1', blob: deep('base') }
    const ours: Doc = { id: '1', blob: deep('local') }
    const theirs: Doc = { id: '1', blob: deep('cloud') }
    const merged = mergeDocFields(base, ours, theirs)
    expect(merged.blob).toBe(theirs.blob)
  })

  it('ordinary shallow shapes still compare by value', () => {
    const base: Doc = { id: '1', meta: { a: 1, b: 2 } }
    const ours: Doc = { id: '1', meta: { a: 1, b: 2 }, blob: ['local'] }
    const theirs: Doc = { id: '1', meta: { b: 2, a: 1 } }
    expect(mergeDocFields(base, ours, theirs).blob).toEqual(['local'])
    expect(mergeDocFields(base, base, theirs)).toBe(theirs)
  })
})

describe('a folder rename is bounded like a folder create', () => {
  it('the create cap and the patch cap are the same number', () => {
    expect(MAX_SEARCH_QUERY).toBe(500)
    expect(MAX_CLOUD_BODY_STRING).toBeGreaterThan(MAX_SEARCH_QUERY)
  })

  it('a parent-only patch and a short rename are still allowed', () => {
    expect(isFolderPatchAllowed({ parent_id: null })).toBe(true)
    expect(isFolderPatchAllowed({ name: 'x'.repeat(MAX_SEARCH_QUERY) })).toBe(true)
    expect(isFolderPatchAllowed({ name: 'x'.repeat(MAX_SEARCH_QUERY + 1) })).toBe(false)
  })

  it('the generic PATCH door cannot smuggle a note-sized name', () => {
    expect(isFolderPatchAllowed({ name: 'x'.repeat(MAX_SEARCH_QUERY + 100) })).toBe(false)
    expect(isFolderPatchAllowed({ name: 'x'.repeat(MAX_CLOUD_BODY_STRING - 1) })).toBe(false)
    expect(isFolderPatchAllowed([])).toBe(false)
    expect(isFolderPatchAllowed(null)).toBe(false)
    expect(isFolderPatchAllowed({ name: 42 })).toBe(false)
  })

  it('the handler calls the combined rule', () => {
    const src = read('electron/main/ipc/docs.ts')
    expect(src).toContain('isCloudIdAllowed(id) && isFolderPatchAllowed(body)')
    expect(src).toContain('isWithinLength(name, MAX_SEARCH_QUERY)')
    expect(read('shared/ipcInputCaps.ts')).toContain('export function isFolderPatchAllowed')
  })
})
