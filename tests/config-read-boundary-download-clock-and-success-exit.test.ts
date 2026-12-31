/**
 * Four surfaces that only differ in where the failure happens: a hand-edited
 * config crossing into the renderer, a long download pool holding the global
 * action gate, three cross-process pushes that can outlive their receiver,
 * and the two panes whose successful batch had no next step.
 *
 * The rules are pure, so they are checked with fixed inputs here; everything
 * that needs a live window is a source guard on the exact wiring string.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { restoreConfigAnswer } from '../shared/configRead'
import { safeSend } from '../shared/safeSend'
import { ActionDeadlineError, createActionDeadline } from '../src/lib/actionDeadline'
import { downloadRunBudgetMs, DOWNLOAD_RUN_MAX_MS } from '../src/lib/downloadRunBudget'
import { importDoneAllowsBackToList } from '../src/lib/importDoneAction'
import { describeActionFailure, classifyActionFailure } from '../src/lib/actionFailure'
import { IPC_PDF_DOWNLOAD_TIMEOUT_MS } from '../src/lib/timing'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { TimeoutClock } from '../src/lib/ipcTimeout'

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
    now: () => current,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size
  }
}

describe('the config read half uses the write half whitelist', () => {
  const fallback = { pdfDir: '/papers', fontSize: 15 }

  it('drops bad shapes but keeps the two mandatory defaults', () => {
    const answer = restoreConfigAnswer({
      pdfDir: 123,
      fontSize: 'big',
      views: {},
      savedSearches: 'abc',
      openPaperIds: 'abc',
      dupeIgnores: 'x',
      colWidths: [1, 2],
      sort: 'title',
      theme: 'solarized',
      window: 'maximized'
    }, fallback)
    expect(answer.pdfDir).toBe('/papers')
    expect(answer.fontSize).toBe(15)
    for (const key of ['views', 'savedSearches', 'openPaperIds', 'dupeIgnores',
      'colWidths', 'sort', 'theme', 'window'] as const) {
      expect(answer[key], key).toBeUndefined()
    }
  })

  it('keeps a well-formed config and an honest language', () => {
    const answer = restoreConfigAnswer({
      pdfDir: '/chosen',
      fontSize: 18,
      language: 'en',
      views: [{ id: 'v', name: 'Reading', cols: ['title'] }],
      savedSearches: [],
      openPaperIds: ['a', 'b'],
      dupeIgnores: [['a', 'b']],
      colWidths: { title: 300 },
      sort: { key: 'title', dir: 1 },
      window: { x: 0, y: 0, width: 900, height: 600 }
    }, fallback)
    expect(answer.pdfDir).toBe('/chosen')
    expect(answer.fontSize).toBe(18)
    expect(answer.language).toBe('en')
    expect(answer.views).toHaveLength(1)
    expect(answer.openPaperIds).toEqual(['a', 'b'])
    expect(answer.sort).toEqual({ key: 'title', dir: 1 })
    expect(answer.window?.width).toBe(900)
  })

  it('a non-object or a forbidden key cannot become a renderer answer', () => {
    expect(restoreConfigAnswer(null, fallback)).toEqual(fallback)
    expect(restoreConfigAnswer([1, 2], fallback)).toEqual(fallback)
    const answer = restoreConfigAnswer({ __proto__: { poisoned: true }, language: 'zh' }, fallback)
    expect(answer.language).toBe('zh')
    expect(answer.pdfDir).toBe('/papers')
    expect((answer as unknown as Record<string, unknown>).poisoned).toBeUndefined()
  })

  it('both config IPC surfaces call the same rule', () => {
    const src = read('electron/main/ipc/library.ts')
    expect(src).toContain("ipcMain.handle('config:get', () => restoreConfigAnswer(")
    expect(src).toContain('const cur = restoreConfigAnswer(loadConfig(), configFallback())')
    expect(src).toContain('const next = { ...cur, ...patch }')
    expect(read('electron/main/store.ts')).toContain('export function configFallback()')
  })
})

describe('one ceiling for the whole download pool', () => {
  it('the budget follows waves with one file ceiling as the floor', () => {
    expect(downloadRunBudgetMs(1, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS))
      .toBe(IPC_PDF_DOWNLOAD_TIMEOUT_MS)
    expect(downloadRunBudgetMs(3, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS))
      .toBe(IPC_PDF_DOWNLOAD_TIMEOUT_MS)
    expect(downloadRunBudgetMs(4, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS))
      .toBe(2 * IPC_PDF_DOWNLOAD_TIMEOUT_MS)
    expect(downloadRunBudgetMs(9, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS))
      .toBe(3 * IPC_PDF_DOWNLOAD_TIMEOUT_MS)
    expect(downloadRunBudgetMs(0, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS))
      .toBe(IPC_PDF_DOWNLOAD_TIMEOUT_MS)
  })

  it('a migration-sized queue cannot hold the gate for days', () => {
    expect(DOWNLOAD_RUN_MAX_MS).toBe(30 * 60 * 1000)
    expect(downloadRunBudgetMs(6000, 3, IPC_PDF_DOWNLOAD_TIMEOUT_MS)).toBe(DOWNLOAD_RUN_MAX_MS)
    expect(downloadRunBudgetMs(6000, 1, IPC_PDF_DOWNLOAD_TIMEOUT_MS)).toBe(DOWNLOAD_RUN_MAX_MS)
    expect(downloadRunBudgetMs(Number.NaN, 0, Number.NaN)).toBe(0)
  })

  it('an exhausted budget stops new work and rejects a stalled pool', async () => {
    const fake = fakeClock()
    const deadline = createActionDeadline(
      downloadRunBudgetMs(9, 3, 100), { now: fake.now, clock: fake.clock }
    )
    expect(() => deadline.check()).not.toThrow()
    fake.advance(299)
    expect(() => deadline.check()).not.toThrow()
    const pool = deadline.race(new Promise<void>(() => {}))
    expect(fake.pending()).toBe(1)
    fake.advance(1)
    await expect(pool).rejects.toBeInstanceOf(ActionDeadlineError)
    expect(fake.pending()).toBe(0)
    expect(() => deadline.check()).toThrow(ActionDeadlineError)
  })

  it('the timeout reason reaches the connection advice in both languages', () => {
    const error = new ActionDeadlineError(DOWNLOAD_RUN_MAX_MS)
    expect(classifyActionFailure(error)).toBe('network')
    expect(describeActionFailure(error)).toBe('连不上网络，请检查连接后重试。')
    expect(describeActionFailure(error, makeTranslator('en')))
      .toBe('Could not reach the network. Check your connection and retry.')
  })

  it('the pool uses check, race and the shared failure line', () => {
    const app = read('src/lib/hooks/usePdfDownloads.ts')
    expect(app).toContain('downloadRunBudgetMs(need.length, lanes, IPC_PDF_DOWNLOAD_TIMEOUT_MS)')
    expect(app).toContain('const deadline = createActionDeadline(')
    expect(app).toContain('deadline.check()')
    expect(app).toContain('const pool = Promise.all(Array.from({ length: lanes }, work))')
    expect(app).toContain('await deadline.race(pool)')
    expect(app).toContain('dlStop.current = true')
    expect(app).toContain('flashBatch(describeActionFailure(e, translator), BATCH_FAILED_MESSAGE_VISIBLE_MS)')
    expect(app).toContain('raceWithTimeout(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/downloadRunBudget.ts"')
  })
})

describe('the last bare cross-process pushes', () => {
  it('a destroyed receiver is not an update or a window failure', () => {
    const failures: unknown[] = []
    expect(() => safeSend(() => { throw new Error('Object has been destroyed') },
      (e) => failures.push(e))).not.toThrow()
    expect(failures).toHaveLength(1)
    expect(() => safeSend(() => {})).not.toThrow()
  })

  it('both replay listeners and the maximise push use the shared sink', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater.match(/safeSend\(\(\) => \{ if \(currentState\) event\.reply\('updater:state', currentState\) \}\)/g))
      .toHaveLength(2)
    expect(updater).toContain('if (currentState) event.reply(')
    const win = read('electron/main/window.ts')
    expect(win).toContain('const sendMaximized = () => safeSend(')
    expect(win).toContain("() => w.webContents.send('window:maximized', w.isMaximized())")
  })
})

describe('a clean import has one press back to the list', () => {
  it('only a clean run that created something offers the exit', () => {
    expect(importDoneAllowsBackToList(null)).toBe(false)
    expect(importDoneAllowsBackToList({ n: 0, failed: 0, stopped: false })).toBe(false)
    expect(importDoneAllowsBackToList({ n: 5, failed: 1, stopped: false })).toBe(false)
    expect(importDoneAllowsBackToList({ n: 5, failed: 0, stopped: true })).toBe(false)
    expect(importDoneAllowsBackToList({ n: 5, failed: 0, stopped: false })).toBe(true)
  })

  it('the button sits beside the announced line, not inside it', () => {
    const imp = read('src/components/ImportView.tsx')
    expect(imp).toContain('<div className="pdf-msg" role="status" title={doneLine}>')
    expect(imp).toContain('importDoneAllowsBackToList(done)')
    expect(imp).toContain('<button className="ft-empty-action" onClick={onClose}>{t(\'返回列表\')}</button>')
    const add = read('src/components/AddByIdView.tsx')
    expect(add).toContain('<div className="pdf-msg" role="status" title={msg}>{msg}</div>')
    expect(add).toContain('importDoneAllowsBackToList(addedRun)')
    expect(add).toContain('setAddedRun({ n: created.length, failed: failedKeys.length, stopped: stopRef.current })')
    expect(new Set(translatedKeys()).has('返回列表')).toBe(true)
    expect(read('tsconfig.node.json')).toContain('"src/lib/importDoneAction.ts"')
  })
})

describe('the last accessibility and copy details', () => {
  it('a disabled contents button says why in its own accessible name', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('disabled={!outline?.length}')
    expect(viewer).toContain("{!outline?.length && (")
    expect(viewer).toContain("<span className=\"sr-only\"> · {t('这个 PDF 没有目录')}</span>")
  })

  it('the value select receives the focus an operation switch hands over', () => {
    const dialog = read('src/components/BatchEdit.tsx')
    expect(dialog).toContain('const selectRef = useRef<HTMLSelectElement>(null)')
    expect(dialog).toContain('const options = OPS.find((o) => o.key === op)?.options')
    expect(dialog).toContain('(options ? selectRef.current : ref.current)?.focus()')
    expect(dialog).toContain('<select ref={selectRef} aria-label={t(\'值\')}')
    expect(dialog).toContain('useDialogFocus(dialog, ref)')
  })

  it('dialog actions wrap on a narrow window', () => {
    const overlays = read('src/styles/overlays.css')
    expect(overlays.slice(overlays.indexOf('.modal-acts {'), overlays.indexOf('.modal-acts {') + 600))
      .toContain('flex-wrap: wrap')
  })

  it('the search tooltip names the same field the details panel edits', () => {
    const keys = new Set(translatedKeys())
    const key = '标题、作者、期刊、引用键、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记'
    expect(keys.has(key)).toBe(true)
    expect(read('src/lib/recentSearches.ts')).toContain(`t('${key}')`)
    expect(makeTranslator('en')(key)).toContain('citation key')
    expect(makeTranslator('zh')(key)).toContain('引用键')
  })
})
