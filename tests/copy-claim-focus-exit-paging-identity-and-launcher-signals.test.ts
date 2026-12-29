/**
 * The sixtieth diagnosis round: four sibling-rule gaps on the renderer and
 * two on the build/launcher tooling. The pure rules are driven behaviourally;
 * the wiring is pinned with the same source-string guards the rest of the
 * suite uses, because the UI driving lives in the smoke run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createClipboardGate } from '../src/lib/clipboardGate'
import {
  createPopoverDismiss,
  popoverFocusCloses,
  popoverPressCloses
} from '../src/lib/popoverDismiss'
import {
  firstPage,
  pagingKey,
  RESULT_PAGE_SIZE,
  remainingCount,
  shownLimit
} from '../src/lib/resultPaging'
import { MENU_DISABLED_HINT, menuDisabledHint, menuItemTitle } from '../src/lib/menuDisabledHint'
import { makeTranslator } from '../src/lib/i18n'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = path.dirname(dir)
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('a copy press claims the clipboard before React commits state', () => {
  it('two claims in one tick cannot both start a write', () => {
    const gate = createClipboardGate()
    expect(gate.claim()).toBe(true)
    expect(gate.isBusy()).toBe(true)
    expect(gate.claim()).toBe(false)
    gate.release()
    expect(gate.isBusy()).toBe(false)
    // `.finally` is the single exit for success, failure and timeout; a
    // second release from another arm must not unlock a new press's claim.
    expect(gate.claim()).toBe(true)
    gate.release()
    gate.release()
    expect(gate.isBusy()).toBe(false)
    expect(gate.claim()).toBe(true)
  })

  it('the fifth copy surface uses the same gate as the notes pane', () => {
    const copy = read('src/components/CopyValueButton.tsx')
    expect(copy).toContain("import { createClipboardGate } from '../lib/clipboardGate'")
    expect(copy).toContain('const gate = useRef(createClipboardGate())')
    // The state-only guard stays as the render-facing answer; the claim sits
    // next to it, so the press path has both.
    expect(copy).toContain('if (busy) return')
    expect(copy.indexOf('if (!gate.current.claim()) return'))
      .toBeGreaterThan(copy.indexOf('if (busy) return'))
    expect(copy).toContain('gate.current.release()')
    expect(copy.indexOf('gate.current.release()'))
      .toBeGreaterThan(copy.indexOf('}).finally(() => {'))
  })
})

describe('focus leaving a non-modal card is a departure, not a pointer press', () => {
  it('only focus that stays inside the card keeps it open', () => {
    expect(popoverFocusCloses(true)).toBe(false)
    expect(popoverFocusCloses(false)).toBe(true)
    const rules = createPopoverDismiss()
    expect(rules.focus(true)).toBe(false)
    expect(rules.focus(false)).toBe(true)
    // A press landing on the card is still the pointer rule, unchanged.
    expect(popoverPressCloses(true, false)).toBe(false)
    expect(rules.press('mouse', false, false)).toBe(true)
  })

  it('the dismissal hook listens for focusout on the card and cleans it up', () => {
    const hook = read('src/lib/hooks/usePopoverDismiss.ts')
    expect(hook).toContain('const onFocusOut = (e: FocusEvent) => {')
    expect(hook).toContain('rules.current.focus(insideCard)')
    expect(hook).toContain("card.current?.addEventListener('focusout', onFocusOut)")
    expect(hook).toContain("card.current?.removeEventListener('focusout', onFocusOut)")
    expect(hook.indexOf('const onFocusOut')).toBeLessThan(hook.indexOf('return () => {'))
    // The three cards keep the shared hook and their own mouse-leave handler.
    for (const file of ['ColumnPicker.tsx', 'FilterMenu.tsx', 'SortMenu.tsx']) {
      const src = read(`src/components/${file}`)
      expect(src, file).toContain('const onCardLeave = usePopoverDismiss(anchor, card, onClose)')
      expect(src, file).toContain('onMouseLeave={onCardLeave}')
    }
  })
})

describe('the window identity names every control that changes the answer', () => {
  it('a changed identity is a fresh first page, during render', () => {
    const first = pagingKey('word', 'title', 1, 3, 40)
    const changed = pagingKey('word', 'year', -1, 3, 40)
    expect(first).not.toBe(changed)
    expect(shownLimit({ key: first, limit: 320 }, changed, 1000)).toBe(RESULT_PAGE_SIZE)
    expect(shownLimit({ key: changed, limit: 320 }, changed, 1000)).toBe(320)
    expect(remainingCount(firstPage(first), changed, 87)).toBe(47)
  })

  it('the three count-shaped panes compose a key instead of using the filter', () => {
    const ft = read('src/components/FullTextView.tsx')
    expect(ft).toContain('pagingKey(query, sort.key, sort.dir, hits.length, docById.size)')
    expect(ft).toContain('shownLimit(page, key, groups.length)')
    expect(ft).toContain('remainingCount(page, key, groups.length)')
    expect(ft).toContain('expanded.key === key ? expanded.ids : NO_IDS')
    expect(ft).toContain('}, [key])')

    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('pagingKey(query, hits.length, docById.size)')
    expect(refs).toContain('shownLimit(page, key, groups.length)')
    expect(refs).toContain('expanded.key === key ? expanded.ids : NO_IDS')

    const trash = read('src/components/TrashView.tsx')
    expect(trash).toContain('pagingKey(deferredQuery, docs.length)')
    expect(trash).toContain('shownLimit(page, key, rows.length)')
    expect(trash).toContain('remainingCount(page, key, rows.length)')
  })
})

describe('the disabled full resync button says why it is off', () => {
  it('the reason is a whole dictionary key in both languages', () => {
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(MENU_DISABLED_HINT.syncBusy).toBe('上一次同步还在收尾，请稍后再试。')
    expect(menuDisabledHint(zh, 'syncBusy')).toBe(MENU_DISABLED_HINT.syncBusy)
    expect(en(MENU_DISABLED_HINT.syncBusy))
      .toBe('The previous sync is still finishing. Please try again in a moment.')
    expect(menuItemTitle('does X', MENU_DISABLED_HINT.syncBusy, true))
      .toBe(MENU_DISABLED_HINT.syncBusy)
    expect(menuItemTitle('does X', MENU_DISABLED_HINT.syncBusy, false)).toBe('does X')
  })

  it('settings swaps the tooltip and puts the reason in the accessible name', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('data-full-resync')
    expect(settings).toContain("menuDisabledHint(t, 'syncBusy')")
    expect(settings).toContain('menuItemTitle(')
    // Two answers: the title and the sr-only span.
    expect((settings.match(/menuDisabledHint\(t, 'syncBusy'\)/g) ?? [])).toHaveLength(2)
  })
})

describe('the packaged build checks all three IPC directions', () => {
  it('the gate collects ipcRenderer.send and ipcMain.on and compares them', () => {
    const gate = read('scripts/verify-build.mjs')
    expect(gate).toContain('const sendsToMain = collectChannels(preloadSrc,')
    expect(gate).toContain('const ons = collectChannels(mainSrc,')
    expect(gate).toContain('if (!ons.has(channel)) fail(')
    expect(gate.indexOf('const ons ='))
      .toBeLessThan(gate.indexOf('if (!ons.has(channel)) fail('))
    expect(gate).toContain('ipcMain\\.on(?:\\?\\.)?\\(')
    expect(gate).toContain('ipcRenderer\\.send\\(')
  })

  it('the only one-way channel really has a listener on both init branches', () => {
    const preload = read('electron/preload/index.ts')
    const updater = read('electron/main/updater.ts')
    expect(preload).toContain("ipcRenderer.send('updater:subscribed')")
    expect((updater.match(/ipcMain\.on(?:\?\.)?\('updater:subscribed'/g) ?? [])).toHaveLength(2)
  })
})

describe('a signal reaching a launcher reaches its child', () => {
  it('the shared helper forwards both signals and is called by propagateExit', () => {
    const shared = read('scripts/_shared.mjs')
    expect(shared).toContain('export function forwardSignals(child) {')
    expect(shared).toContain("process.once('SIGINT', stop)")
    expect(shared).toContain("process.once('SIGTERM', stop)")
    const body = shared.slice(shared.indexOf('export function propagateExit(child) {'))
    expect(body).toContain('forwardSignals(child)')
  })

  it('the three launchers that spawn a long-lived child call the helper', () => {
    expect(read('scripts/start.mjs')).toContain('propagateExit(child)')
    for (const [file, name] of [
      ['scripts/package-installer.mjs', 'forwardSignals(child)'],
      ['scripts/smoke-update-schedule.mjs', 'forwardSignals(child)']
    ] as const) {
      const src = read(file)
      expect(src, file).toContain("from './_shared.mjs'")
      expect(src, file).toContain(name)
    }
  })
})
