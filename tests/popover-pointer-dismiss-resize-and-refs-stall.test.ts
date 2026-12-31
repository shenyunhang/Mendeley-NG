/**
 * Three answers that used to be wrong on a real machine.
 *
 * - The three toolbar cards closed only on `onMouseLeave`. A finger has no
 *   leave, Chromium synthesizes one from a tap, and nothing outside the card
 *   could dismiss it. `popoverDismiss.ts` is the one decision.
 * - A `position: fixed` card was re-placed on resize and scroll only. Font
 *   size, language and saved-view rows change layout with neither event, so
 *   `usePopSpot` now watches the two boxes it measures.
 * - When the references heartbeat won the race, the main process kept
 *   reading PDFs and pushing progress, and a retry got the gate answer
 *   「已有一次索引在跑」 that the pane reported as a finished build.
 *
 * Pure rules are checked against the old behaviour and event grids; the rest
 * are source-level guards for wiring, the dictionary, the compiler whitelist
 * and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createPopoverDismiss,
  popoverLeaveCloses,
  popoverPointer,
  popoverPressCloses
} from '../src/lib/popoverDismiss'
import {
  REFS_BUILD_BUSY,
  refsBuildOutcome,
  refsProgressIsCurrent,
  type RefsBuildAnswer
} from '../src/lib/refsBuildAnswer'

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

/** The old card: `onMouseLeave={onClose}` was the only dismissal, so a press
 *  never closed anything and every leave did, whatever the device. */
const oldPressCloses = (): boolean => false
const oldLeaveCloses = (): boolean => true

describe('a floating card answers one dismissal rule', () => {
  it('only touch and pen are hoverless pointers', () => {
    for (const type of ['mouse', 'touch', 'pen', '', undefined, null, 'Touch', 'MOUSE']) {
      expect(popoverPointer(type), String(type)).toBe(
        type === 'touch' || type === 'pen' ? 'touch' : 'mouse'
      )
    }
    expect(popoverLeaveCloses('mouse')).toBe(oldLeaveCloses())
    expect(popoverLeaveCloses('touch')).toBe(false)
  })

  it('a press outside closes for every device; the button and card do not', () => {
    for (const insideCard of [true, false]) {
      for (const insideAnchor of [true, false]) {
        expect(popoverPressCloses(insideCard, insideAnchor)).toBe(
          oldPressCloses() || !(insideCard || insideAnchor)
        )
        for (const type of ['mouse', 'touch', 'pen']) {
          const rules = createPopoverDismiss()
          expect(rules.press(type, insideCard, insideAnchor)).toBe(
            popoverPressCloses(insideCard, insideAnchor)
          )
        }
      }
    }
  })

  it('the old mouse rule is unchanged, but a synthetic leave after a tap is ignored', () => {
    const mouse = createPopoverDismiss()
    mouse.press('mouse', true, false)
    expect(mouse.leave()).toBe(oldLeaveCloses())
    const touch = createPopoverDismiss()
    touch.press('touch', true, false)
    expect(touch.leave()).toBe(false)
    expect(oldLeaveCloses()).toBe(true)
    for (const type of ['pen', 'touch', 'mouse']) {
      const rules = createPopoverDismiss()
      rules.pointer(type)
      expect(rules.leave()).toBe(type === 'mouse')
    }
  })

  it('one tap outside closes, and a hybrid mouse takes the leave rule back', () => {
    const rules = createPopoverDismiss()
    // The press that opened the card happened before this listener existed.
    expect(rules.press('touch', true, false)).toBe(false)
    expect(rules.leave()).toBe(false)
    rules.pointer('mouse')
    expect(rules.leave()).toBe(true)
    expect(rules.press('touch', false, false)).toBe(true)
    expect(rules.leave()).toBe(false)
    // A press on the anchor belongs to its own onClick, not to dismissal.
    expect(rules.press('touch', false, true)).toBe(false)
  })
})

describe('a finished or abandoned references build tells the truth', () => {
  it('classifies every answer shape, including a malformed one', () => {
    const cases: [RefsBuildAnswer | null | undefined, string][] = [
      [null, 'error'],
      [undefined, 'error'],
      [{ error: 'broken' }, 'error'],
      [{ error: undefined }, 'error'],
      [{ skipped: [REFS_BUILD_BUSY], cancelled: false }, 'busy'],
      [{ skipped: ['bad.pdf'], cancelled: true }, 'stopped'],
      [{ cancelled: true }, 'stopped'],
      [{ skipped: [], cancelled: false }, 'done'],
      [{ skipped: REFS_BUILD_BUSY }, 'done'],
      [{ skipped: null }, 'done']
    ]
    for (const [answer, want] of cases) {
      expect(refsBuildOutcome(answer), JSON.stringify(answer)).toBe(want)
    }
    expect(REFS_BUILD_BUSY).toBe('已有一次索引在跑')
    expect(read('electron/main/refsindex.ts')).toContain("skipped: ['已有一次索引在跑']")
  })

  it('only the owned run in the references scope may write progress', () => {
    for (const active of [true, false]) {
      for (const scope of ['references', 'all', 'fulltext', '']) {
        expect(refsProgressIsCurrent(active, scope)).toBe(active && scope === 'references')
      }
    }
  })
})

describe('the wiring, the dictionary and the compiler agree', () => {
  const cards = [
    'src/components/ColumnPicker.tsx',
    'src/components/FilterMenu.tsx',
    'src/components/SortMenu.tsx'
  ]

  it('all three cards share the pointer dismissal hook', () => {
    for (const file of cards) {
      const src = read(file)
      expect(src, file).toContain("import { usePopoverDismiss } from '../lib/hooks/usePopoverDismiss'")
      expect(src, file).toContain('const onCardLeave = usePopoverDismiss(anchor, card, onClose)')
      expect(src, file).toContain('onMouseLeave={onCardLeave}')
      expect(src, file).not.toContain('onMouseLeave={onClose}')
    }
    const hook = read('src/lib/hooks/usePopoverDismiss.ts')
    expect(hook).toContain("window.addEventListener('pointerdown', onDown, true)")
    expect(hook).toContain("window.removeEventListener('pointerdown', onDown, true)")
    expect(hook).toContain("window.addEventListener('pointerover', onOver, true)")
    expect(hook).toContain("window.removeEventListener('pointerover', onOver, true)")
    expect(hook).toContain('rules.current.press(e.pointerType, insideCard, insideAnchor)')
    expect(hook).toContain('closeLive.current = onClose')
  })

  it('the placement hook watches the two boxes it measures', () => {
    const src = read('src/lib/popspot.ts')
    expect(src).toContain('new ResizeObserver(schedule)')
    expect(src).toContain('observer.observe(anchor.current)')
    expect(src).toContain('observer.observe(card.current)')
    expect(src).toContain('observer?.disconnect()')
    // The frame coalescing and first synchronous measure stay untouched.
    expect(src).toContain('sameSpot(prev, next)')
    expect(src).toContain('cancelAnimationFrame(frame)')
    expect(src.indexOf('    place()')).toBeLessThan(src.indexOf("window.addEventListener('resize'"))
  })

  it('a stall cancels the main run, and late beats cannot drive the window', () => {
    const app = read('src/lib/hooks/useReferenceSearch.ts')
    expect(app).toContain('if (watch.stalled()) {')
    expect(app).toContain('void runBoundCancel(() => window.api.cancelRefsIndex(),')
    expect(app).toContain('refsProgressIsCurrent(refsBuildRef.current, scopeRef.current)')
    expect(app).toContain("} else if (refsBuildOutcome(r) === 'busy') {")
    expect(app).toContain("setRefsError(translatorRef.current('上一次索引还在收尾，稍后点「重试」再读一次。'))")
    expect(app).toContain('refsBeatRef.current?.()')
    // The heartbeat wiring the older guard asserts is still there.
    expect(app).toContain('createProgressWatch(REFS_BUILD_STALL_MS)')
    expect(app).toContain('Promise.race([window.api.buildRefsIndex(), watch.expired])')
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain("'上一次索引还在收尾，稍后点「重试」再读一次。':")
  })

  it('the smoke run drives a synthetic touch leave and a tap outside', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('a synthetic leave after a touch keeps the card')
    expect(smoke).toContain('a tap outside the card dismisses it')
    expect(smoke).toContain('a real mouse leaving still dismisses the card')
    expect(smoke).toContain('new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"')
    expect(smoke).toContain('new MouseEvent("mouseout",{bubbles:true,relatedTarget:document.body})')
  })

  it('both pure modules are in the node project and the handoff names them', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/popoverDismiss.ts"')
    expect(config).toContain('"src/lib/refsBuildAnswer.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('popoverDismiss.ts')
    expect(handoff).toContain('ResizeObserver')
    expect(handoff).toContain('refsBuildAnswer.ts')
  })
})
