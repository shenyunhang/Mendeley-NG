/**
 * Regression for the pass that closed three stale-answer races and the
 * contrast gaps on the washed surfaces. Pure rules, the real pool and the
 * computed sRGB ratios are exercised here; the DOM-driven surfaces are
 * checked with source guards, as the rest of the Node-only suite does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { isClaimedFocus, isTreeRowFocus, modalOwnsKeys } from '../src/lib/keyboardScope'
import { createRenderGeneration, stillRender } from '../src/lib/renderGeneration'
import { runStoppableBatch } from '../src/lib/stoppableBatch'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** Stand-in for a focusable element: the pure key rules must typecheck in
 *  the node project, so `closest` gets the same comma-separated selector
 *  string a real Element.closest receives. */
function focus(role: string | null, tagName: string = 'DIV', editable = false) {
  const node: {
    role: string | null
    tagName: string
    isContentEditable: boolean
    closest: (selector: string) => unknown
  } = {
    role,
    tagName,
    isContentEditable: editable,
    closest(selector: string) {
      return role && selector.split(', ').includes(`[role="${role}"]`) ? node : null
    }
  }
  return node as unknown as EventTarget
}

describe('a non-modal card claims the list keys without closing the window', () => {
  it('the dialog role claims the focus while the modal boundary stays unchanged', () => {
    expect(isClaimedFocus(focus('dialog'))).toBe(true)
    expect(isTreeRowFocus(focus('dialog'))).toBe(false)
    // The three toolbar cards are role="dialog" without aria-modal; the
    // modal boundary must not start swallowing Ctrl+F for them.
    expect(modalOwnsKeys({ querySelector: () => null })).toBe(false)
    expect(isClaimedFocus(focus('treeitem'))).toBe(false)
    for (const role of ['button', 'columnheader', 'menuitem', 'option', 'tab']) {
      expect(isClaimedFocus(focus(role))).toBe(true)
    }
  })

  it('the pure rule and the global handler keep the same shape', () => {
    const scope = read('src/lib/keyboardScope.ts')
    expect(scope).toContain('[role="tab"], [role="dialog"]')
    expect(read('src/lib/hooks/useWindowShortcuts.ts')).toContain('const claimed = isClaimedFocus(e.target)')
    expect(read('src/lib/hooks/useWindowShortcuts.ts')).toContain('if (modalOwnsKeys(document)) return')
    const popover = read('src/lib/hooks/usePopoverFocus.ts')
    expect(popover).toContain('box.focus()')
    expect(popover).not.toContain('import { useDialogFocus }')
    for (const card of ['ColumnPicker', 'FilterMenu', 'SortMenu']) {
      const src = read(`src/components/${card}.tsx`)
      expect(src).toContain('usePopoverFocus(')
      expect(src).not.toContain('aria-modal')
    }
  })
})

describe('a retired draw cannot name a failure for the page now on screen', () => {
  it('invalidate retires the effect epoch while begin only claims a draw', () => {
    const generation = createRenderGeneration()
    const epoch = generation.retireEpoch()
    const first = generation.begin()
    const still = stillRender(generation, first)
    expect(still()).toBe(true)
    expect(generation.retireEpoch()).toBe(epoch)
    generation.invalidate()
    expect(still()).toBe(false)
    expect(generation.retireEpoch()).toBe(epoch + 1)
    const second = generation.begin()
    expect(stillRender(generation, second)()).toBe(true)
    // A newer draw does not resurrect the retired effect's epoch.
    expect(generation.retireEpoch()).toBe(epoch + 1)
    generation.invalidate()
    expect(generation.retireEpoch()).toBe(epoch + 2)
  })

  it('the render effect checks the epoch before writing the failure page', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const epoch = generation.current.retireEpoch()')
    expect(viewer).toContain('if (generation.current.retireEpoch() !== epoch) return')
    expect(viewer).toContain('return () => generation.current.invalidate()')
    const effect = viewer.slice(viewer.indexOf('const epoch = generation.current.retireEpoch()'))
    const catchBlock = effect.slice(0, effect.indexOf('return () => generation.current.invalidate()'))
    expect(catchBlock.indexOf('if (generation.current.retireEpoch() !== epoch) return'))
      .toBeLessThan(catchBlock.indexOf('setErr(describeActionFailure(e, translatorRef.current))'))
    expect(read('src/lib/renderGeneration.ts')).toContain('retireEpoch: () => retired')
  })
})

describe('a download lane cannot resurrect a retired progress bar', () => {
  it('the lane checks the run clock after its own per-file ceiling', () => {
    const app = read('src/lib/hooks/usePdfDownloads.ts')
    const run = app.slice(app.indexOf('const deadline = createActionDeadline('))
    const lane = run.slice(0, run.indexOf('const pool = Promise.all('))
    expect(lane).toContain('if (deadline.expired()) return')
    expect(lane.indexOf('if (deadline.expired()) return'))
      .toBeLessThan(lane.indexOf('setDlRun({ done, total: need.length, quiet })'))
    expect(lane.indexOf('if (deadline.expired()) return'))
      .toBeLessThan(lane.indexOf('flush()'))
    // Retiring the bar on a deadline failure is still the one answer.
    expect(run.slice(run.indexOf('await deadline.race(pool)'), run.indexOf('flush()\n      const stopped')))
      .toContain('setDlRun(null)')
  })
})

describe('a rejected stoppable batch stops new work and settles in-flight', () => {
  it('waits for the calls in flight and pulls no index after the rejection', async () => {
    const calls: number[] = []
    let releaseSecond: (() => void) | null = null
    const second = new Promise<void>((resolve) => { releaseSecond = resolve })
    const answer = runStoppableBatch([0, 1, 2, 3, 4, 5], 2, async (n) => {
      calls.push(n)
      if (n === 0) throw new Error('cloud refused')
      if (n === 1) await second
      return n
    }, () => false)
    let rejected = false
    const observed = answer.catch((e) => { rejected = true; throw e })
    await new Promise((r) => setTimeout(r, 5))
    // Promise.all has already rejected, but the batch owes the in-flight
    // call its settle before the caller can release the gate and retry.
    expect(rejected).toBe(false)
    expect(calls).toEqual([0, 1])
    releaseSecond!()
    await expect(observed).rejects.toThrow('cloud refused')
    expect(calls).toEqual([0, 1])
  })

  it('the pool mirrors parallelInOrder: a failed flag and a settled wait', () => {
    const src = read('src/lib/stoppableBatch.ts')
    expect(src).toContain('let failed = false')
    expect(src).toContain('if (failed) return')
    expect(src).toContain('failed = true')
    expect(src).toContain('await Promise.allSettled(workers)')
    expect(src).toContain('throw error')
  })
})

describe('the washed surfaces and pressed states keep their contrast floor', () => {
  const luminance = (hex: string): number => {
    const h = hex.replace('#', '')
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    const [r, g, b] = rgb.map((v) =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    )
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi! + 0.05) / (lo! + 0.05)
  }
  const channels = (hex: string): number[] =>
    [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16))
  /** `color-mix(in srgb, <fg> N%, <bg>)` and an alpha wash over a solid base. */
  const mix = (fg: string, bg: string, alpha: number): string => {
    const f = channels(fg)
    const b = channels(bg)
    return '#' + f.map((v, i) => Math.round(v * alpha + b[i]! * (1 - alpha))
      .toString(16).padStart(2, '0')).join('')
  }
  const token = (css: string, name: string): string => {
    const hit = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
    if (!hit) throw new Error('missing ' + name)
    return hit[1]!
  }
  /** The dark theme lets --accent-text alias --accent; the light one names a
   *  darker solid because the accent wash is not a dark surface. */
  const textToken = (css: string): string => {
    const raw = css.match(/--accent-text:\s*([^;]+);/)
    if (!raw) throw new Error('missing accent-text')
    return raw[1]!.trim() === 'var(--accent)' ? token(css, 'accent') : token(css, 'accent-text')
  }
  const mixPercent = (css: string, name: string): number => {
    const hit = css.match(new RegExp('--' + name + ':\\s*color-mix\\(in srgb, var\\(--accent\\) (\\d+)%'))
    if (!hit) throw new Error('missing mix ' + name)
    return Number(hit[1]) / 100
  }
  const base = read('src/styles/base.css')
  const split = base.indexOf(":root[data-theme='light']")
  const themes = [
    { name: 'dark', css: base.slice(0, split) },
    { name: 'light', css: base.slice(split) }
  ]

  it('an empty field has its own 3:1 edge in both themes', () => {
    expect(base).toContain('border: 1px solid var(--field-border)')
    for (const theme of themes) {
      expect(ratio(token(theme.css, 'field-border'), token(theme.css, 'bg-3')))
        .toBeGreaterThanOrEqual(3)
    }
  })

  it('selected, multi-selected and pressed rows use --fg on their washes', () => {
    const overlays = read('src/styles/overlays.css')
    const results = read('src/styles/results.css')
    const table = read('src/styles/table.css')
    for (const css of [overlays, results]) expect(css).toContain('--fg-dim: var(--fg)')
    expect(table).toContain('--fg-dim: var(--fg)')
    const rowRule = overlays.slice(overlays.indexOf('.row.sel,')).split('}')[0]
    expect(rowRule).toContain('.row.multi,')
    expect(rowRule).toContain('.row:active {')
    expect(rowRule).toContain('--fg-dim: var(--fg)')
    const resRule = results.slice(results.indexOf('.res-row.sel,')).split('}')[0]
    expect(resRule).toContain('.res-row.multi,')
    expect(resRule).toContain('.res-row:active {')
    expect(resRule).toContain('--fg-dim: var(--fg)')
    for (const theme of themes) {
      const t = theme.css
      const accent = token(t, 'accent')
      const softAlpha = mixPercent(t, 'accent-soft')
      const multiAlpha = mixPercent(t, 'multi')
      const fg = token(t, 'fg')
      const surfaces = [
        mix(accent, token(t, 'surface-2'), softAlpha), // .row.sel
        mix(accent, token(t, 'surface'), softAlpha),   // .res-row.sel
        mix(accent, token(t, 'surface'), multiAlpha),  // .row.multi / .res-row.multi
        token(t, 'btn-hover'),                        // .row:active / .res-row:active
        token(t, 'btn-active'),                       // .sort-pick:active
        token(t, 'btn-hover')                         // .col-head > div:active
      ]
      for (const surface of surfaces) expect(ratio(fg, surface)).toBeGreaterThanOrEqual(4.5)
    }
    expect(overlays.slice(overlays.indexOf('.sort-pick:active {')).split('}')[0])
      .toContain('--fg-dim: var(--fg)')
    expect(table.slice(table.indexOf('.col-head > div:active {')).split('}')[0])
      .toContain('--fg-dim: var(--fg)')
  })

  it('the star keeps both states above the 3:1 non-text floor on every well', () => {
    const overlays = read('src/styles/overlays.css')
    const state = overlays.slice(overlays.indexOf('button.star:hover:not(:disabled),')).split('}')[0]
    expect(state).toContain('button.star:active:not(:disabled) {')
    expect(state).toContain('--star-off: var(--fg-dim)')
    expect(state).toContain('--star-on: var(--accent-text)')
    for (const theme of themes) {
      const t = theme.css
      for (const surface of ['surface-2', 'hover', 'btn-hover', 'btn-active']) {
        expect(ratio(token(t, 'fg-dim'), token(t, surface))).toBeGreaterThanOrEqual(3)
        expect(ratio(textToken(t), token(t, surface))).toBeGreaterThanOrEqual(3)
      }
    }
  })
})
