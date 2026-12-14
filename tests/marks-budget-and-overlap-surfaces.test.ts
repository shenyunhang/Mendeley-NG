import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  createStartupMarksBudget,
  STARTUP_MARKS_DEADLINE_MS,
  STARTUP_MARKS_DEADLINE_SUBJECT
} from '../shared/startupMarksBudget'
import { PAGED_COLLECT_TIMEOUT_MS } from '../shared/paged'
import { skipSubject } from '../src/lib/annotationSyncSkips'

/** Source guards are wiring evidence; CRLF checkouts must read identically. */
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8').replace(/\r\n/g, '\n')

describe('one clock for the whole quiet start-up marks pass', () => {
  it('matches the ceiling of a full manual pull', () => {
    expect(STARTUP_MARKS_DEADLINE_MS).toBe(PAGED_COLLECT_TIMEOUT_MS)
    expect(STARTUP_MARKS_DEADLINE_MS).toBe(180000)
    expect(skipSubject(`${STARTUP_MARKS_DEADLINE_SUBJECT}: 900 papers not started`))
      .toBe(STARTUP_MARKS_DEADLINE_SUBJECT)
  })

  it('claims every paper exactly once when the clock is not reached', () => {
    const budget = createStartupMarksBudget(5, { now: () => 0 })
    const claims: number[] = []
    for (;;) {
      const i = budget.claim()
      if (i === null) break
      claims.push(i)
      if (claims.length > 20) throw new Error('claim loop did not stop')
    }
    expect(claims).toEqual([0, 1, 2, 3, 4])
    expect(budget.claimed()).toBe(5)
    expect(budget.expired()).toBe(false)
  })

  it('stops claiming at the deadline and reports the unclaimed count', () => {
    let now = 1000
    const budget = createStartupMarksBudget(2000, {
      timeoutMs: 500,
      now: () => now
    })
    expect(budget.remainingMs()).toBe(500)
    for (let i = 0; i < 12; i++) expect(budget.claim()).toBe(i)
    now = 1000 + 500
    expect(budget.claim()).toBeNull()
    expect(budget.expired()).toBe(true)
    expect(budget.remainingMs()).toBe(0)
    expect(budget.claimed()).toBe(12)
    expect(2000 - budget.claimed()).toBe(1988)
  })

  it('an infinite budget is an explicit opt-out, not a zero-length pass', () => {
    for (const timeoutMs of [Infinity, 0]) {
      const budget = createStartupMarksBudget(3, { timeoutMs, now: () => 0 })
      expect([budget.claim(), budget.claim(), budget.claim(), budget.claim()])
        .toEqual([0, 1, 2, null])
      expect(budget.expired()).toBe(false)
      expect(budget.remainingMs()).toBe(Infinity)
    }
  })

  it('the handler claims from the budget and counts what it never started', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('createStartupMarksBudget(docIds.length)')
    expect(marks).toContain('const i = budget.claim()')
    expect(marks).toContain('const unclaimed = docIds.length - budget.claimed()')
    expect(marks).toContain('out.skippedTotal += unclaimed')
    expect(marks).toContain('STARTUP_MARKS_DEADLINE_SUBJECT')
    // The bounded sample keeps its cap; a deadline must not ship one line
    // per unstarted paper over IPC.
    expect(marks).toContain('out.skipped.length < MAX_MARKS_SKIPPED')
    // The smoke run counts these two writes in the handler region.
    const handler = marks.slice(
      marks.indexOf("ipcMain.handle('annotations:syncAtStart'"),
      marks.indexOf('export function registerLocalMarksIpc()')
    )
    expect((handler.match(/await queueAnnotationsTransform\(/g) ?? []).length).toBe(2)
    expect((handler.match(/'annotations:syncAtStart'/g) ?? []).length).toBe(1)
  })
})

describe('the last overlapping reads and one honest in-flight flag', () => {
  it('the reference build starts its two cold reads together', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('Promise.all([loadCacheAsync(), candidatesAsync()])')
    expect(src).not.toContain('list = await candidatesAsync()')
    expect(src).not.toContain('c = await loadCacheAsync()')
  })

  it('a restore and an import start their local IO before the cloud answer', () => {
    const src = read('electron/main/ipc/docs.ts')
    const restore = src.indexOf("ipcMain.handle('trash:restore'")
    const importPdf = src.indexOf("'doc:importPdf'")
    const restoreNet = src.indexOf('await c.restoreDocument(id)', restore)
    const importNet = src.indexOf('await c.createDocumentFromFile(name, buf)', importPdf)
    expect(restore).toBeGreaterThan(-1)
    expect(importPdf).toBeGreaterThan(restore)
    expect(src.indexOf('settledWork(readPdfNames(pdfDir))', restore)).toBeLessThan(restoreNet)
    expect(src.indexOf('takeSettled(await namesReady)', restore)).toBeGreaterThan(restoreNet)
    expect(src.indexOf('settledWork(fsp.mkdir(dir, { recursive: true }))', importPdf))
      .toBeLessThan(importNet)
    expect(src.indexOf('takeSettled(await dirReady)', importPdf)).toBeGreaterThan(importNet)
    // An early cloud failure must not abandon any of the three held promises:
    // the bin listing now holds its own readdir alongside restore and import.
    const bin = src.indexOf("ipcMain.handle('trash:list'")
    const binNet = src.indexOf('const docs = await c.listTrash()', bin)
    expect(bin).toBeGreaterThan(-1)
    expect(src.indexOf('settledWork(readPdfNames(cfg.pdfDir))', bin)).toBeLessThan(binNet)
    expect(src.indexOf('takeSettled(await namesReady)', bin)).toBeGreaterThan(binNet)
    expect((src.match(/settledWork\(/g) ?? []).length).toBe(3)
    expect((src.match(/takeSettled\(/g) ?? []).length).toBe(3)
  })

  it('the updater releases the download slot on the raw transfer, not the race', () => {
    const src = read('electron/main/updater.ts')
    const start = src.indexOf('function startDownload()')
    const block = src.slice(start, src.indexOf('/**', start))
    expect(block).toContain('const transfer = autoUpdater.downloadUpdate()')
    expect(block).toContain('settledWork(transfer)')
    expect(block).toContain('downloadInFlight = false')
    expect(block.indexOf('void held.then(')).toBeLessThan(block.indexOf('raceWithTimeout('))
    expect(block).not.toContain('.finally(')
  })
})
