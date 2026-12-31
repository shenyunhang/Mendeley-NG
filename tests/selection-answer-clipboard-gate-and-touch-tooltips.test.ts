/**
 * Three answers to open edges on the details pane, the notes pane and touch.
 *
 * - App's two details cloud actions started under a row but had no epoch;
 *   a late answer cleared the new row's selection and put "this entry" lines
 *   under a paper that had nothing to do with the failure.
 * - `copying` looked like a pane-wide clipboard gate but only `copyRow` set
 *   it, so a "copy list" press left every button enabled for the whole IPC
 *   ceiling and a second press raced the clipboard.
 * - Hundreds of controls explain themselves with a native `title`, which a
 *   finger can never see; one delegated long-press rule gives them a surface.
 *
 * The pure rules are checked against the old models and against event grids
 * driven by a manual clock; the rest are source-level guards for the wiring,
 * the CSS, the dictionary, the whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createSelectionScope, selectionAnswer } from '../src/lib/selectionScope'
import { createClipboardGate } from '../src/lib/clipboardGate'
import {
  createTooltipPress,
  tooltipBox,
  tooltipPressIsEligible,
  tooltipPressWithinSlop,
  TOOLTIP_PRESS_MS,
  TOOLTIP_PRESS_SLOP,
  TOOLTIP_VISIBLE_MS,
  type TooltipTarget
} from '../src/lib/tooltipPress'
import { translate } from '../src/lib/i18n'
import type { TimeoutClock } from '../shared/clocks'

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

/** A clock whose time is advanced by hand. */
function manualClock() {
  let now = 0
  let seq = 0
  const jobs = new Map<number, { at: number; fn: () => void }>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const id = ++seq
      jobs.set(id, { at: now + ms, fn })
      return id
    },
    clear: (h) => { jobs.delete(h as number) },
    now: () => now
  }
  return {
    clock,
    tick(ms: number) {
      const target = now + ms
      for (;;) {
        const due = [...jobs.entries()]
          .filter(([, j]) => j.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at
        jobs.delete(due[0])
        due[1].fn()
      }
      now = target
    },
    armed: () => jobs.size
  }
}

describe('a late details answer belongs to the row it started under', () => {
  it('the old model always cleared the selection and always said "this entry"', () => {
    const oldAnswer = { clearSelection: true, mentionThis: true }
    expect(oldAnswer.clearSelection).toBe(true)
    expect(selectionAnswer('A', 0, 'A', 0)).toEqual(oldAnswer)
  })

  it('switching rows loses both rights, while the library edit is untouched', () => {
    expect(selectionAnswer('A', 0, 'B', 1)).toEqual({ clearSelection: false, mentionThis: false })
    expect(selectionAnswer('A', 0, 'A', 0)).toEqual({ clearSelection: true, mentionThis: true })
  })

  it('A -> B -> A is not the same as never having left A', () => {
    const scope = createSelectionScope()
    scope.switchTo('A')
    const at = scope.epoch()
    scope.switchTo('B')
    scope.switchTo('A')
    expect(selectionAnswer('A', at, scope.current(), scope.epoch()))
      .toEqual({ clearSelection: false, mentionThis: false })
    // A re-render of the same row does not advance the epoch.
    scope.switchTo('A')
    expect(selectionAnswer('A', at, scope.current(), scope.epoch()).clearSelection).toBe(false)
  })

  it('an epoch captured after the switch is current; a null selection is not', () => {
    const scope = createSelectionScope()
    expect(scope.current()).toBeNull()
    scope.switchTo('A')
    const at = scope.epoch()
    expect(scope.isCurrent('A', at)).toBe(true)
    scope.switchTo(null)
    expect(selectionAnswer('A', at, scope.current(), scope.epoch()).clearSelection).toBe(false)
    scope.switchTo('A')
    const fresh = scope.epoch()
    expect(selectionAnswer('A', fresh, scope.current(), scope.epoch())).toEqual({
      clearSelection: true, mentionThis: true
    })
  })

  it('a grid of switches agrees with the epoch invariant', () => {
    for (const path of ['AB', 'ABA', 'ABC', 'AA', 'A0A', '0A0']) {
      const scope = createSelectionScope()
      scope.switchTo('A')
      const at = scope.epoch()
      for (const c of path) scope.switchTo(c === '0' ? null : c)
      const answer = selectionAnswer('A', at, scope.current(), scope.epoch())
      // Only switches back to the same row keep the epoch (and the rights).
      const stayed = [...path].every((c) => c === 'A')
      expect(answer.clearSelection, path).toBe(stayed)
      expect(answer.mentionThis, path).toBe(stayed)
    }
  })
})

describe('one clipboard write owns the whole notes pane', () => {
  it('a second claim in the same tick is refused', () => {
    const gate = createClipboardGate()
    expect(gate.isBusy()).toBe(false)
    expect(gate.claim()).toBe(true)
    expect(gate.isBusy()).toBe(true)
    expect(gate.claim()).toBe(false)
    expect(gate.claim()).toBe(false)
    gate.release()
    expect(gate.isBusy()).toBe(false)
    expect(gate.claim()).toBe(true)
  })

  it('release is idempotent, so success and timeout share one exit', () => {
    const gate = createClipboardGate()
    gate.claim()
    gate.release()
    gate.release()
    expect(gate.isBusy()).toBe(false)
    expect(gate.claim()).toBe(true)
  })

  it('the old model let a list press start a second write', () => {
    let writes = 0
    let copying = false
    const oldPress = (list: boolean) => {
      if (list) writes++ // no claim at all
      else { copying = true; writes++ }
    }
    oldPress(false)
    oldPress(true)
    expect(writes).toBe(2)
    expect(copying).toBe(true)

    const gate = createClipboardGate()
    let accepted = 0
    const newPress = () => { if (gate.claim()) accepted++ }
    newPress()
    newPress()
    expect(accepted).toBe(1)
    gate.release()
    newPress()
    expect(accepted).toBe(2)
  })

  it('an interleaving grid never accepts two presses before a release', () => {
    for (const events of ['CCR', 'CCCR', 'CRCR', 'CRRC', 'RCR', 'CCRR']) {
      const gate = createClipboardGate()
      let live = 0
      let peak = 0
      for (const e of events) {
        if (e === 'C') { if (gate.claim()) live++ }
        else { gate.release(); live = 0 }
        peak = Math.max(peak, live)
      }
      expect(peak, events).toBeLessThanOrEqual(1)
    }
  })
})

describe('a long press is the touch equivalent of a hover', () => {
  const target = (x = 100, y = 100) => ({
    id: 7, type: 'touch', title: 'Open the paper', x, y
  })

  it('only non-mouse pointers are eligible', () => {
    expect(tooltipPressIsEligible('mouse')).toBe(false)
    expect(tooltipPressIsEligible('')).toBe(false)
    expect(tooltipPressIsEligible('touch')).toBe(true)
    expect(tooltipPressIsEligible('pen')).toBe(true)
  })

  it('the slop is inclusive and axis-wise', () => {
    const from = { x: 100, y: 100 }
    expect(tooltipPressWithinSlop(from, { x: 100 + TOOLTIP_PRESS_SLOP, y: 100 })).toBe(true)
    expect(tooltipPressWithinSlop(from, { x: 100, y: 100 - TOOLTIP_PRESS_SLOP })).toBe(true)
    expect(tooltipPressWithinSlop(from, { x: 100 + TOOLTIP_PRESS_SLOP + 1, y: 100 })).toBe(false)
    expect(tooltipPressWithinSlop(from, { x: 100, y: 100 - TOOLTIP_PRESS_SLOP - 1 })).toBe(false)
  })

  it('the bubble stays inside the window on a grid of corners', () => {
    const cases: [number, number, number, number][] = [
      [0, 0, 400, 300], [400, 300, 400, 300], [200, 150, 400, 300],
      [8, 8, 320, 240], [1000, 900, 400, 300]
    ]
    for (const [x, y, w, h] of cases) {
      const box = tooltipBox(x, y, w, h)
      expect(box.left, `${x}:${y}`).toBeGreaterThanOrEqual(8)
      expect(box.left, `${x}:${y}`).toBeLessThanOrEqual(Math.max(8, w - 288))
      expect(box.top, `${x}:${y}`).toBeGreaterThanOrEqual(8)
      expect(box.top, `${x}:${y}`).toBeLessThanOrEqual(Math.max(8, h - 72))
    }
  })

  it('an ordinary tap shows and hides nothing', () => {
    const clock = manualClock()
    const shown: TooltipTarget[] = []
    let hides = 0
    const press = createTooltipPress(clock.clock, (t) => shown.push(t), () => { hides++ })
    press.down(target())
    expect(clock.armed()).toBe(1)
    press.up(7)
    clock.tick(TOOLTIP_VISIBLE_MS + TOOLTIP_PRESS_MS)
    expect(shown).toEqual([])
    expect(hides).toBe(0)
    expect(clock.armed()).toBe(0)
  })

  it('a held press shows, lift keeps it readable, then it retires', () => {
    const clock = manualClock()
    const shown: TooltipTarget[] = []
    let hides = 0
    const press = createTooltipPress(clock.clock, (t) => shown.push(t), () => { hides++ })
    press.down({ ...target(), title: '  Open the paper  ' })
    clock.tick(TOOLTIP_PRESS_MS - 1)
    expect(shown).toEqual([])
    clock.tick(1)
    expect(shown).toEqual([{ title: 'Open the paper', x: 100, y: 100 }])
    press.up(7)
    expect(hides).toBe(0)
    clock.tick(TOOLTIP_VISIBLE_MS - 1)
    expect(hides).toBe(0)
    clock.tick(1)
    expect(hides).toBe(1)
    expect(clock.armed()).toBe(0)
  })

  it('mouse, empty title, drag past slop and a second pointer all stay quiet', () => {
    const cases = [
      (p: ReturnType<typeof createTooltipPress>) => p.down({ ...target(), type: 'mouse' }),
      (p: ReturnType<typeof createTooltipPress>) => p.down({ ...target(), title: '   ' }),
      (p: ReturnType<typeof createTooltipPress>) => {
        p.down(target())
        p.move({ id: 7, x: 100 + TOOLTIP_PRESS_SLOP + 1, y: 100 })
      },
      (p: ReturnType<typeof createTooltipPress>) => {
        p.down(target())
        p.down({ ...target(), id: 8 })
        p.cancel(8)
      }
    ]
    for (const run of cases) {
      const clock = manualClock()
      let shows = 0
      const press = createTooltipPress(clock.clock, () => { shows++ }, () => {})
      run(press)
      clock.tick(TOOLTIP_PRESS_MS + TOOLTIP_VISIBLE_MS)
      expect(shows).toBe(0)
      expect(clock.armed()).toBe(0)
    }
  })

  it('scroll, resize and unmount clear both timers and hide a shown bubble', () => {
    for (const exit of ['invalidate', 'dispose'] as const) {
      const clock = manualClock()
      let shows = 0
      let hides = 0
      const press = createTooltipPress(clock.clock, () => { shows++ }, () => { hides++ })
      press.down(target())
      clock.tick(TOOLTIP_PRESS_MS)
      expect(shows).toBe(1)
      press[exit]()
      expect(hides).toBe(1)
      expect(clock.armed()).toBe(0)
      clock.tick(TOOLTIP_VISIBLE_MS)
      expect(hides).toBe(1)
    }
  })

  it('a second press after a full cycle can show again', () => {
    const clock = manualClock()
    let shows = 0
    const press = createTooltipPress(clock.clock, () => { shows++ }, () => {})
    for (let i = 0; i < 3; i++) {
      press.down({ ...target(), id: i })
      clock.tick(TOOLTIP_PRESS_MS)
      press.up(i)
      clock.tick(TOOLTIP_VISIBLE_MS)
    }
    expect(shows).toBe(3)
  })
})

describe('wiring, dictionary, CSS, whitelist and handoff', () => {
  it('App owns one selection scope and asks it before every late write', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createSelectionScope } from '../selectionScope'")
    expect(app).toContain("import { selectionAnswer } from '../selectionScope'")
    expect(app).toContain('const selScope = useRef(createSelectionScope())')
    expect(app).toContain('selScope.current.switchTo(selId)')
    expect(app).toContain('const at = selScope.current.epoch()')
    expect(app).toContain('if (answerFor().clearSelection) setSelId(null)')
    expect(app).toContain('answerFor().mentionThis')
    expect(app).toContain('window.api.trashDoc(id), IPC_CLOUD_ACTION_TIMEOUT_MS')
    // The library edit still happens on a switched row.
    expect(app).toContain('filterDocumentAnswer(docs, (x) => x.id === id)')
  })

  it('the selection-free failure line names the paper it is about', () => {
    const app = read('src/lib/hooks/useDocumentActions.ts')
    const key = '移入回收站失败：云端没有确认，「{title}」可能还在库里。'
    expect(app).toContain(key)
    expect(read('src/lib/i18n.ts')).toContain(key)
    expect(translate('en', key)).toContain('{title}')
    expect(app).toContain('{ title }')
  })

  it('both notes copy paths claim and release the same pane-wide gate', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain("import { createClipboardGate } from '../lib/clipboardGate'")
    expect(notes).toContain('useMemo(() => createClipboardGate(), [])')
    expect((notes.match(/clipboardGate\.claim\(\)/g) ?? []).length).toBe(2)
    expect((notes.match(/clipboardGate\.release\(\)/g) ?? []).length).toBe(2)
    expect((notes.match(/if \(aliveRef\.current\) setCopying\(false\)/g) ?? []).length).toBe(2)
    expect(notes).toContain('}, [clipboardGate, onCopy, tr, onErr, flashCopied])')
    const button = notes.slice(
      notes.indexOf("title={tr('把当前筛选出来的标注文本复制到剪贴板')}"),
      notes.indexOf("{copied ?? tr('复制列表')}")
    )
    expect(button).toContain('disabled={copying || !rows.length}')
    expect(button).toContain('aria-busy={copying}')
    expect(button).toContain('setCopying(true)')
    expect(button).toContain('raceWithTimeout(')
    expect(button).toContain('unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
  })

  it('the tooltip listener observes only, and the bubble cannot take a pointer', () => {
    const app = readAppSource(read)
    const comp = read('src/components/TouchTooltip.tsx')
    expect(app).toContain("import TouchTooltip from './TouchTooltip'")
    expect(app).toContain('<TouchTooltip />')
    expect(comp).toContain("document.addEventListener('pointerdown', onDown, true)")
    expect(comp).toContain("document.addEventListener('pointercancel', onCancel, true)")
    expect(comp).toContain("document.addEventListener('scroll', scrollInvalidate.schedule, true)")
    expect(comp).toContain('const scrollInvalidate = createFrameSchedule(')
    expect(comp).toContain('scrollInvalidate.dispose()')
    expect(comp).toContain('press.dispose()')
    expect(comp).toContain('if (e.pointerType === \'mouse\') return')
    expect(comp).toContain('role="tooltip"')
    expect(comp).not.toContain('preventDefault(')
    expect(comp).not.toContain('stopPropagation(')
    const css = read('src/styles/overlays.css')
    expect(css).toContain('pointer-events: none;')
    expect(css).toContain('overflow-wrap: anywhere;')
    expect(css).toContain('max-width: 280px;')
  })

  it('the three new pure rules are in the node whitelist and the handoff', () => {
    const whitelist = read('tsconfig.node.json')
    for (const p of [
      'src/lib/selectionScope.ts', 'src/lib/clipboardGate.ts', 'src/lib/tooltipPress.ts'
    ]) expect(whitelist).toContain(`"${p}"`)
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('lib/selectionScope.ts')
    expect(handoff).toContain('lib/clipboardGate.ts')
    expect(handoff).toContain('lib/tooltipPress.ts')
  })
})
