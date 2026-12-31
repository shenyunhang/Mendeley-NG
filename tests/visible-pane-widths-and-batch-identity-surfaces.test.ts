import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_LEFT_W,
  DEFAULT_RIGHT_PCT,
  LEFT_MAX,
  LEFT_MIN,
  MID_MIN,
  PANE_SPLITTER_PX,
  RIGHT_MAX,
  RIGHT_MIN,
  RIGHT_PANE_MIN_PX,
  clampLeft,
  clampRight,
  fitPaneWidths,
  rightPaneVisible
} from '../src/lib/panes'
import { succeededIds, succeededRows } from '../src/lib/batchOutcome'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/**
 * Two identity questions that a value alone cannot answer: how wide the
 * three panes really are in this window, and which rows of a partially failed
 * batch really changed. Both have a pure rule, and both used to be answered
 * with a plausible-looking substitute (the remembered number, the title).
 */
describe('the three panes in a shrinking window', () => {
  it('leaves a roomy window exactly as the config says', () => {
    expect(fitPaneWidths(1500, DEFAULT_LEFT_W, DEFAULT_RIGHT_PCT))
      .toEqual({ leftW: 240, rightPct: 46 })
    expect(fitPaneWidths(1000, 240, 46)).toEqual({ leftW: 240, rightPct: 46 })
    expect(fitPaneWidths(1800, 400, 60)).toEqual({ leftW: 400, rightPct: 60 })
    // clamps still apply to the remembered numbers themselves
    expect(fitPaneWidths(1800, 9999, -1)).toEqual({ leftW: LEFT_MAX, rightPct: RIGHT_MIN })
    expect(fitPaneWidths(1800, -5, -1)).toEqual({ leftW: LEFT_MIN, rightPct: RIGHT_MIN })
    expect(fitPaneWidths(1800, 1, 9999)).toEqual({ leftW: LEFT_MIN, rightPct: RIGHT_MAX })
    expect(fitPaneWidths(0, 400, 60)).toEqual({ leftW: 400, rightPct: 60 })
    expect(fitPaneWidths(Number.NaN, 400, 60)).toEqual({ leftW: 400, rightPct: 60 })
  })

  it('keeps the list floor on every remembered width at every window size', () => {
    let clamped = 0
    for (const box of [1000, 1100, 1280, 1500, 1920]) {
      for (const left of [140, 240, 360, 520]) {
        for (const pct of [22, 30, 46, 60, 70]) {
          const answer = fitPaneWidths(box, left, pct)
          const avail = box - 2 * PANE_SPLITTER_PX
          const rightPx = (answer.rightPct / 100) * box
          const mid = avail - answer.leftW - rightPx
          expect(answer.leftW).toBeGreaterThanOrEqual(LEFT_MIN)
          expect(answer.leftW).toBeLessThanOrEqual(LEFT_MAX)
          expect(answer.rightPct).toBeGreaterThanOrEqual(RIGHT_MIN)
          expect(answer.rightPct).toBeLessThanOrEqual(RIGHT_MAX)
          expect(rightPx).toBeGreaterThanOrEqual(RIGHT_PANE_MIN_PX - 1)
          // the whole point: the list never drops below its guaranteed room
          expect(mid).toBeGreaterThanOrEqual(MID_MIN - 1)
          if (answer.leftW !== clampLeft(left) || answer.rightPct !== clampRight(pct)) {
            clamped += 1
          }
        }
      }
    }
    // prove the rule actually does something on this grid
    expect(clamped).toBeGreaterThan(0)
  })

  it('detects the case the remembered widths could not answer', () => {
    const box = 1000
    const avail = box - 2 * PANE_SPLITTER_PX
    const left = 520
    const pct = 70
    const oldMid = avail - left - (pct / 100) * box
    expect(oldMid).toBeLessThan(MID_MIN)
    const answer = fitPaneWidths(box, left, pct)
    const newMid = avail - answer.leftW - (answer.rightPct / 100) * box
    expect(newMid).toBeGreaterThanOrEqual(MID_MIN - 1)
    expect(answer.leftW).toBeLessThanOrEqual(left)
    expect(answer.rightPct).toBeLessThan(pct)
  })

  it('shares the shrink like the stylesheet, not by emptying one pane', () => {
    // A wide tree with a detail pane already at its minimum: both have
    // flex-shrink 1, so both give up a share proportional to their basis.
    const answer = fitPaneWidths(1000, 520, 22)
    expect(answer.leftW).toBeLessThan(520)
    expect(answer.leftW).toBeGreaterThan(LEFT_MIN)
    expect(answer.rightPct).toBeGreaterThanOrEqual(RIGHT_MIN)
  })

  it('the constants are the ones in the stylesheet', () => {
    const css = read('src/styles/panes.css')
    expect(css).toMatch(/\.splitter\s*\{[^}]*flex: 0 0 7px;/)
    expect(css).toMatch(/\.pane-right\s*\{[^}]*min-width: 180px;/)
    expect(PANE_SPLITTER_PX).toBe(7)
    expect(RIGHT_PANE_MIN_PX).toBe(180)
  })

  it('the hook and the window use the effective widths', () => {
    const hook = read('src/lib/hooks/usePaneWidths.ts')
    expect(hook).toContain('fitPaneWidths(boxWidth, leftW, rightPct)')
    expect(hook).toContain('const effective = useMemo(')
    expect(hook).toContain('ro.observe(root)')
    expect(hook).toContain('return { bodyRef, effective, dragLeft, dragRight, setLeft, setRight }')
    expect(hook).toContain('(box.width * effective.rightPct) / 100')
    expect(hook).toContain('box.width - effective.leftW - MID_MIN')
    const app = readAppSource(read)
    expect(app).toContain('style={{ flexBasis: effective.leftW }}')
    expect(app).toContain('style={{ flexBasis: `${effective.rightPct}%` }}')
    expect(app).toContain('value={effective.leftW} min={LEFT_MIN} max={LEFT_MAX}')
    expect(app).toContain('value={effective.rightPct} min={RIGHT_MIN} max={RIGHT_MAX}')
    expect(app).toContain('onNudge={(d) => setLeft(effective.leftW + d)}')
    expect(app).toContain('onNudge={(d) => setRight(effective.rightPct - d / 10)}')
    // the root element itself is still the one the drags measure
    expect(app).toMatch(/className="body" ref=\{bodyRef\}>/)
  })
})

interface Row { id: string; title: string }

describe('a partial batch keeps row identity', () => {
  const rows: Row[] = [
    { id: 'a', title: 'The Same Title' },
    { id: 'b', title: 'The Same Title' },
    { id: 'c', title: 'A Third Paper' }
  ]

  /** The rule the folder batch used: a set of failed *names*. Copied here
   *  verbatim so the regression proves the detector can find the bug. */
  const byName = (items: Row[], failedNames: string[]): string[] => {
    const failedLabels = new Set(failedNames)
    return items.filter((d) => !failedLabels.has(d.title || d.id)).map((d) => d.id)
  }

  it('does not drop a successful namesake of a failed row', () => {
    const failedItems = [rows[0]!]
    const failed = failedItems.map((d) => d.title || d.id)
    expect(failed).toEqual(['The Same Title'])
    expect(byName(rows, failed)).toEqual(['c'])
    expect(succeededIds(rows, failedItems)).toEqual(['b', 'c'])
    expect(succeededRows(rows, failedItems).map((d) => d.id)).toEqual(['b', 'c'])
  })

  it('is a copy of the full answer when nothing failed and keeps order', () => {
    expect(succeededIds(rows, [])).toEqual(['a', 'b', 'c'])
    expect(succeededRows(rows, [])).toEqual(rows)
    expect(succeededRows(rows, [])).not.toBe(rows)
    expect(succeededIds([], [])).toEqual([])
    expect(succeededIds(rows, [{ id: 'not-in-the-batch', title: 'x' }]))
      .toEqual(['a', 'b', 'c'])
  })

  it('the two call sites read failedItems rather than names', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { succeededIds } from '../batchOutcome'")
    expect(app).toContain("import { succeededRows } from '../batchOutcome'")
    expect(app).toContain('const moved = succeededIds(todo, failedItems)')
    expect(app).toContain('const changed = succeededRows(list, failedItems)')
    expect(app).toMatch(/await runBatch\(\s*changed,/)
    expect(app).toContain('}, changed.length)')
    expect(app).not.toContain('const failedLabels = new Set(failed)')
    // the label of the undo still says how many rows the cloud accepted
    expect(app).toContain("const undoLabel = translator('批量修改 {n} 条的{what}', {")
    expect(app).toContain('n,')
  })

  it('the pure rules are in the node typecheck whitelist', () => {
    const ts = read('tsconfig.node.json')
    expect(ts).toContain('"src/lib/batchOutcome.ts"')
    expect(ts).toContain('"src/lib/panes.ts"')
  })

  it('the reading pane stays for a paper or a tab and leaves with both gone', () => {
    expect(rightPaneVisible(true, 0)).toBe(true)
    expect(rightPaneVisible(true, 3)).toBe(true)
    expect(rightPaneVisible(false, 1)).toBe(true)
    expect(rightPaneVisible(false, 0)).toBe(false)
    expect(rightPaneVisible(false, Number.NaN)).toBe(false)
    expect(rightPaneVisible(false, -1)).toBe(false)
  })

  it('the splitter and the pane are hidden by the same answer', () => {
    const app = readAppSource(read)
    expect(app).toContain('rightPaneVisible(!!selected, openPapers.length)')
    expect(app).toContain('const showRightPane =')
    expect(app).toContain('{showRightPane && (')
    expect(app).toContain('{!selected ? null :')
  })
})
