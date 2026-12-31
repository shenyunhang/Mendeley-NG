/**
 * A ninth pass over the work that outlives the press that created it: the
 * derived promises left behind by one-shot start-up reads and clipboard
 * answers, the main-process add chain's first awaits, four closed menus that
 * still measured the window, and two high-frequency arms without an early
 * exit. Value-for-value answers first, then source-string guards at the
 * wiring points. No browser, no Electron window, no real library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FAILURE,
  failureCounts,
  ignoreFailure,
  resetFailureCounts
} from '../shared/failures'
import { createFrameSchedule } from '../src/lib/frameSchedule'
import { sameSpot } from '../src/lib/cardSpot'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const TAIL = 'ignoreFailure(FAILURE.optionalReadTail, e)'
const CLIP_TAIL = 'ignoreFailure(FAILURE.clipboardAnswerTail, e)'

describe('the two new named doors are distinct, countable and quiet', () => {
  it('names tails without the word that the smoke log collects', () => {
    expect(FAILURE.optionalReadTail).toBe('the tail of a one-shot optional read has no owner')
    expect(FAILURE.clipboardAnswerTail).toBe('the tail of a clipboard answer has no owner')
    const reasons = Object.values(FAILURE)
    expect(new Set(reasons).size).toBe(reasons.length)
    for (const reason of reasons) expect(reason.toLowerCase()).not.toContain('error')
  })

  it('counts each ignored tail separately and starts from an empty snapshot', () => {
    resetFailureCounts()
    expect(failureCounts()).toEqual({})
    ignoreFailure(FAILURE.optionalReadTail, new Error('updater threw'))
    ignoreFailure(FAILURE.optionalReadTail)
    ignoreFailure(FAILURE.clipboardAnswerTail, new Error('flash threw'))
    expect(failureCounts()).toEqual({
      [FAILURE.optionalReadTail]: { ignored: 2, reported: 0 },
      [FAILURE.clipboardAnswerTail]: { ignored: 1, reported: 0 }
    })
    resetFailureCounts()
    expect(failureCounts()).toEqual({})
  })
})

describe('one-shot reads own their derived answers', () => {
  it('useLibrary owns both the version tail and the hasToken tail', () => {
    const src = read('src/lib/hooks/useLibrary.ts')
    expect((src.match(/ignoreFailure\(FAILURE\.optionalReadTail, e\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('void boundedLocalRead(')
    expect(src).toContain('void raceWithTimeout(')
    expect(src.indexOf('void boundedLocalRead(')).toBeLessThan(src.indexOf(TAIL))
    expect(src.indexOf('void raceWithTimeout(')).toBeLessThan(src.lastIndexOf(TAIL))
  })

  it('useConfig owns the hydrate finally tail and the system theme tail', () => {
    const src = read('src/lib/hooks/useConfig.ts')
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../../shared/failures'")
    expect((src.match(/ignoreFailure\(FAILURE\.optionalReadTail, e\)/g) ?? [])).toHaveLength(2)
    expect(src.indexOf('.finally(() =>')).toBeLessThan(src.indexOf(TAIL))
    expect(src.indexOf(TAIL)).toBeLessThan(src.indexOf('return () => { dead = true }'))
  })

  it('TitleBar owns the maximized glyph tail', () => {
    const src = read('src/components/TitleBar.tsx')
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../shared/failures'")
    expect(src).toContain(TAIL)
    expect(src.indexOf('setMaximized(accepted)')).toBeLessThan(src.indexOf(TAIL))
  })

  it('App owns the citation counts tail', () => {
    const src = read('src/lib/hooks/useCitationRefresh.ts')
    expect(src).toContain(TAIL)
    expect(src.indexOf('setCitationCounts(accepted)')).toBeLessThan(src.indexOf(TAIL))
    expect(src.indexOf(TAIL)).toBeLessThan(src.indexOf('const offCounts = window.api.onCitationCountsChanged'))
  })
})

describe('clipboard answers still release the pane-wide gate', () => {
  it('both NotesView chains release before naming their tails', () => {
    const src = read('src/components/NotesView.tsx')
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../shared/failures'")
    expect((src.match(/ignoreFailure\(FAILURE\.clipboardAnswerTail, e\)/g) ?? [])).toHaveLength(2)
    expect((src.match(/clipboardGate\.release\(\)/g) ?? [])).toHaveLength(2)
    const first = src.indexOf('clipboardGate.release()')
    const second = src.indexOf('clipboardGate.release()', first + 1)
    expect(first).toBeLessThan(src.indexOf(CLIP_TAIL))
    expect(second).toBeLessThan(src.lastIndexOf(CLIP_TAIL))
    expect(src).toContain('}).catch((e: unknown) => ignoreFailure(FAILURE.clipboardAnswerTail, e))')
  })
})

describe('the detached main-process add chain cannot reject', () => {
  it('owns the warm and the emptiness read before installing the ftAdd catch', () => {
    const src = read('electron/main/ftops.ts')
    expect(src).toContain('export async function indexAddedMany(docs: Doc[])')
    expect(src).toContain('let wasVoid: boolean')
    expect(src.indexOf('await warmFullTextMeta()')).toBeLessThan(src.indexOf('wasVoid = ftVoid()'))
    expect(src.indexOf('wasVoid = ftVoid()')).toBeLessThan(src.indexOf('void ftAdd(docs'))
    expect(src).toContain("console.error('[ft] index-added chain failed', String(e))")
    expect(src.indexOf("console.error('[ft] index-added chain failed', String(e))"))
      .toBeLessThan(src.indexOf('void ftAdd(docs'))
    // No call site has to learn a new contract.
    expect(src).toContain('void indexAddedMany([doc])')
    expect(read('electron/main/ipc/files.ts')).toContain('void indexAddedMany(moved)')
  })

  it('keeps the terminal catch of the ftAdd chain itself', () => {
    const src = read('electron/main/ftops.ts')
    expect(src).toContain("console.error('[ft] index-added failed', String(e))")
    expect(src).toContain("console.error('[ft] index-added terminal status failed', String(e))")
    expect(src).toContain('if (ftCommandEpoch() !== epoch)')
  })
})

describe('a closed popover keeps no global listener or observer', () => {
  it('returns after the first placement when visible is false', () => {
    const src = read('src/lib/popspot.ts')
    expect(src).toContain('if (visible === false) return')
    expect(src.indexOf('    place()')).toBeLessThan(src.indexOf('if (visible === false) return'))
    expect(src.indexOf('if (visible === false) return'))
      .toBeLessThan(src.indexOf('new ResizeObserver(schedule)'))
    expect(src.indexOf('if (visible === false) return'))
      .toBeLessThan(src.indexOf("window.addEventListener('resize', schedule)"))
    // Opening re-runs the same effect: the listeners are still wired.
    expect(src).toContain("window.addEventListener('scroll', schedule, true)")
    expect(src).toContain("window.removeEventListener('scroll', schedule, true)")
    expect(src).toContain('observer?.disconnect()')
    expect(src).toContain('}, [anchor, card, visible])')
  })

  it('the spot comparison still avoids a state write for an unchanged box', () => {
    expect(sameSpot({ top: 10, left: 20 }, { top: 10, left: 20 })).toBe(true)
    expect(sameSpot({ top: 10, left: 20 }, { top: 11, left: 20 })).toBe(false)
  })
})

describe('high-frequency arms coalesce or exit before allocating', () => {
  it('dragover exits before the DataTransfer array once the hint is up', () => {
    const src = read('src/App.tsx')
    expect(src).toContain('if (dropping) return')
    expect(src.indexOf('if (dropping) return'))
      .toBeLessThan(src.indexOf("Array.from(e.dataTransfer.types).includes('Files')"))
    expect(src.indexOf('if (dropping) return')).toBeLessThan(src.indexOf('setDropping(true)'))
    expect(src.indexOf('e.preventDefault()')).toBeLessThan(src.indexOf('if (dropping) return'))
  })

  it('the touch tooltip coalesces scroll but keeps the other exits immediate', () => {
    const src = read('src/components/TouchTooltip.tsx')
    expect(src).toContain("import { createFrameSchedule } from '../lib/frameSchedule'")
    expect(src).toContain('const scrollInvalidate = createFrameSchedule(')
    expect(src).toContain("document.addEventListener('scroll', scrollInvalidate.schedule, true)")
    expect(src).toContain("document.removeEventListener('scroll', scrollInvalidate.schedule, true)")
    expect(src).toContain('scrollInvalidate.dispose()')
    expect(src).toContain("document.addEventListener('keydown', invalidate, true)")
    expect(src).toContain("document.addEventListener('focusout', clearTip, true)")
    expect(src).toContain("window.addEventListener('resize', invalidate)")
    expect(src).toContain('press.invalidate()')
    expect(src).toContain('clearTip()')
    expect(src).not.toContain('aria-live=')
    expect(src).not.toContain('an `aria-live` region')
  })

  it('one frame runs the work once and dispose drops a pending frame', () => {
    const frames = new Map<number, () => void>()
    let next = 0
    let cancelled = 0
    let runs = 0
    const framesFor = createFrameSchedule(
      (run) => { const id = ++next; frames.set(id, run); return id },
      (id) => { frames.delete(id); cancelled += 1 },
      () => { runs += 1 }
    )
    framesFor.schedule()
    framesFor.schedule()
    framesFor.schedule()
    expect(frames.size).toBe(1)
    for (const run of [...frames.values()]) {
      frames.delete(runs + 1)
      run()
    }
    expect(runs).toBe(1)
    framesFor.schedule()
    framesFor.dispose()
    expect(cancelled).toBe(1)
    for (const run of frames.values()) run()
    expect(runs).toBe(1)
  })
})
