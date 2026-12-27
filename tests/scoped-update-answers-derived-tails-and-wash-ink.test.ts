/**
 * A seventeenth pass: the answers that outlive their own surface.
 *
 * A config reporter, an optional reference-list walk, an undo step and an
 * identifier lookup each owned the failure of the work itself but not the
 * failure of the arm that reports it; the update menu and the citation card
 * could write an answer onto a view or a paper the reader had already left.
 * Two state washes still drew small dim or accent text under the AA floor.
 * Pure rules, source-shape guards and colour arithmetic: no browser, no
 * Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FAILURE, failureCounts, ignoreFailure, resetFailureCounts } from '../shared/failures'
import { setConfigWriteReporter, writeConfig } from '../src/lib/configWrite'
import { createDocumentScope } from '../src/lib/documentScope'
import { createTokenAnswerScope } from '../src/lib/tokenAnswer'
import type { TimeoutClock } from '../shared/clocks'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** A clock that never fires: the cases below resolve or reject at once. */
const idleClock: TimeoutClock = { set: () => 1, clear: () => {} }

afterEach(() => {
  setConfigWriteReporter(null)
  vi.unstubAllGlobals()
  resetFailureCounts()
})

describe('the five new tails are named and counted', () => {
  it('each reason is distinct, avoids the smoke-log word and says what it owns', () => {
    expect(FAILURE.configWriteTail).toBe('the tail of a config write report has no owner')
    expect(FAILURE.refListReadTail).toBe('the tail of a reference-list read has no owner')
    expect(FAILURE.undoTail).toBe('the tail of an undo step has no owner')
    expect(FAILURE.identifierAnswerTail).toBe('the tail of an identifier lookup has no owner')
    expect(FAILURE.mergeAnswerTail).toBe('the tail of a duplicate merge has no owner')
    const reasons = Object.values(FAILURE)
    expect(new Set(reasons).size).toBe(reasons.length)
    for (const reason of reasons) expect(reason.toLowerCase()).not.toContain('error')
  })

  it('a named tail is counted separately from the failures it wraps', () => {
    ignoreFailure(FAILURE.configWriteTail)
    ignoreFailure(FAILURE.mergeAnswerTail, new Error('retry threw'))
    expect(failureCounts()[FAILURE.configWriteTail]).toEqual({ ignored: 1, reported: 0 })
    expect(failureCounts()[FAILURE.mergeAnswerTail]).toEqual({ ignored: 1, reported: 0 })
    expect(failureCounts()[FAILURE.refListOptional]).toBeUndefined()
  })
})

describe('one config door owns the failure of its own reporter', () => {
  it('the returned promise has a second catch after the reporter', () => {
    const src = read('src/lib/configWrite.ts')
    expect(src).toContain('configAnswer(window.api.setConfig(patch), clock)')
    expect(src).toContain('reporter?.(e)')
    expect(src).toContain('ignoreFailure(FAILURE.configWriteTail, e)')
    expect(src.indexOf('reporter?.(e)')).toBeLessThan(src.indexOf('ignoreFailure(FAILURE.configWriteTail, e)'))
    expect((src.match(/\.catch\(/g) ?? [])).toHaveLength(2)
  })

  it('a throwing reporter still answers null and names the tail', async () => {
    vi.stubGlobal('window', {
      api: { setConfig: () => Promise.reject(new Error('disk is full')) }
    })
    setConfigWriteReporter(() => { throw new Error('the banner itself broke') })
    await expect(writeConfig({ fontSize: 15 }, idleClock)).resolves.toBeNull()
    expect(failureCounts()[FAILURE.configWriteTail]).toEqual({ ignored: 1, reported: 0 })
  })

  it('a working reporter keeps the same null answer without a tail', async () => {
    const reported: unknown[] = []
    vi.stubGlobal('window', {
      api: { setConfig: () => Promise.reject(new Error('disk is full')) }
    })
    setConfigWriteReporter((e) => { reported.push(e) })
    await expect(writeConfig({ fontSize: 15 }, idleClock)).resolves.toBeNull()
    expect(reported).toHaveLength(1)
    expect(failureCounts()[FAILURE.configWriteTail]).toBeUndefined()
  })
})

describe('the optional reference walk owns its derived promise', () => {
  it('the IIFE tails into the new reason and keeps the walk reason', () => {
    const src = read('src/lib/hooks/usePdfRefs.ts')
    const block = src.slice(src.indexOf('void (async () => {'), src.indexOf('return () => {'))
    expect(block).toContain('ignoreFailure(FAILURE.refListOptional, e)')
    expect(block).toContain('ignoreFailure(FAILURE.refListReadTail, e)')
    expect(block).toContain('if (!dead) setList(got)')
    expect(block.indexOf('if (!dead) setList(got)'))
      .toBeLessThan(block.indexOf('ignoreFailure(FAILURE.refListReadTail, e)'))
  })
})

describe('the undo hook has both a lifetime and a tail', () => {
  it('revives its alive flag and gates both arms after the await', () => {
    const hook = read('src/lib/hooks/useUndo.ts')
    expect(hook).toContain('alive.current = true')
    expect(hook).toContain('alive.current = false')
    expect(hook).toContain('if (alive.current) onError(e)')
    expect(hook).toContain('if (alive.current) setUndoing(false)')
    expect(hook).toContain('void doUndo().catch((e) => ignoreFailure(FAILURE.undoTail, e))')
    // The gate is a ref, so its release must stay unconditional.
    expect(hook).toContain('gate.current.release()')
    expect(hook.indexOf('await raceUndoStep(top.run, top.budgetMs)'))
      .toBeLessThan(hook.indexOf('if (alive.current) onError(e)'))
  })
})

describe('a duplicate merge cannot write into an unmounted pane', () => {
  it('the fault arm and the busy release are gated, and both presses name the tail', () => {
    const src = read('src/components/DupesView.tsx')
    expect(src).toContain('const alive = useRef(true)')
    expect(src).toContain('if (!alive.current) return')
    expect(src).toContain('if (alive.current) setBusy(null)')
    expect(src).toContain('retry: () => { void attemptMerge(g, keeper).catch((err) => ignoreFailure(FAILURE.mergeAnswerTail, err)) }')
    expect(src).toContain('onClick={() => { void attemptMerge(g, keeper).catch((e) => ignoreFailure(FAILURE.mergeAnswerTail, e)) }}')
    expect(src.indexOf('await onMerge(g, keeper)')).toBeLessThan(src.indexOf('if (!alive.current) return'))
  })
})

describe('update answers stay on the surface that asked', () => {
  it('the menu reads the scope before the round trip and gates both arms', () => {
    const src = read('src/components/Toolbar.tsx')
    const block = src.slice(src.indexOf('const installing = p.upd?.phase'), src.indexOf('void call', src.indexOf('const installing = p.upd?.phase')) + 400)
    expect(block).toContain('const from = tokenScope.current.read()')
    expect((block.match(/tokenScope\.current\.mayReport\(from\)/g) ?? [])).toHaveLength(2)
    expect(block).toContain('if (failure) p.onErr(friendlyError(failure, what, t))')
    expect(block.indexOf('const from = tokenScope.current.read()'))
      .toBeLessThan(block.indexOf('const call = installing'))
  })

  it('leaving and coming back to the same word is still a different surface', () => {
    const scope = createTokenAnswerScope('library')
    scope.observe('library', true)
    const from = scope.read()
    expect(scope.mayReport(from)).toBe(true)
    scope.observe('fulltext', true)
    expect(scope.mayReport(from)).toBe(false)
    scope.observe('library', true)
    expect(scope.mayReport(from)).toBe(false)
    expect(scope.mayReport(scope.read())).toBe(true)
  })
})

describe('identifier lookups name the tail of their reporting arms', () => {
  it('the row delegate and the keyboard shortcut both own their promise', () => {
    const src = read('src/components/AddByIdView.tsx')
    expect(src).toContain('void retryOne(qi).catch((e) => ignoreFailure(FAILURE.identifierAnswerTail, e))')
    expect(src).toContain('void resolve().catch((e) => ignoreFailure(FAILURE.identifierAnswerTail, e))')
    // The memoised child calls the delegate, which returns void; its own
    // onClick needs no second tail.
    expect(src).toContain('onClick={() => void retryOne(qi)}')
    expect(src).toContain('retryOne={onRetry}')
  })
})

describe('a citation-card copy belongs to the paper that opened the card', () => {
  it('the receipt, the failure line and the busy state all read one epoch', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(viewer.indexOf('const copyCiteItems'), viewer.indexOf('const citeLive'))
    expect(block).toContain('const at = downloadScope.current.epoch()')
    expect(block).toContain('const current = () => downloadScope.current.isCurrent(id, at)')
    expect(block).toContain("'复制失败', t, (message) => { if (current()) setMsg(message) }")
    expect(block).toContain('if (ok && current()) setMsg(t(')
    expect(block).toContain('if (current()) setCiteCopying(false)')
    expect(block).toContain('citeCopyGate.current.release()')
    expect(viewer).toContain('void copyCiteItems(cite.items).catch((e) => ignoreFailure(FAILURE.clipboardAnswerTail, e))')
  })

  it('switching papers invalidates an in-flight epoch without counting renders', () => {
    const scope = createDocumentScope('a')
    const at = scope.epoch()
    scope.switchTo('a')
    expect(scope.isCurrent('a', at)).toBe(true)
    scope.switchTo('b')
    expect(scope.epoch()).toBe(at + 1)
    expect(scope.isCurrent('a', at)).toBe(false)
    expect(scope.isCurrent('b', at)).toBe(false)
    expect(scope.isCurrent('b', scope.epoch())).toBe(true)
  })
})

/* sRGB relative luminance and the simple alpha compositing used by
   --accent-soft: the same arithmetic the other contrast guards use. */
const lum = (hex: string): number => {
  const c = hex.replace('#', '').match(/../g)!.map((x) => parseInt(x, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const ratio = (a: string, b: string): number => {
  const x = lum(a), y = lum(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const over = (fg: string, alpha: number, bg: string): string => {
  const a = fg.replace('#', '').match(/../g)!.map((x) => parseInt(x, 16))
  const b = bg.replace('#', '').match(/../g)!.map((x) => parseInt(x, 16))
  return '#' + a.map((v, i) => Math.round(alpha * v + (1 - alpha) * b[i]).toString(16).padStart(2, '0')).join('')
}

describe('the last two washed surfaces take the full-strength ink', () => {
  it('the hovered source chip re-points --fg-dim where the wash drops below AA', () => {
    const css = read('src/styles/details.css')
    const block = css.slice(css.indexOf('.source-link:hover {')).split('}')[0]
    expect(block).toContain('background: var(--accent-soft)')
    expect(block).toContain('--fg-dim: var(--fg)')
    for (const bg of ['#e4edf8', '#e9f3fd']) {
      const wash = over('#1d6fb8', 0.10, bg)
      expect(ratio('#586c83', wash)).toBeLessThan(4.5)
      expect(ratio('#1c1e21', wash)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the pressed candidate row re-points --accent-text for its badges', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf(".cand-row:active:not([aria-disabled='true']) {")).split('}')[0]
    expect(block).toContain('background: var(--btn-hover)')
    expect(block).toContain('--accent-text: var(--fg)')
    const badge = over('#7cc7f5', 0.16, '#2a3d51')
    expect(ratio('#7cc7f5', badge)).toBeLessThan(4.5)
    expect(ratio('#e8e8e8', badge)).toBeGreaterThanOrEqual(4.5)
  })

  it('a native checkbox keeps its own --bg-3 fill, so a row wash cannot reach its edge', () => {
    const base = read('src/styles/base.css')
    expect(base).toContain('background: var(--bg-3);')
    expect(base).toContain('border: 1px solid var(--field-border);')
    expect(ratio('#547295', '#1a2531')).toBeGreaterThanOrEqual(3)
    expect(ratio('#5c8ac0', '#e4edf8')).toBeGreaterThanOrEqual(3)
  })
})
