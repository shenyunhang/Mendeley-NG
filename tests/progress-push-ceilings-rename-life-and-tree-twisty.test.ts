/**
 * Three progress channels, one run lifetime and one touch target.
 *
 * `ft:progress`, `updater:state` and `rename:progress` were the remaining
 * doors where a long run repainted or wrote into the window once per beat.
 * The first two now have a receiving-end ceiling shaped like
 * `syncStatusPush`; the third has the run lifetime the export already used.
 * The folder tree's collapse arrow was the last 12px pointer target in a
 * thirteen-pass coarse-pointer list. These are the pure rules, the old
 * models they replace, and the wiring that keeps them honest.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createFtProgressPublisher,
  ftProgressAnswerChanged,
  ftProgressEvery,
  ftProgressShouldPublish,
  FT_PROGRESS_FALLBACK_STEP,
  FT_PROGRESS_STEPS
} from '../src/lib/ftProgressPush'
import {
  createUpdateStatePublisher,
  updateStateShouldPublish,
  UPDATE_PERCENT_STEP
} from '../src/lib/updateStatePush'
import { createExportRunLife } from '../src/lib/exportRunLife'
import type { FtStatus, UpdateState } from '../shared/types'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const status = (over: Partial<FtStatus> = {}): FtStatus => ({
  indexed: 0,
  total: 5000,
  building: true,
  done: 0,
  pages: 5,
  bytes: 0,
  current: '',
  skipped: [],
  skippedTotal: 0,
  ...over
})

const downloading = (percent: number | undefined, over: Partial<UpdateState> = {}): UpdateState => ({
  phase: 'downloading',
  version: '0.1.146',
  percent,
  ...over
})

/** The old receiver: a new object per beat, and every field the interface
 *  reads changes on a real build, so `sameFtStatus` says "publish" each time. */
function ftPublishedUnderOldModel(beats: FtStatus[]): number {
  return beats.length
}

function buildBeats(total = 5000, every = 3, ms = 300): FtStatus[] {
  const beats: FtStatus[] = []
  for (let done = every; done <= total; done += every) {
    beats.push(status({
      done,
      indexed: done,
      bytes: done * 4096,
      current: `paper-${done}.pdf`
    }))
    if (beats.length > 10000) break
  }
  void ms
  return beats
}

describe('an index build only repaints the window for a count the bar has not shown', () => {
  it('cuts a minutes-long build from thousands of renders to about twenty', () => {
    const beats = buildBeats()
    const publisher = createFtProgressPublisher()
    // The first beat starts the bar; the idle answer at the end retires it.
    const first = status({ done: 3, indexed: 3, current: 'paper-3.pdf' })
    const published = [first, ...beats.slice(1)].filter((s) => publisher.shouldPublish(s))
    expect(ftPublishedUnderOldModel([first, ...beats.slice(1)])).toBe(1666)
    expect(published.length).toBeLessThanOrEqual(FT_PROGRESS_STEPS + 3)
    expect(published.length).toBeGreaterThan(10)
    expect(published[0].done).toBe(3)
    // The last beat still owns the answer that retires the bar.
    expect(publisher.shouldPublish(status({ done: 5000, building: false }))).toBe(true)
  })

  it('answers every shape that is not a moving bar', () => {
    expect(ftProgressAnswerChanged(status(), status({ done: 40 }))).toBe(false)
    expect(ftProgressAnswerChanged(status(), status({ indexed: 40, bytes: 999 }))).toBe(false)
    expect(ftProgressAnswerChanged(status(), status({ current: 'a.pdf' }))).toBe(false)
    for (const over of [
      { building: false },
      { total: 4000 },
      { pages: 3 },
      { skippedTotal: 2 },
      { voidedPages: 2 },
      { reader: 'no reader' },
      { legacy: true },
      { voided: 'stale' },
      { skipped: [{ name: 'a.pdf', why: 'no text' }] }
    ] as Partial<FtStatus>[]) {
      expect(ftProgressAnswerChanged(status(), status(over))).toBe(true)
    }
    expect(ftProgressShouldPublish(null, status())).toBe(true)
    expect(ftProgressShouldPublish(status({ building: false }), status({ done: 1 }))).toBe(true)
    expect(ftProgressShouldPublish(status(), status({ building: false }))).toBe(true)
    expect(ftProgressShouldPublish(status(), status({ done: NaN }))).toBe(false)
    expect(ftProgressShouldPublish(status({ done: 10 }), status({ done: 10 }))).toBe(false)
  })

  it('publishes the first count, a restart and every crossed step, not every beat', () => {
    const every = ftProgressEvery(5000)
    expect(every).toBe(250)
    expect(ftProgressEvery(5000, 10)).toBe(500)
    expect(ftProgressEvery(0)).toBe(FT_PROGRESS_FALLBACK_STEP)
    expect(ftProgressEvery(NaN)).toBe(FT_PROGRESS_FALLBACK_STEP)
    expect(FT_PROGRESS_STEPS).toBe(20)
    expect(ftProgressShouldPublish(status({ done: 0 }), status({ done: 1 }))).toBe(true)
    expect(ftProgressShouldPublish(status({ done: 1000 }), status({ done: 1003 }))).toBe(false)
    expect(ftProgressShouldPublish(status({ done: 1000 }), status({ done: 1250 }))).toBe(true)
    expect(ftProgressShouldPublish(status({ done: 1000 }), status({ done: 999 }))).toBe(true)
    expect(ftProgressShouldPublish(status({ done: 1000 }), status({ done: 5000 }))).toBe(true)
    // A jump over two boundaries is one answer, not two.
    expect(ftProgressShouldPublish(status({ done: 1000 }), status({ done: 1600 }))).toBe(true)
    expect(ftProgressShouldPublish(status({ done: 1000, total: 0 }), status({ done: 1024, total: 0 }))).toBe(false)
    expect(ftProgressShouldPublish(status({ done: 1000, total: 0 }), status({ done: 1025, total: 0 }))).toBe(true)
    expect(ftProgressShouldPublish(status({ done: 1000, total: 0 }), status({ done: 1249, total: 0 }))).toBe(true)
  })

  it('remembers only what reached React, including answers from other doors', () => {
    const publisher = createFtProgressPublisher()
    expect(publisher.shouldPublish(status({ done: 1 }))).toBe(true)
    expect(publisher.shouldPublish(status({ done: 251 }))).toBe(true)
    expect(publisher.shouldPublish(status({ done: 300 }))).toBe(false)
    // A command answer publishes its own status and becomes the baseline.
    publisher.accept(status({ done: 1200, building: false }))
    expect(publisher.shouldPublish(status({ done: 1203 }))).toBe(true)
    publisher.reset()
    expect(publisher.shouldPublish(status({ done: 1203 }))).toBe(true)
  })

  it('keeps the receiving end in the hook and the epoch outside the gate', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook).toContain("import { createFtProgressPublisher } from '../ftProgressPush'")
    expect(hook).toContain('const ftProgress = useRef(createFtProgressPublisher())')
    expect(hook).toContain('ftProgress.current.accept(s)')
    expect(hook).toContain('ftProgress.current.reset()')
    expect(hook).toContain('if (ftProgress.current.shouldPublish(s)) publishFtStat(s)')
    expect(hook.indexOf('commandEpoch.current.observe()'))
      .toBeLessThan(hook.indexOf('if (ftProgress.current.shouldPublish(s))'))
    expect(hook.indexOf('if (wasBuilding.current && !s.building) setFtEpoch((e) => e + 1)'))
      .toBeGreaterThan(hook.indexOf('if (ftProgress.current.shouldPublish(s))'))
    expect(hook.match(/publishFtStat\(s\)/g) ?? []).toHaveLength(4)
    expect(read('tsconfig.node.json')).toContain('"src/lib/ftProgressPush.ts"')
  })
})

describe('a background download only repaints for a percent the status line has not shown', () => {
  it('cuts a hundred chunks to twenty-one answers', () => {
    const publisher = createUpdateStatePublisher()
    const pushes = Array.from({ length: 101 }, (_, i) => downloading(i))
    const published = pushes.filter((s) => publisher.shouldPublish(s))
    expect(pushes.length).toBe(101)
    expect(published.length).toBe(21)
    expect(published.map((s) => s.percent)).toEqual([
      0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100
    ])
    expect(UPDATE_PERCENT_STEP).toBe(5)
  })

  it('publishes every phase, version, message and deferral change', () => {
    expect(updateStateShouldPublish(null, downloading(3))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), { phase: 'downloaded' })).toBe(true)
    expect(updateStateShouldPublish({ phase: 'error' }, { phase: 'error' })).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(20, { version: '0.1.147' }))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(20, { current: '0.1.145' }))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(20, { message: 'notes' }))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(20, { deferred: true }))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(undefined))).toBe(false)
    expect(updateStateShouldPublish(downloading(undefined), downloading(20))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(20))).toBe(false)
    expect(updateStateShouldPublish(downloading(40), downloading(39))).toBe(true)
    expect(updateStateShouldPublish(downloading(96), downloading(100))).toBe(true)
    expect(updateStateShouldPublish(downloading(20), downloading(23, {}), 0)).toBe(true)
  })

  it('a new subscription starts over so the same percent can be shown again', () => {
    const publisher = createUpdateStatePublisher()
    expect(publisher.shouldPublish(downloading(50))).toBe(true)
    expect(publisher.shouldPublish(downloading(51))).toBe(false)
    publisher.reset()
    expect(publisher.shouldPublish(downloading(51))).toBe(true)
  })

  it('keeps the receiving end in App and the idle timer outside the gate', () => {
    const app = read('src/lib/hooks/useAppUpdates.ts')
    expect(app).toContain("import { createUpdateStatePublisher } from '../updateStatePush'")
    expect(app).toContain('const updateStatePublisher = useRef(createUpdateStatePublisher())')
    expect(app).toContain('if (updateStatePublisher.current.shouldPublish(s)) setUpd(s)')
    expect(app).toContain('updateStatePublisher.current.reset()')
    expect(app.indexOf('if (s.phase === \'downloaded\')'))
      .toBeGreaterThan(app.indexOf('if (updateStatePublisher.current.shouldPublish(s))'))
    expect(app).toContain('updateIdleDelayMs(s.phase)')
    expect(app).toContain('setUpdateDeferredFor(s.deferred ? (s.version ?? \'\') : null)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/updateStatePush.ts"')
  })
})

describe('the rename pass owns one subscription and one alive answer', () => {
  it('dispose and retire each remove the subscription exactly once', () => {
    const life = createExportRunLife()
    const removed: string[] = []
    const off = () => removed.push('off')
    expect(life.mayReport()).toBe(true)
    expect(life.install(off)).toBe(true)
    life.retire(off)
    life.retire(off)
    expect(removed).toEqual(['off'])
    expect(life.mayReport()).toBe(true)
    life.dispose()
    expect(life.mayReport()).toBe(false)
    expect(life.install(() => removed.push('late'))).toBe(false)
    expect(removed).toEqual(['off', 'late'])
    life.revive()
    expect(life.mayReport()).toBe(true)
  })

  it('a dead tree removes the active listener and blocks every later answer', () => {
    const life = createExportRunLife()
    const removed: string[] = []
    const off = () => removed.push('off')
    expect(life.install(off)).toBe(true)
    life.dispose()
    expect(removed).toEqual(['off'])
    expect(life.mayReport()).toBe(false)
    life.retire(off)
    expect(removed).toEqual(['off'])
  })

  it('keeps the controller in App with the bar outside its gate', () => {
    const app = read('src/lib/hooks/usePdfRename.ts')
    expect(app).toContain("import { createExportRunLife } from '../exportRunLife'")
    expect(app).toContain('const renameLife = useRef(createExportRunLife())')
    expect(app).toContain('renameLife.current.revive()')
    expect(app).toContain('return () => renameLife.current.dispose()')
    expect(app).toContain('if (!renameLife.current.mayReport()) return null')
    expect(app).toContain('if (!renameLife.current.install(off)) return null')
    expect(app).toContain('renameLife.current.retire(off)')
    expect(app).toContain('if (renameProgress.current.shouldPublish(p)) setRenameRun(p)')
    expect(app).toContain('setRenameRun(null)')
    expect(read('tests/rename-preview-budget-and-progress-surfaces.test.ts'))
      .toContain('renameLife.current.retire(off)')
  })
})

describe('the folder tree arrow is a touch target without changing the mouse row', () => {
  it('the fourteenth coarse pass grows only the answer area', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = block.slice(block.indexOf('/* Fourteenth pass'))
    expect(added).toContain('.folder-row .twisty {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('position: relative;')
    expect(added).toContain('display: inline-flex;')
    expect(added).toContain('inset: 0 -16px;')
    expect(added).toContain('.folder-row .twisty::after {')
    expect(added.indexOf('/* Thirteenth pass')).toBe(-1)
  })

  it('the mouse layout box and the only pointer entrance stay as they were', () => {
    const css = read('src/styles/tree-actions.css')
    expect(css).toContain('flex: 0 0 12px;')
    expect(css).toContain('cursor: pointer;')
    expect(css).not.toContain('cursor: default;')
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('className="twisty"')
    expect(tree).toContain('setFolderCollapsed(f.id, !collapsed.has(f.id))')
    const order = read('src/styles.css')
    expect(order.indexOf("'./styles/tree-actions.css'"))
      .toBeLessThan(order.indexOf("'./styles/first-run.css'"))
  })
})

describe('the new rules are part of the checked-in story', () => {
  it('the handoff names all four answers', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('ftProgressPush.ts')
    expect(handoff).toContain('updateStatePush.ts')
    expect(handoff).toContain('ftProgressShouldPublish')
    expect(handoff).toContain('updateStateShouldPublish')
    expect(handoff).toContain('renameLife')
    expect(handoff).toContain('第十四批')
  })
})
