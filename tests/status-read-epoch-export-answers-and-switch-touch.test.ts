/**
 * Three answers to the last pass's open edges, each with a pure rule underneath.
 *
 * - Five doors publish the full-text status; a plain `ftStatus()` read had no
 *   generation, so a slow read could roll the bar back over a running build,
 *   and the Settings refresh was swallowed by the view gate entirely.
 * - The export menu walked the filtered view twice on every keystroke to
 *   answer two booleans, and its progress listener outlived a dead tree.
 * - The two switches that decide whether the app downloads gigabytes
 *   unattended were still 16px boxes on a one-line label for a fingertip.
 *
 * The pure rules are checked against the old models and against event grids;
 * the rest are source-level guards for the wiring, the CSS, the whitelist and
 * the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createFtStatusReadEpoch,
  ftStatusReadMayPublish,
  ftStatusReadMayReportFailure,
  type FtStatusReadEpoch
} from '../src/lib/ftStatusRead'
import { exportAvailability } from '../src/lib/exportAvailability'
import { createExportRunLife, type ExportRunLife } from '../src/lib/exportRunLife'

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

type StatusEvent =
  | { kind: 'read'; id: number; outside?: boolean }
  | { kind: 'progress'; id: number }
  | { kind: 'answer'; id: number }
  | { kind: 'leave' }

/** The old reader: no generation, and the view gate sits on the answer. Only
 *  progress overwrites whatever a pane read says, never the other way round. */
function oldStatusBar(events: StatusEvent[]): number {
  let onFulltext = true
  let shown = 0
  for (const e of events) {
    if (e.kind === 'leave') onFulltext = false
    else if (e.kind === 'progress') shown = e.id
    else if (e.kind === 'answer' && onFulltext) shown = e.id
  }
  return shown
}

/** The new reader: a claim at read time, one observation per real progress,
 *  and an explicit outside-view opt-in for the Settings door. */
function newStatusBar(events: StatusEvent[], epoch: FtStatusReadEpoch | null): number {
  const claims = new Map<number, number>()
  const outside = new Set<number>()
  let onFulltext = true
  let shown = 0
  for (const e of events) {
    if (e.kind === 'leave') onFulltext = false
    else if (e.kind === 'read') {
      claims.set(e.id, epoch ? epoch.claim() : 0)
      if (e.outside) outside.add(e.id)
    } else if (e.kind === 'progress') {
      epoch?.observe()
      shown = e.id
    } else {
      const mine = claims.get(e.id) ?? -1
      if (ftStatusReadMayPublish(
        epoch ? epoch.isCurrent(mine) : true,
        onFulltext,
        outside.has(e.id)
      )) shown = e.id
    }
  }
  return shown
}

describe('only the newest full-text status answer may write the bar', () => {
  it('a slow read loses to the progress that spoke while it was in flight', () => {
    const events: StatusEvent[] = [
      { kind: 'read', id: 1 }, { kind: 'progress', id: 9 }, { kind: 'answer', id: 1 }
    ]
    expect(oldStatusBar(events)).toBe(1)
    expect(newStatusBar(events, createFtStatusReadEpoch())).toBe(9)
  })

  it('the newest of three reads is the only one that answers', () => {
    const events: StatusEvent[] = [
      { kind: 'read', id: 1 }, { kind: 'read', id: 2 }, { kind: 'read', id: 3 },
      { kind: 'answer', id: 3 }, { kind: 'answer', id: 2 }, { kind: 'answer', id: 1 }
    ]
    expect(newStatusBar(events, createFtStatusReadEpoch())).toBe(3)
  })

  it('leaving the pane still refuses a late pane read', () => {
    const events: StatusEvent[] = [
      { kind: 'read', id: 4 }, { kind: 'leave' }, { kind: 'answer', id: 4 }
    ]
    expect(oldStatusBar(events)).toBe(0)
    expect(newStatusBar(events, createFtStatusReadEpoch())).toBe(0)
  })

  it('the Settings refresh answers from outside the view gate', () => {
    const events: StatusEvent[] = [
      { kind: 'leave' }, { kind: 'read', id: 7, outside: true }, { kind: 'answer', id: 7 }
    ]
    expect(oldStatusBar(events)).toBe(0)
    expect(newStatusBar(events, createFtStatusReadEpoch())).toBe(7)
  })

  it('an outside-view answer still loses to newer progress', () => {
    const events: StatusEvent[] = [
      { kind: 'leave' }, { kind: 'read', id: 7, outside: true },
      { kind: 'progress', id: 8 }, { kind: 'answer', id: 7 }
    ]
    expect(newStatusBar(events, createFtStatusReadEpoch())).toBe(8)
  })

  it('invalidate on unmount blocks every pending answer at once', () => {
    const epoch = createFtStatusReadEpoch()
    const mine = epoch.claim()
    expect(epoch.isCurrent(mine)).toBe(true)
    epoch.invalidate()
    expect(epoch.isCurrent(mine)).toBe(false)
    expect(epoch.isCurrent(epoch.claim())).toBe(true)
  })

  it('the publish gate is the old view gate plus the epoch and the opt-in', () => {
    for (const current of [true, false]) {
      for (const fulltextOnScreen of [true, false]) {
        for (const outsideView of [true, false]) {
          expect(ftStatusReadMayPublish(current, fulltextOnScreen, outsideView))
            .toBe(current && (fulltextOnScreen || outsideView))
        }
      }
    }
    expect(ftStatusReadMayPublish(true, true, false)).toBe(true)
    expect(ftStatusReadMayPublish(true, false, false)).toBe(false)
    expect(ftStatusReadMayPublish(false, true, true)).toBe(false)
  })

  it('a failure banner belongs to the pane that asked', () => {
    expect(ftStatusReadMayReportFailure(true)).toBe(true)
    expect(ftStatusReadMayReportFailure(false)).toBe(false)
  })

  it('the hook observes only on a real publication and owns the counter', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook).toContain("import { createFtStatusReadEpoch } from '../ftStatusRead'")
    expect(hook).toContain('const statusReadEpoch = useRef(createFtStatusReadEpoch())')
    expect(hook).toContain('statusReadEpoch.current.observe()')
    expect(hook).toContain('statusReadEpoch.current.invalidate()')
    expect(hook).toContain('statusReadEpoch: statusReadEpoch.current,')
    expect(hook.indexOf('if (sameFtStatus(ftStatRef.current, s)) return'))
      .toBeLessThan(hook.indexOf('statusReadEpoch.current.observe()'))
  })

  it('the four doors share the claimed reader and Settings opts out', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { ftStatusReadMayPublish, ftStatusReadMayReportFailure } from '../ftStatusRead'")
    expect(app).toContain('const mine = statusReadEpoch.claim()')
    expect(app).toContain('ftStatusReadMayPublish(')
    expect(app).toContain('ftStatusReadMayReportFailure(')
    expect(app).toContain('const stat = await readFtStatus({ outsideView: true })')
    expect(app).toContain('}, [statusReadEpoch])')
  })
})

const doc = (id: string) => ({ id })
const oldAvailability = (
  target: { id: string }[], noteIds: Set<string>, annDocIds: Set<string>
) => ({
  canExportNotes: noteIds.size ? target.some((d) => noteIds.has(d.id)) : false,
  canExportAnnotations: annDocIds.size ? target.some((d) => annDocIds.has(d.id)) : false
})

describe('the two export gates answer in one walk', () => {
  it('agrees with the old pair of walks over a shape grid', () => {
    const noteSets = [new Set<string>(), new Set(['a']), new Set(['b', 'z']), new Set(['a', 'b', 'c'])]
    const annSets = [new Set<string>(), new Set(['c']), new Set(['a', 'c']), new Set(['a', 'b'])]
    const targets = [[], [doc('a')], [doc('b'), doc('c')], [doc('x'), doc('y')],
      [doc('x'), doc('a'), doc('y'), doc('c')], [doc('a'), doc('b'), doc('c')]]
    for (const noteIds of noteSets) {
      for (const annDocIds of annSets) {
        for (const target of targets) {
          expect(exportAvailability(target, noteIds, annDocIds))
            .toEqual(oldAvailability(target, noteIds, annDocIds))
        }
      }
    }
  })

  it('a counted iterable proves one pass and an early exit', () => {
    let visited = 0
    const target = {
      *[Symbol.iterator]() {
        for (const id of ['a', 'b', 'c', 'd', 'e']) { visited++; yield doc(id) }
      }
    } as unknown as readonly { id: string }[]
    expect(exportAvailability(target, new Set(['a']), new Set(['b']))).toEqual({
      canExportNotes: true, canExportAnnotations: true
    })
    expect(visited).toBe(2)
    visited = 0
    expect(exportAvailability(target, new Set(), new Set(['e']))).toEqual({
      canExportNotes: false, canExportAnnotations: true
    })
    expect(visited).toBe(5)
  })

  it('an empty library and two empty id Sets never touch the list', () => {
    let touched = 0
    const target = new Proxy([] as { id: string }[], {
      get(obj, key) {
        if (key === Symbol.iterator || key === 'length') touched++
        return Reflect.get(obj, key)
      }
    })
    expect(exportAvailability(target, new Set(), new Set())).toEqual({
      canExportNotes: false, canExportAnnotations: false
    })
    expect(touched).toBe(0)
  })

  it('only notes, only highlights, or neither', () => {
    const target = [doc('x'), doc('y'), doc('z')]
    expect(exportAvailability(target, new Set(['z']), new Set())).toEqual({
      canExportNotes: true, canExportAnnotations: false
    })
    expect(exportAvailability(target, new Set(), new Set(['x']))).toEqual({
      canExportNotes: false, canExportAnnotations: true
    })
    expect(exportAvailability(target, new Set(['a']), new Set(['b']))).toEqual({
      canExportNotes: false, canExportAnnotations: false
    })
  })

  it('the hook memoises the two id Sets and one shared answer', () => {
    const exp = read('src/lib/hooks/useExport.ts')
    expect(exp).toContain("import { exportAvailability } from '../exportAvailability'")
    expect(exp).toContain('const noteIds = useMemo(() => new Set(Object.keys(noteMap)), [noteMap])')
    expect(exp).toContain('const annDocIds = useMemo(() => new Set(anns.map((a) => a.docId)), [anns])')
    expect(exp).toContain('exportAvailability(target, noteIds, annDocIds)')
    expect(exp).toContain('[target, noteIds, annDocIds]')
    expect(exp).not.toContain('target.some((d) => noteIds.has(d.id))')
    expect(exp).not.toContain('target.some((d) => annDocIds.has(d.id))')
  })
})

type LifeEvent = 'install' | 'retire' | 'dispose' | 'revive'
function runLife(events: LifeEvent[]): { offs: number; reports: boolean[] } {
  const life: ExportRunLife = createExportRunLife()
  let offs = 0
  const off = () => { offs++ }
  const reports: boolean[] = []
  for (const e of events) {
    if (e === 'install') life.install(off)
    else if (e === 'retire') life.retire(off)
    else if (e === 'dispose') life.dispose()
    else life.revive()
    reports.push(life.mayReport())
  }
  return { offs, reports }
}

describe('a whole-library export retires its listener once', () => {
  it('the invoke ending retires the listener', () => {
    expect(runLife(['install', 'retire'])).toEqual({
      offs: 1, reports: [true, true]
    })
  })

  it('unmount removes the listener and stops every later report', () => {
    expect(runLife(['install', 'dispose'])).toEqual({
      offs: 1, reports: [true, false]
    })
    expect(runLife(['install', 'dispose', 'retire']).offs).toBe(1)
  })

  it('a subscription arriving after disposal is removed immediately', () => {
    const life = createExportRunLife()
    let offs = 0
    life.dispose()
    expect(life.install(() => { offs++ })).toBe(false)
    expect(offs).toBe(1)
    expect(life.mayReport()).toBe(false)
  })

  it('StrictMode can revive the same controller for the second mount', () => {
    expect(runLife(['install', 'dispose', 'revive', 'install', 'retire'])).toEqual({
      offs: 2, reports: [true, false, true, true, true]
    })
  })

  it('a second dispose never removes the same listener twice', () => {
    expect(runLife(['install', 'retire', 'dispose']).offs).toBe(1)
  })

  it('the hook asks before every answer in the long chain', () => {
    const exp = read('src/lib/hooks/useExport.ts')
    expect(exp).toContain("import { createExportRunLife } from '../exportRunLife'")
    expect(exp).toContain('const runLife = useRef(createExportRunLife())')
    expect(exp).toContain('runLife.current.revive()')
    expect(exp).toContain('return () => runLife.current.dispose()')
    expect(exp).toContain('if (!runLife.current.install(off)) return')
    expect(exp).toContain('runLife.current.retire(off)')
    expect(exp).toContain('if (!runLife.current.mayReport()) return')
    expect((exp.match(/mayReport\(\)/g) ?? []).length).toBeGreaterThanOrEqual(8)
  })
})

describe('the two unattended-download switches are real touch targets', () => {
  it('the twelfth coarse pass gives the label height and the box 24px', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = coarse.slice(coarse.indexOf('/* Twelfth pass'))
    expect(added).toContain('.set-check {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('.set-check input[type="checkbox"] {')
    expect(added).toContain('width: 24px;')
    expect(added).toContain('height: 24px;')
    expect(coarse.slice(0, coarse.indexOf('/* Twelfth pass'))).toContain('.cite-open {')
  })

  it('the mouse-driven settings keep the intrinsic checkbox', () => {
    const css = read('src/styles/settings.css')
    expect(css).toContain('.set-check input[type="checkbox"] {')
    expect(css).toContain('width: auto;')
    expect(css).toContain('flex: 0 0 auto;')
    expect(read('src/components/Settings.tsx')).toContain('<label className="set-check">')
  })
})

describe('wiring, whitelist and handoff', () => {
  it('all three new pure modules are in the node whitelist', () => {
    const whitelist = read('tsconfig.node.json')
    for (const name of ['ftStatusRead.ts', 'exportAvailability.ts', 'exportRunLife.ts']) {
      expect(whitelist).toContain(`"src/lib/${name}"`)
    }
  })

  it('the handoff records the three conventions', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('**迟到的全文状态只有一个发布口**')
    expect(handoff).toContain('**导出菜单一次遍历与一条订阅**')
    expect(handoff).toContain('**第十二批 coarse 触控**')
  })
})
