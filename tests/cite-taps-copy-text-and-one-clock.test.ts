/**
 * Three boundaries the last pass left open, each with a pure rule underneath.
 *
 * - The citation card was a mouse-only surface. A touch press synthesised a
 *   hover and a click: the card flickered for 260ms and the reader was thrown
 *   to the reference list. `citeTap.ts` pins the card to a stable marker key.
 * - The card had no way to hand an entry to a draft. `citeCardText.ts` owns
 *   the one answer for what 复制 puts on the clipboard.
 * - Three timeout rules each declared the same clock interface and built the
 *   same setTimeout adapter. `shared/clocks.ts` is that clock now.
 *
 * The pure rules are checked against the old behaviour and against event
 * grids; the rest are source-level guards for the wiring, the two palettes of
 * touch targets, the dictionary, the whitelist and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  citeHotspotKey,
  citeHoverTakesOver,
  citeTapBlocksJump,
  citeTapDecision,
  createCiteTapController,
  isTouchPointer,
  type CiteTapDecision
} from '../src/lib/citeTap'
import { citeCardCopyText } from '../src/lib/citeCardText'
import { realTimeoutClock, type TimeoutClock } from '../shared/clocks'
import { raceWithTimeout } from '../src/lib/ipcTimeout'
import { createFlashMessage } from '../src/lib/flash'
import { createProgressWatch } from '../src/lib/progressWatch'
import { makeTranslator } from '../src/lib/i18n'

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

/** The old chain: a press is a mouse enter followed by a click. No card can
 *  survive, and every press turns to the list. */
function oldMouseOnlyAnswer(events: { pointer: string; anchor: string }[]): string[] {
  return events.map(() => 'jump')
}

function newTapAnswer(events: { pointer: string; anchor: string }[]): string[] {
  const ctrl = createCiteTapController()
  return events.map((e) => {
    const d = ctrl.tap(e.pointer, e.anchor)
    if (ctrl.blocksJump(e.anchor)) return 'card'
    return d === 'dismiss' ? 'jump' : 'hover'
  })
}

describe('a finger gets a card it can actually read', () => {
  it('only touch needs the tap rule', () => {
    expect(isTouchPointer('touch')).toBe(true)
    for (const kind of ['mouse', 'pen', '', undefined]) {
      expect(isTouchPointer(kind), String(kind)).toBe(false)
    }
  })

  it('a marker key is stable and unique across pages, marks and rects', () => {
    expect(citeHotspotKey(3, 1, 2)).toBe('3:1:2')
    expect(citeHotspotKey(3, 1, 2)).toBe(citeHotspotKey(3, 1, 2))
    const keys = new Set<string>()
    for (let page = 1; page <= 4; page++) {
      for (let mark = 0; mark < 3; mark++) {
        for (let rect = 0; rect < 3; rect++) keys.add(citeHotspotKey(page, mark, rect))
      }
    }
    expect(keys.size).toBe(36)
  })

  it('the decision rule matches an explicit pointer by pinned by anchor grid', () => {
    const table: [string | undefined, string | null, string, CiteTapDecision][] = [
      [undefined, null, 'a', 'mouse'],
      ['mouse', null, 'a', 'mouse'],
      ['pen', 'a', 'a', 'mouse'],
      ['touch', null, 'a', 'pin'],
      ['touch', 'a', 'a', 'dismiss'],
      ['touch', 'a', 'b', 'replace'],
      ['touch', 'b', 'a', 'replace']
    ]
    for (const [pointer, pinned, anchor, want] of table) {
      expect(citeTapDecision(pointer, pinned, anchor), `${pointer}/${pinned}/${anchor}`).toBe(want)
    }
  })

  it('only a real pointer on a different marker takes over a pinned card', () => {
    expect(citeHoverTakesOver(undefined, 'a', 'b')).toBe(true)
    expect(citeHoverTakesOver('mouse', 'a', 'b')).toBe(true)
    expect(citeHoverTakesOver(undefined, 'a', 'a')).toBe(false)
    expect(citeHoverTakesOver('touch', 'a', 'b')).toBe(false)
    expect(citeHoverTakesOver(undefined, null, 'b')).toBe(false)
  })

  it('the click echo is blocked only for the marker that is pinned', () => {
    expect(citeTapBlocksJump('a', 'a')).toBe(true)
    expect(citeTapBlocksJump('a', 'b')).toBe(false)
    expect(citeTapBlocksJump(null, 'a')).toBe(false)
  })

  it('a second press on the same marker dismisses and lets the click through', () => {
    const ctrl = createCiteTapController()
    expect(ctrl.tap('touch', 'a')).toBe('pin')
    expect(ctrl.pinned()).toBe('a')
    expect(ctrl.blocksJump('a')).toBe(true)
    expect(ctrl.tap('touch', 'a')).toBe('dismiss')
    expect(ctrl.pinned()).toBe(null)
    expect(ctrl.blocksJump('a')).toBe(false)
  })

  it('a different marker replaces the card and a mouse takes over', () => {
    const ctrl = createCiteTapController()
    ctrl.tap('touch', 'a')
    expect(ctrl.tap('touch', 'b')).toBe('replace')
    expect(ctrl.pinned()).toBe('b')
    ctrl.hover(undefined, 'a')
    expect(ctrl.pinned()).toBe(null)
    ctrl.tap('touch', 'c')
    ctrl.hover(undefined, 'c')
    expect(ctrl.pinned()).toBe('c')
    ctrl.clear()
    expect(ctrl.pinned()).toBe(null)
    expect(ctrl.tap('touch', 'd')).toBe('pin')
  })

  it('a mouse press never pins, and a hover cannot keep a finger card alive', () => {
    const ctrl = createCiteTapController()
    expect(ctrl.tap('pen', 'a')).toBe('mouse')
    expect(ctrl.pinned()).toBe(null)
    ctrl.tap('touch', 'a')
    ctrl.hover('touch', 'b')
    expect(ctrl.pinned()).toBe('a')
  })

  it('a touch run keeps its card where the old mouse-only chain jumped away', () => {
    const events = [
      { pointer: 'touch', anchor: '3:0:0' },
      { pointer: 'touch', anchor: '3:0:0' },
      { pointer: 'touch', anchor: '3:1:0' }
    ]
    expect(oldMouseOnlyAnswer(events)).toEqual(['jump', 'jump', 'jump'])
    expect(newTapAnswer(events)).toEqual(['card', 'jump', 'card'])
  })
})

describe('复制 has one answer for what a citation is', () => {
  it('an empty or missing card copies nothing', () => {
    expect(citeCardCopyText([])).toBe('')
    expect(citeCardCopyText(null)).toBe('')
    expect(citeCardCopyText(undefined)).toBe('')
    expect(citeCardCopyText([{ n: 3, text: '   ' }])).toBe('')
  })

  it('one entry keeps its number and collapses text-layer whitespace', () => {
    expect(citeCardCopyText([{ n: 3, text: '  Sohn  et al.\n 2020  ' }]))
      .toBe('[3] Sohn et al. 2020')
  })

  it('a marker naming several entries copies one line per entry, in order', () => {
    const items = [
      { n: 27, text: 'First entry' },
      { n: 39, text: 'Second\nentry' },
      { n: 25, text: 'Third entry' }
    ]
    expect(citeCardCopyText(items)).toBe(
      '[27] First entry' + '\n' + '[39] Second entry' + '\n' + '[25] Third entry'
    )
    // The naive flatten lost the numbers that say which entry was pasted.
    expect(items.map((x) => x.text.replace(/\s+/g, ' ').trim()).join('\n'))
      .not.toBe(citeCardCopyText(items))
  })

  it('broken PDF data is dropped rather than pasted as undefined', () => {
    const broken = [
      { n: 0, text: 'zero' },
      { n: Number.NaN, text: 'not a number' },
      { n: 2, text: '' },
      { n: 3, text: 'kept' },
      { n: -1, text: 'negative' },
      { n: 4.7, text: 'rounded' }
    ]
    expect(citeCardCopyText(broken)).toBe('[3] kept' + '\n' + '[4] rounded')
  })

  it('a missing object in the row cannot throw', () => {
    expect(citeCardCopyText([null as never, { n: 8, text: 'eight' }])).toBe('[8] eight')
  })
})

describe('one clock shape drives all three timer rules', () => {
  const manualClock = () => {
    let next = 1
    let now = 0
    const timers = new Map<number, { at: number; fn: () => void }>()
    const clock: TimeoutClock = {
      set: (fn, ms) => {
        const id = next++
        timers.set(id, { at: now + ms, fn })
        return id
      },
      clear: (h) => timers.delete(h as number),
      now: () => now
    }
    return {
      clock,
      advance(ms: number) {
        now += ms
        for (const [id, t] of [...timers]) {
          if (t.at > now) continue
          timers.delete(id)
          t.fn()
        }
      },
      pending: () => timers.size
    }
  }

  it('the real clock is a pair of functions with no DOM or Node surface', () => {
    expect(typeof realTimeoutClock.set).toBe('function')
    expect(typeof realTimeoutClock.clear).toBe('function')
  })

  it('raceWithTimeout answers with the work and clears its own timer', async () => {
    const c = manualClock()
    await expect(raceWithTimeout(Promise.resolve('ok'), 100, undefined, c.clock)).resolves.toBe('ok')
    expect(c.pending()).toBe(0)
  })

  it('raceWithTimeout rejects when the shared clock runs past the ceiling', async () => {
    const c = manualClock()
    const p = raceWithTimeout(new Promise<string>(() => {}), 100, undefined, c.clock)
    c.advance(100)
    await expect(p).rejects.toThrow('timeout')
    expect(c.pending()).toBe(0)
  })

  it('createFlashMessage shows and clears through the shared clock', () => {
    const c = manualClock()
    const seen: (string | null)[] = []
    const fm = createFlashMessage<string>((v) => seen.push(v), c.clock)
    fm.flash('copied', 200)
    expect(seen).toEqual(['copied'])
    expect(c.pending()).toBe(1)
    c.advance(200)
    expect(seen).toEqual(['copied', null])
    expect(c.pending()).toBe(0)
  })

  it('createProgressWatch re-arms the same shared clock on every beat', async () => {
    const c = manualClock()
    const watch = createProgressWatch(100, c.clock)
    for (let i = 0; i < 5; i++) {
      c.advance(90)
      watch.beat()
    }
    expect(watch.beats()).toBe(5)
    expect(watch.stalled()).toBe(false)
    c.advance(100)
    await expect(watch.expired).rejects.toThrow('未在')
    expect(watch.stalled()).toBe(true)
    watch.stop()
    expect(c.pending()).toBe(0)
  })

  it('the three local clock copies are gone', () => {
    for (const file of [
      'src/lib/ipcTimeout.ts', 'src/lib/flash.ts', 'src/lib/progressWatch.ts'
    ]) {
      const src = read(file)
      expect(src, file).toContain('realTimeoutClock')
      expect(src, file).not.toContain('const realClock')
    }
    expect(read('src/lib/ipcTimeout.ts')).toContain('export type { TimeoutClock }')
    expect(read('src/lib/flash.ts')).toContain('export type FlashClock = TimeoutClock')
    expect(read('shared/clocks.ts')).toContain('export interface TimeoutClock')
  })
})

describe('the reader wires the tap rule, the copy button and the close exit', () => {
  const viewer = () => read('src/components/PdfViewer.tsx')

  it('the hotspot has a stable key and a pointer press', () => {
    const src = viewer()
    expect(src).toContain('const key = citeHotspotKey(n, i, j)')
    expect(src).toContain('onPointerDown={(e) => onCiteDown(e, key, m)}')
    expect(src).toContain('onMouseEnter={(e) => onCiteEnter(m, e.currentTarget, key)}')
    expect(src).toContain('onMouseLeave={dropCite}')
    expect(src).toContain('onFocus={(e) => showCite(m, e.currentTarget)}')
    expect(src).toContain('onBlur={dropCite}')
  })

  it('the click echo is held while the card is pinned', () => {
    const src = viewer()
    const at = src.indexOf('if (onCiteBlocksJump(key)) return')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 120)).toContain('revealRef.current(refPage)')
    expect(src).toContain('citeLive.current.blocksJump(key)')
  })

  it('the pin cannot outlive its card or its outside listener', () => {
    const src = viewer()
    expect(src).toContain("if (cite) return")
    expect(src).toContain("document.addEventListener('pointerdown', onOutside, true)")
    expect(src).toContain("document.removeEventListener('pointerdown', onOutside, true)")
    expect(src).toContain("target.closest('.cite-hot')")
    expect(src).toContain('closeCiteRef.current()')
  })

  it('Escape and focus keep their old shape', () => {
    const src = viewer()
    expect(src.match(/onFocus=\{keepCite\}/g)).toHaveLength(1)
    const branches = src.split("if (e.key === 'Escape') {").slice(1)
      .filter((b) => b.slice(0, 400).includes('closeCite()'))
    expect(branches).toHaveLength(2)
    expect(src).toContain('aria-label={t(\'引文预览\')}')
  })

  it('the card offers 复制 and a close button only when pinned', () => {
    const src = viewer()
    expect(src).toContain('className="cite-pop-head"')
    expect(src).toContain('className="cite-copy"')
    expect(src).toContain('void copyCiteItems(cite.items)')
    expect(src).toContain('{citePinned && (')
    expect(src).toContain('className="cite-close"')
    expect(src).toContain("aria-label={t('关闭引文预览')}")
  })

  it('a refused clipboard write is a status line, not a false success', () => {
    const src = viewer()
    expect(src).toContain('citeCardCopyText(items)')
    expect(src).toContain('window.api.copyText(text)')
    expect(src.slice(src.indexOf('const copyCiteItems'), src.indexOf('const citeLive')))
      .toContain("'复制失败'")
    expect(src).toContain("setMsg(t('已复制'))")
  })
})

describe('the real window answers a finger the same way', () => {
  const smoke = () => read('electron/main/smoke.ts')

  it('the citation section dispatches a touch press and its compatibility events', () => {
    const src = smoke()
    const block = src.slice(src.indexOf('const TOUCH_CITE ='), src.indexOf('const marking ='))
    expect(block).toContain('new PointerEvent("pointerdown"')
    expect(block).toContain('pointerType:"touch"')
    expect(block).toContain('new MouseEvent("mouseover"')
    expect(block).toContain('h[0].click()')
    expect(block).toContain('p.querySelector(".cite-close")')
    expect(block).toContain('p.querySelector(".cite-copy")')
  })

  it('the press must not turn to the list, and the close button takes the card down', () => {
    const src = smoke()
    expect(src).toContain('afterClick.page === touchStart.from')
    expect(src).toContain('const PINNED =')
    expect(src).toContain('a touch press pins the citation card')
    expect(src).toContain('the pinned card has its own close button')
    expect(src).toContain('const CLOSE_CITE =')
  })
})

describe('the two new surfaces are legible on every pointer', () => {
  const css = () => read('src/styles/first-run.css')

  it('the card buttons share the 26px floor and type scale', () => {
    const rule = css().slice(css().indexOf('.cite-pop-head {'), css().indexOf('/* ---- shared polish ---- */'))
    expect(rule).toContain('.cite-pop-head button')
    expect(rule).toContain('min-height: 26px')
    expect(rule).toContain('font-size: var(--fs-sm)')
    expect(rule).toContain('.cite-close {')
    expect(rule).toContain('width: 26px')
  })

  it('coarse pointers get both dimensions on the card buttons', () => {
    const block = css().slice(css().indexOf('@media (pointer: coarse)'))
    const added = block.slice(block.indexOf('.cite-pop-head button {'))
    expect(added).toContain('min-height: 44px')
    expect(added).toContain('min-width: 44px')
  })

  it('both languages name the close action and reuse the existing copy words', () => {
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(zh('关闭引文预览')).toBe('关闭引文预览')
    expect(en('关闭引文预览')).toBe('Close citation preview')
    expect(en('复制引文')).toBe('Copy citation')
    expect(en('已复制')).toBe('Copied')
    expect(en('复制失败')).toBe('Could not copy')
  })

  it('the new pure rules are in the node whitelist', () => {
    const cfg = read('tsconfig.node.json')
    expect(cfg).toContain('"src/lib/citeTap.ts"')
    expect(cfg).toContain('"src/lib/citeCardText.ts"')
    expect(cfg).toContain('"shared/**/*.ts"')
  })

  it('the handoff records the three boundaries', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('createCiteTapController')
    expect(handoff).toContain('citeCardCopyText')
    expect(handoff).toContain('realTimeoutClock')
  })
})
