/**
 * Three surfaces from the same review pass:
 *
 * - a popped undo step now gets the ceiling its own inverse batch needs, so a
 *   three-lane rollback cannot be declared failed while it is still working;
 * - an unavailable command is a named state rather than a faded copy of the
 *   button, so its label stays readable in both palettes;
 * - search results say "selection list" instead of "column of toggle buttons".
 *
 * The timing rule, the contrast numbers and the dictionary answer are real
 * values computed here; the DOM is driven by the smoke run, so the wiring is
 * checked with source guards in the project's usual style.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { BATCH_LANES } from '../src/lib/budgets'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import { raceUndoStep, undoStepBudget } from '../src/lib/undoStep'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { BATCH_ITEM_TIMEOUT_MS, UNDO_TIMEOUT_MS } from '../src/lib/timing'
import { makeTranslator } from '../src/lib/i18n'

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

/** A clock whose timers only fire when a test says so. */
function fakeClock() {
  let current = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    pending: () => timers.size,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    }
  }
}

describe('one undo step gets the ceiling of the batch it has to invert', () => {
  it('an ordinary one-step undo keeps the named floor', () => {
    expect(undoStepBudget()).toBe(UNDO_TIMEOUT_MS)
    expect(undoStepBudget(0, 0)).toBe(UNDO_TIMEOUT_MS)
    expect(undoStepBudget(1)).toBe(UNDO_TIMEOUT_MS)
    expect(undoStepBudget(3)).toBe(UNDO_TIMEOUT_MS)
    expect(BATCH_ITEM_TIMEOUT_MS).toBeLessThan(UNDO_TIMEOUT_MS)
  })

  it('matches the serial reference for every wave shape', () => {
    const reference = (poolItems: number, serialItems = 0) => {
      const waves = Math.ceil(poolItems / BATCH_LANES)
      const poolMs = waves ? (waves + 1) * BATCH_ITEM_TIMEOUT_MS : 0
      return Math.max(UNDO_TIMEOUT_MS, poolMs + serialItems * BATCH_ITEM_TIMEOUT_MS)
    }
    for (let poolItems = 0; poolItems <= 80; poolItems++) {
      for (const serialItems of [0, 1, 4]) {
        expect(undoStepBudget(poolItems, serialItems)).toBe(reference(poolItems, serialItems))
      }
    }
  })

  it('ten papers on three lanes outlive the old whole-step clock', () => {
    // Four waves of individually bounded cloud calls plus one wave of margin.
    const budget = undoStepBudget(10)
    expect(Math.ceil(10 / BATCH_LANES)).toBe(4)
    expect(budget).toBe((4 + 1) * BATCH_ITEM_TIMEOUT_MS)
    expect(budget).toBeGreaterThan(UNDO_TIMEOUT_MS)
    expect(budget).toBeGreaterThanOrEqual(4 * BATCH_ITEM_TIMEOUT_MS)
  })

  it('a merge rollback counts its serial field reverts as well as the pool', () => {
    const fields = 2
    const trashed = 3
    const budget = undoStepBudget(trashed, fields)
    expect(budget).toBe(fields * BATCH_ITEM_TIMEOUT_MS + 2 * BATCH_ITEM_TIMEOUT_MS)
    expect(budget).toBeGreaterThan(UNDO_TIMEOUT_MS)
    expect(budget).toBeGreaterThanOrEqual(
      (fields + Math.ceil(trashed / BATCH_LANES)) * BATCH_ITEM_TIMEOUT_MS
    )
  })

  it('the rule is pure arithmetic with injectable lanes, item times and floor', () => {
    expect(undoStepBudget(7, 0, 2, 10, 0)).toBe(5 * 10)
    expect(undoStepBudget(0, 3, 2, 10, 0)).toBe(30)
    expect(undoStepBudget(Number.NaN, -3, 0, 10, 25)).toBe(25)
    expect(undoStepBudget(2, 0, 2, 10, 1000)).toBe(1000)
  })

  it('a stalled batch only times out at its own budget, not at the old floor', async () => {
    const fake = fakeClock()
    const budget = undoStepBudget(10)
    const pending = raceUndoStep(() => new Promise<void>(() => {}), budget, fake.clock)
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(UNDO_TIMEOUT_MS)
    expect(fake.pending()).toBe(1)
    expect(caught).toBeNull()
    fake.advance(budget - UNDO_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('timeout')
    expect(classifyActionFailure(caught)).toBe('network')
    expect(friendlyError(caught, '撤销失败')).toContain('检查连接')
    expect(fake.pending()).toBe(0)
  })

  it('the old clock-only call shape still works', async () => {
    const fake = fakeClock()
    const pending = raceUndoStep(() => new Promise<void>(() => {}), fake.clock)
    void pending.catch(() => {})
    fake.advance(UNDO_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('timeout')
  })

  it('a nonsense budget falls back to the named floor', async () => {
    const fake = fakeClock()
    const pending = raceUndoStep(() => new Promise<void>(() => {}), Number.NaN, fake.clock)
    void pending.catch(() => {})
    fake.advance(UNDO_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('timeout')
  })

  it('the hook measures a workload at registration and hands the budget to the race', () => {
    const hook = read('src/lib/hooks/useUndo.ts')
    expect(hook).toContain('budgetMs: number')
    expect(hook).toContain('poolItems = 0')
    expect(hook).toContain('serialItems = 0')
    expect(hook).toContain('budgetMs: undoStepBudget(poolItems, serialItems)')
    expect(hook).toContain('raceUndoStep(top.run, top.budgetMs)')
    expect(hook).toContain('import { createUndoGate, raceUndoStep, undoStepBudget }')
    expect(read('tsconfig.node.json')).toContain('"src/lib/undoStep.ts"')
    expect(read('src/lib/undoStep.ts')).toContain("import { BATCH_LANES } from './budgets'")
  })

  it('all six registrations name the amount of cloud work they invert', () => {
    const app = readAppSource(read)
    expect((app.match(/pushUndo\(/g) ?? []).length).toBe(6)
    for (const shape of [
      '}, moved.length)',
      // Batch edit used to register `list.length` even when only part of the
      // selection was patched; its inverse batch is now `changed`, the rows
      // the cloud accepted, so the budget describes the real work.
      '}, changed.length)',
      '}, returning.length)',
      'trashed.length,\n        patched ? Object.keys(prev).length : 0',
      'trashed.length,\n      patched ? Object.keys(prev).length : 0'
    ]) {
      expect(app, shape).toContain(shape)
    }
    expect((app.match(/\}, changed\.length\)/g) ?? []).length).toBe(2)
    expect(app).not.toContain('}, list.length)')
    expect(app).toContain('const returning = list.filter((x) => goneIds.has(x.id))')
    expect(app).toContain('await restoreDocs(returning)')
  })
})

describe('an unavailable command is readable, not a faded copy', () => {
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
  const token = (css: string, name: string): string => {
    const m = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
    if (!m) throw new Error('missing ' + name)
    return m[1]!
  }
  const blend = (fg: string, bg: string, alpha: number): string => {
    const ch = (s: string, i: number) => parseInt(s.replace('#', '').slice(i, i + 2), 16)
    return '#' + [0, 2, 4].map((i) =>
      Math.round(alpha * ch(fg, i) + (1 - alpha) * ch(bg, i)).toString(16).padStart(2, '0')
    ).join('')
  }
  const themes = () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    return [
      { name: 'dark', css: css.slice(0, split) },
      { name: 'light', css: css.slice(split) }
    ]
  }
  const rule = (css: string, selector: string): string =>
    css.slice(css.indexOf(selector)).split('}')[0]!

  it('both palettes carry the same three disabled tokens', () => {
    for (const { name, css } of themes()) {
      for (const key of ['btn-disabled', 'fg-disabled', 'border-disabled']) {
        expect(token(css, key), `${name} ${key}`).toMatch(/^#[0-9a-fA-F]{6}$/)
      }
    }
    const css = read('src/styles/base.css')
    for (const key of ['btn-disabled', 'fg-disabled', 'border-disabled']) {
      expect((css.match(new RegExp('--' + key + ':', 'g')) ?? []).length).toBe(2)
    }
  })

  it('the disabled label clears AA on every surface it sits on', () => {
    for (const { name, css } of themes()) {
      const fg = token(css, 'fg-disabled')
      const surfaces = [
        token(css, 'btn-disabled'), token(css, 'panel'),
        token(css, 'surface'), token(css, 'bg-2')
      ]
      for (const surface of surfaces) {
        expect(ratio(fg, surface), `${name} ${fg} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
      // The state still has to look quieter than a live command.
      expect(ratio(fg, token(css, 'btn-disabled')),
        `${name} disabled vs live label`).toBeLessThan(
        ratio(token(css, 'fg'), token(css, 'bg-3'))
      )
    }
  })

  it('the old whole-button fade really was below AA on both palettes', () => {
    for (const { name, css } of themes()) {
      const parent = token(css, 'bg-2')
      const fadedFg = blend(token(css, 'fg'), parent, 0.45)
      const fadedBg = blend(token(css, 'bg-3'), parent, 0.45)
      expect(ratio(fadedFg, fadedBg), name).toBeLessThan(4.5)
      expect(ratio(token(css, 'fg-disabled'), token(css, 'btn-disabled')), name)
        .toBeGreaterThan(ratio(fadedFg, fadedBg))
    }
  })

  it('no disabled rule discounts opacity any more', () => {
    const css = read('src/styles/base.css')
    expect(rule(css, 'button:disabled {')).not.toContain('opacity')
    expect(rule(css, 'button:disabled {')).toContain('var(--fg-disabled)')
    expect(rule(css, 'button:disabled {')).toContain('var(--btn-disabled)')
    expect(rule(css, 'button:disabled {')).toContain('var(--border-disabled)')
    expect(rule(css, 'button.primary:disabled {')).toContain('var(--fg-disabled)')
    expect(rule(read('src/styles/tree-actions.css'), 'button.mini:disabled {'))
      .not.toContain('opacity')
    expect(rule(read('src/styles/tree-actions.css'), 'button.mini:disabled {'))
      .toContain('var(--fg-disabled)')
    expect(rule(read('src/styles/results.css'), '.err-close:disabled {'))
      .not.toContain('opacity')
    expect(rule(read('src/styles/results.css'), '.err-close:disabled {'))
      .toContain('var(--fg-disabled)')
    expect(css.indexOf('button.primary:disabled {'))
      .toBeGreaterThan(css.indexOf('button.primary {'))
  })
})

describe('search results are a selection list, not toggle buttons', () => {
  const src = () => read('src/components/SearchResults.tsx')

  it('the virtualiser is a labelled multi-select listbox', () => {
    expect(src()).toContain('role="listbox"')
    expect(src()).toContain("aria-label={t('文献列表')}")
    expect(src()).toContain('aria-multiselectable="true"')
    expect(src()).toContain('role="presentation"')
    expect(src()).toContain('role="option"')
    expect(src()).not.toContain('role="button"')
    expect(src()).not.toContain('aria-pressed=')
    expect(src()).toContain('aria-selected={selected || picked}')
    expect(src()).toContain('aria-posinset={index + 1}')
    expect(src()).toContain('aria-setsize={setSize}')
  })

  it('the label has an English answer and the keyboard contract is intact', () => {
    expect(makeTranslator('en')('文献列表')).toBe('Paper list')
    for (const shape of [
      'isContextMenuKey(e)', 'rowMenuAnchorFor(e.currentTarget)',
      'aria-keyshortcuts="Shift+F10 ContextMenu"', 'aria-haspopup="menu"',
      'tabIndex={0}', '{...READ_ON_DOUBLE_CLICK_PROPS}'
    ]) {
      expect(src(), shape).toContain(shape)
    }
  })
})
