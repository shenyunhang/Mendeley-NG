/**
 * A twenty-third pass: the custom title bar's drag region swallowing three
 * fixed cards, a fixed card placed from a negative anchor, a dialog cap hint
 * that never left, export plans claiming source names rather than generated
 * ones, an atomic write's temp file on a failed rename, boolean IPC arguments
 * coerced by truthiness, a lookup key that assumed a string, a cached page
 * number with no range, and a progress beat published twice. Pure rules,
 * real temporary files and source-shape guards; no browser, no Electron, no
 * network.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { GAP, spotFor } from '../src/lib/cardSpot'
import { lookupAnswerKey, MAX_LOOKUP_KEY_FIELD } from '../shared/lookupFlights'
import { queueJsonWrite } from '../shared/jsonWriteQueue'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('the three fixed toolbar cards opt out of the window drag region', () => {
  it('the opt-out selector names dialog descendants as well as the menu popover', () => {
    const css = read('src/styles/layout.css')
    const rule = css.slice(css.indexOf('html.custom-title-bar .toolbar :is(')).split('}')[0] ?? ''
    expect(rule).toContain('[role="dialog"]')
    expect(rule).toContain('.menu-pop')
    expect(rule).toContain('[role="menuitem"]')
    expect(rule).toContain('-webkit-app-region: no-drag')
  })

  it('all three cards are dialogs and all three escape by being fixed', () => {
    for (const p of [
      'src/components/ColumnPicker.tsx',
      'src/components/FilterMenu.tsx',
      'src/components/SortMenu.tsx'
    ]) {
      expect(read(p)).toContain('role="dialog"')
      expect(read(p)).toContain('className="col-picker')
    }
    expect(read('src/styles/overlays.css')).toContain('position: fixed;')
  })
})

describe('a card hung off an anchor scrolled past the left edge', () => {
  const card = { top: 0, bottom: 0, left: 0, width: 200, height: 30 }
  const view = { width: 800, height: 600 }

  it('clamps an underflow reading to the same gap as an overflow one', () => {
    const anchor = { top: 10, bottom: 50, left: -80, width: 80, height: 40 }
    expect(spotFor(anchor, card, view)).toEqual({ top: 54, left: GAP })
  })

  it('leaves an in-window anchor and the right-edge clamp alone', () => {
    const inside = { top: 10, bottom: 50, left: 10, width: 80, height: 40 }
    const right = { ...inside, left: 700 }
    expect(spotFor(inside, card, view).left).toBe(10)
    expect(spotFor(right, card, view).left).toBe(596)
  })

  it('prefers the left gap when the card is wider than the window', () => {
    const wide = { ...card, width: 900 }
    const anchor = { top: 10, bottom: 50, left: 300, width: 80, height: 40 }
    expect(spotFor(anchor, wide, view).left).toBe(GAP)
  })

  it('clamps both edges in one rule', () => {
    expect(read('src/lib/cardSpot.ts')).toContain(
      'Math.max(GAP, Math.min(aLeft, vw - cardWidth - GAP))'
    )
  })
})

describe('the dialog cap hint describes the value in the box now', () => {
  it('the clipped flag is a reading, not a latch', () => {
    const dialog = read('src/components/AskDialog.tsx')
    expect(dialog).toContain('setClipped(got.clipped)')
    expect(dialog).not.toContain('if (got.clipped) setClipped(true)')
    expect(dialog).toContain("aria-describedby={atCap || clipped ? 'ask-cap-hint' : undefined}")
  })
})

describe('an export plan claims the names it hands out', () => {
  it('registers generated targets, folded for case-insensitive file systems', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('const nextSuffix = new Map<string, number>()')
    expect(system).toContain('const taken = new Set<string>()')
    expect(system).toContain('while (taken.has(name.toLowerCase()) && hops++ < planFiles.length) name = nameFor(++n)')
    expect(system).toContain('if (taken.has(name.toLowerCase())) continue')
    expect(system).toContain('nextSuffix.set(folded, n)')
    expect(system).toContain('taken.add(name.toLowerCase())')
    expect(system).not.toContain('taken.get(base)')
  })

  it('every leave exit can retire the progress bar', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('let retireTotal = 0')
    expect(system).toContain('retireTotal = copies.length')
    expect(
      system.match(/say\(\{ phase: 'done', done, total: retireTotal, bytes \}\)/g) ?? []
    ).toHaveLength(2)
    expect(system).toContain("say({ phase: 'done', done, total: safeCopies.length, bytes })")
    const failedArm = system.slice(system.indexOf('// A write failure in the `files` pool'))
    expect(failedArm).toContain("say({ phase: 'done', done, total: retireTotal, bytes })")
  })
})

describe('a failed rename does not leave a half-written table behind', () => {
  let dir = ''
  let file = ''

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-tmp-clean-'))
    file = path.join(dir, 'table.json')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))

  it('unlinks the temp file and keeps the chain usable', async () => {
    // A rename onto an existing directory fails on every platform, which is
    // the same arm a busy or permission-refused destination reaches.
    fs.mkdirSync(file)
    await expect(queueJsonWrite(file, { a: 1 })).rejects.toThrow()
    expect(fs.existsSync(file + '.tmp')).toBe(false)
    fs.rmdirSync(file)
    await queueJsonWrite(file, { ok: true })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ok: true })
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('the cleanup sits inside the write door, before the queue tail swallows it', () => {
    const queue = read('shared/jsonWriteQueue.ts')
    expect(queue).toContain('await fsp.unlink(tmp).catch(() => undefined)')
    expect(queue.indexOf('await fsp.unlink(tmp).catch(() => undefined)'))
      .toBeLessThan(queue.indexOf('const tail = run.catch(() => undefined)'))
  })
})

describe('boolean IPC arguments are checked, not coerced by truthiness', () => {
  it('a manual update check needs a real boolean', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater).toContain("ipcMain.handle('updater:check', (_event, quiet?: unknown)")
    expect(updater).toContain('checkForUpdate(quiet === true)')
  })

  it('only a real boolean turns an incremental sync into a full one', () => {
    const library = read('electron/main/ipc/library.ts')
    expect(library).toContain('const full = rawFull === true')
    expect(library).toContain('return await sync(full)')
    expect(library).not.toContain('sync(rawFull)')
  })
})

describe('a malformed library row does not break the lookup answer key', () => {
  it('a non-string doi or title is treated as absent', () => {
    expect(() => lookupAnswerKey('a', 12 as unknown as string)).not.toThrow()
    expect(lookupAnswerKey('a', 12 as unknown as string, { title: 1 } as unknown as string))
      .toBe('["a","","",""]')
  })

  it('strings are still clamped to the same field ceiling', () => {
    const key = lookupAnswerKey('a', 'x'.repeat(600), 'y'.repeat(600), 2024)
    expect(JSON.parse(key)[1]).toHaveLength(MAX_LOOKUP_KEY_FIELD)
    expect(JSON.parse(key)[2]).toHaveLength(MAX_LOOKUP_KEY_FIELD)
    expect(read('shared/lookupFlights.ts')).toMatch(/typeof v === 'string'/)
  })
})

describe('a cached references page is a real page number', () => {
  it('the entry shape has an integer range and one bad row is dropped alone', () => {
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain('const MAX_REF_ENTRY_PAGE = 100_000')
    expect(refs).toContain('Number.isInteger(e.page) && e.page >= 0 && e.page <= MAX_REF_ENTRY_PAGE')
    expect(refs).toContain('if (isEntry(e)) entries[id] = e')
    expect(refs).not.toContain('typeof e.page ===')
  })
})

describe('one progress beat is published once', () => {
  it('the publisher remembers the last done value', () => {
    const refresh = read('electron/main/citationRefresh.ts')
    expect(refresh).toContain('let publishedAt = -1')
    expect(refresh).toContain('if (result.done === publishedAt) return')
    expect(refresh).toContain('publishedAt = result.done')
    // Both callers keep asking; only the publisher decides whether to send.
    expect(refresh).toContain('if (result.done < result.total) publish()')
    expect(refresh).toContain('if (result.done > 0) publish()')
    expect(refresh.indexOf('publishedAt = result.done'))
      .toBeLessThan(refresh.indexOf('done: result.done, total: result.total'))
  })
})
