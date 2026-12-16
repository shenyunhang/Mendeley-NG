/**
 * Three boundaries the last pass left open, each with a pure rule underneath.
 *
 * - The pane splitter and the column grips declared `touch-action: none` but
 *   were driven by compatibility mouse events. `dragPointer.ts` gives one
 *   pointer id ownership of the whole drag.
 * - Those handles are seven pixels wide. The seventh coarse-pointer pass
 *   grows only their invisible answer area, leaving the layout boxes alone.
 * - The two long index builds read `Date.now()` for their progress budget.
 *   A corrected system clock makes `now - lastPing` negative and the bar
 *   goes quiet while the build continues.
 *
 * The pure rules are checked against the old behaviour and against event
 * grids; the rest are source-level guards for the wiring, the smoke driver,
 * the touch targets, the compiler whitelist and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  dragEndOwns,
  dragPointerOwns,
  dragStartAllowed
} from '../src/lib/dragPointer'
import { progressAllowed } from '../shared/indexedFileRules'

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

/** The old hook: any primary-button press starts a drag, and every window
 *  mousemove / mouseup it receives while `on` steers or ends it. */
const oldStartAllowed = (button: number): boolean => button === 0
const oldMoveSteers = (buttons: number): boolean => Boolean(buttons & 1)

describe('one pointer owns the horizontal drag', () => {
  it('agrees with the old mouse-only start gate', () => {
    for (const type of ['mouse', 'touch', 'pen', '']) {
      for (const button of [-1, 0, 1, 2]) {
        expect(dragStartAllowed(type, button, null), `${type}/${button}`).toBe(
          type === 'mouse' ? oldStartAllowed(button) : true
        )
      }
    }
  })

  it('the old hook could not refuse a second finger', () => {
    // The detector is real: the old gate answers true for a primary press
    // even though another drag is already in flight.
    expect(oldStartAllowed(0)).toBe(true)
    for (const type of ['touch', 'pen', 'mouse', '']) {
      for (const button of [0, 1]) {
        expect(dragStartAllowed(type, button, 7), `${type}/${button}`).toBe(false)
      }
    }
    expect(dragStartAllowed('mouse', 2, null)).toBe(false)
    expect(dragStartAllowed('touch', 2, null)).toBe(true)
  })

  it('only the owning id steers, and a lost button still ends a mouse drag', () => {
    for (const active of [null, 1, 7]) {
      for (const id of [0, 1, 7]) {
        expect(dragPointerOwns(active, id), `${active}/${id}`).toBe(
          active !== null && active === id
        )
      }
    }
    for (const buttons of [0, 1, 2, 3]) {
      expect(oldMoveSteers(buttons)).toBe(Boolean(buttons & 1))
    }
  })

  it('an id-less end always wins, a second finger never does', () => {
    for (const active of [null, 1, 7]) {
      expect(dragEndOwns(active, undefined), `${active}/blur`).toBe(true)
      for (const id of [0, 1, 7]) {
        expect(dragEndOwns(active, id), `${active}/${id}`).toBe(
          active !== null && active === id
        )
      }
    }
  })

  it('a whole event grid leaves the first finger in charge', () => {
    interface Beat { id: number; type: string; buttons: number; end?: boolean; blur?: boolean }
    const beats: Beat[] = [
      { id: 1, type: 'touch', buttons: 1 },
      { id: 2, type: 'touch', buttons: 1 },
      { id: 1, type: 'touch', buttons: 1 },
      { id: 2, type: 'touch', buttons: 0, end: true },
      { id: 1, type: 'touch', buttons: 1 },
      { id: 1, type: 'touch', buttons: 1, blur: true },
      { id: 1, type: 'touch', buttons: 1 }
    ]
    // The first finger has already pressed: dragStartAllowed('touch', 0, null).
    let active: number | null = 1
    const seen: string[] = []
    for (const b of beats) {
      if (active === null) {
        seen.push('idle')
        continue
      }
      if (b.blur || b.end) {
        if (dragEndOwns(active, b.blur ? undefined : b.id)) {
          active = null
          seen.push('end')
        } else seen.push('held')
        continue
      }
      if (dragPointerOwns(active, b.id)) {
        if (b.type === 'mouse' && !oldMoveSteers(b.buttons)) {
          active = null
          seen.push('end')
        } else seen.push('move')
      } else seen.push('ignored')
    }
    expect(active).toBeNull()
    expect(seen).toEqual(['move', 'ignored', 'move', 'held', 'move', 'end', 'idle'])
  })
})

describe('the hook and its three call sites answer the pointer', () => {
  const hook = () => read('src/lib/useDragX.ts')

  it('listens to pointer events and releases every listener with the same handler', () => {
    const src = hook()
    for (const name of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
      expect(src, name).toContain(`window.addEventListener('${name}', `)
      expect(src, name).toContain(`window.removeEventListener('${name}', `)
    }
    expect(src).toContain("window.addEventListener('blur', up)")
    expect(src.indexOf("window.addEventListener('blur', up)"))
      .toBeLessThan(src.indexOf('document.body.classList.add'))
    expect(src).toContain("window.removeEventListener('pointercancel', up)")
    expect(src).toContain('if (!(e.buttons & 1)) {')
    expect(src).not.toContain("addEventListener('mousemove'")
    expect(src).not.toContain("addEventListener('mouseup'")
  })

  it('captures without letting a synthetic pointer break the start', () => {
    const src = hook()
    expect(src).toContain('dragStartAllowed(e.pointerType, e.button, activeId.current)')
    expect(src).toContain('dragPointerOwns(activeId.current, e.pointerId)')
    expect(src).toContain('dragEndOwns(activeId.current, id)')
    expect(src).toContain('e.currentTarget.setPointerCapture(e.pointerId)')
    expect(src).toContain('activeId.current = null')
    expect(src).toContain('requestAnimationFrame(flush)')
    expect(src).toContain('cancelAnimationFrame(queued)')
  })

  it('both handles now start the shared hook on pointerdown', () => {
    expect(read('src/components/Splitter.tsx')).toContain('onPointerDown={start}')
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('const startColDrag = (e: React.PointerEvent, c: ColumnDef) => {')
    expect(table).toContain('const startColMove = (e: React.PointerEvent, c: ColumnDef) => {')
    expect(table).toContain('onPointerDown={(e) => startColMove(e, c)}')
    expect(table).toContain('onPointerDown={(e) => {')
    expect(table).not.toContain('onMouseDown={(e) => startColMove(e, c)}')
    expect(table).toContain('const { on: dragging, start } = useDragX(')
    expect(table).toContain('const { on: moving, start: startMove } = useDragX(')
  })

  it('the smoke driver dispatches the events the hook listens to', () => {
    const smoke = read('electron/main/smoke.ts')
    const block = smoke.slice(
      smoke.indexOf('const drag = async (which: number, dx: number) => {'),
      smoke.indexOf('// Both edges are reset first.')
    )
    expect(block).toContain('new PointerEvent("pointerdown"')
    expect(block).toContain('new PointerEvent("pointermove"')
    expect(block).toContain('new PointerEvent("pointerup"')
    expect(block).toContain('pointerId:1,pointerType:"mouse"')
    expect(block).toContain('buttons:1')
    expect(block).not.toContain('new MouseEvent("mousedown"')
    expect(block).not.toContain('new MouseEvent("mousemove"')
  })

  it('the column width and column order drivers speak the same pointer language', () => {
    const smoke = read('electron/main/smoke.ts')
    for (const marker of ['const pressCol = async', 'const pressMove = async']) {
      const block = smoke.slice(smoke.indexOf(marker), smoke.indexOf(marker) + 2200)
      expect(block, marker).toContain('new PointerEvent("pointerdown"')
      expect(block, marker).toContain('new PointerEvent("pointermove"')
      expect(block, marker).toContain('new PointerEvent("pointerup"')
      expect(block, marker).toContain('pointerId:1,pointerType:"mouse"')
    }
    expect(smoke).not.toContain('new MouseEvent("mousemove"')
    expect(smoke).not.toContain('new MouseEvent("mouseup"')
    // The body presses that dismiss overlays are pointer presses now: the row
    // menu's `mousedown` was the last mouse-shaped window listener, and a
    // long press that reopens it never produces a compatibility mouse event.
    expect(smoke).not.toContain('new MouseEvent("mousedown"')
    expect((smoke.match(/new PointerEvent\("pointerdown",\{bubbles:true,pointerType:/g) ?? []).length)
      .toBeGreaterThanOrEqual(3)
  })
})

describe('the two drag handles are reachable by a finger', () => {
  it('both already stop the browser from stealing the gesture', () => {
    const panes = read('src/styles/panes.css')
    for (const [selector, size] of [
      ['.splitter {', 'flex: 0 0 7px;'],
      ['.col-grip {', 'width: 7px;']
    ] as [string, string][]) {
      const rule = panes.slice(panes.indexOf(selector)).split('}')[0]!
      expect(rule, selector).toContain('touch-action: none;')
      expect(rule, selector).toContain(size)
    }
    expect(panes.slice(panes.indexOf('.splitter::after {')).split('}')[0]!)
      .toContain('inset: 0 -2px;')
  })

  it('coarse pointers get a 44px answer area without moving the layout boxes', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = block.slice(block.indexOf('/* Seventh pass'), block.indexOf('/* Eighth pass'))
    expect(added).toContain('.splitter::after {')
    expect(added).toContain('inset: 0 -19px;')
    expect(added).toContain('.col-grip::after {')
    expect(added).toContain("content: '';")
    expect(added).toContain('position: absolute;')
    expect(added).toContain('inset: 0 0 0 -37px;')
    expect(added).toContain('.col-head > div {')
    expect(added).toContain('min-height: 44px;')
    // 7px + 2 * 19px = 45px, and 37px + 7px = 44px.
    expect(7 + 2 * 19).toBeGreaterThanOrEqual(44)
    expect(37 + 7).toBeGreaterThanOrEqual(44)
    // The new group must not disturb the six earlier groups' shape.
    expect(block.slice(0, block.indexOf('/* Seventh pass')))
      .toContain('.cite-pop-head button {')
    expect(added).not.toContain('flex: 0 0')
    expect(added).not.toContain('min-width: 44px')
  })

  it('a clipped header cell keeps the grip answer area inside itself', () => {
    const table = read('src/styles/table.css')
    expect(table.slice(table.indexOf('.col-head > div {')).split('}')[0]!)
      .toContain('overflow: hidden;')
    expect(read('src/styles/first-run.css')).toContain('A header cell has overflow: hidden')
  })
})

describe('a corrected wall clock cannot silence a long build', () => {
  const oldRule = (last: number, now: number, minMs: number, force: boolean): boolean =>
    force || now - last >= minMs

  it('ordinary forward beats still obey the same budget', () => {
    const times = [0, 1, 199, 200, 201, 299, 300, 301, 1000, 10000]
    for (const last of times) {
      for (const now of times.filter((n) => n >= last)) {
        for (const minMs of [200, 300, 2000]) {
          for (const force of [false, true]) {
            expect(progressAllowed(last, now, minMs, force), `${last}/${now}/${minMs}/${force}`)
              .toBe(oldRule(last, now, minMs, force))
          }
        }
      }
    }
  })

  it('the old rule went quiet for exactly the beats that matter', () => {
    for (const [last, now] of [[10000, 9000], [10000, 0], [5000, 4999], [1, 0]] as [number, number][]) {
      expect(oldRule(last, now, 200, false), `${last}/${now}`).toBe(false)
      expect(progressAllowed(last, now, 200), `${last}/${now}`).toBe(true)
      expect(progressAllowed(last, now, 2000), `${last}/${now}`).toBe(true)
      expect(progressAllowed(last, now, 300), `${last}/${now}`).toBe(true)
    }
    expect(progressAllowed(9000, 9000, 200)).toBe(false)
    expect(progressAllowed(9000, 9100, 200)).toBe(false)
    expect(progressAllowed(9000, 9200, 200)).toBe(true)
    expect(progressAllowed(10000, 0, 2000, true)).toBe(true)
  })

  it('a broken budget keeps the old answer instead of publishing every beat', () => {
    expect(oldRule(9000, 9100, Number.NaN, false)).toBe(false)
    expect(progressAllowed(9000, 9100, Number.NaN)).toBe(false)
    expect(progressAllowed(9000, 9100, -5)).toBe(true)
  })

  it('both indexes still ask the one shared rule for progress and checkpoints', () => {
    const shared = read('shared/indexedFileRules.ts')
    expect(shared).toContain('now < lastPing || now - lastPing >= minMs')
    expect(shared).toContain('that went backwards cannot prove')
    for (const file of ['electron/main/refsindex.ts', 'electron/main/fulltext.ts']) {
      const src = read(file)
      expect(src, file).toContain('progressAllowed(')
      expect(src, file).not.toContain('now - lastPing >=')
    }
    expect(read('src/lib/progressWatch.ts')).toContain('createProgressWatch(')
  })
})

describe('the new module is in the compiler and the handoff', () => {
  it('the pure rule is included in the node project', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/dragPointer.ts"')
  })

  it('the handoff names the ownership rule and the coarse pass', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('dragPointer.ts')
    expect(handoff).toContain('lostpointercapture')
    expect(handoff).toContain('第七批')
  })
})
