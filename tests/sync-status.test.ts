/**
 * A finished pull used to be a Chinese sentence written in the main process
 * and printed verbatim. These cases hold the structured answer, its English
 * wording, the retirement rule, and the wiring that keeps the raw sentence
 * off the screen.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { syncDetailLine, syncIdleDelayMs, syncLine } from '../src/lib/syncLine'
import { SYNC_DONE_VISIBLE_MS } from '../src/lib/timing'
import type { SyncStatus, SyncSummary } from '../shared/types'

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const keys = new Set(translatedKeys())

const status = (phase: SyncStatus['phase'], extra: Partial<SyncStatus> = {}): SyncStatus => ({
  phase, done: 0, total: 0, ...extra
})

const summary: SyncSummary = {
  kind: 'full', docs: 5691, folders: 42, pdfMatched: 4120, pdfTotal: 5691, trash: 7
}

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

describe('syncLine: one wording for every phase', () => {
  it('says nothing when there is nothing to say', () => {
    expect(syncLine(null)).toBeNull()
    expect(syncLine(undefined)).toBeNull()
    expect(syncLine(status('idle'))).toBeNull()
    // A failed pull has its own actionable banner; a quiet start-up pull
    // must not leave the raw error on the status row.
    expect(syncLine(status('error', { message: '401' }))).toBeNull()
  })

  it('turns each in-progress phase into a dictionary key', () => {
    const phases: SyncStatus['phase'][] = ['folders', 'documents', 'files', 'pdf']
    for (const phase of phases) {
      const line = syncLine(status(phase))!
      expect(line, phase).not.toBeNull()
      expect(keys.has(line.key), line.key).toBe(true)
      expect(en(line.key, line.vars)).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('counts the papers as the pull goes, without touching the message', () => {
    expect(syncLine(status('documents', { done: 120, message: '拉取改动' }))).toEqual({
      key: '已拉取 {n} 条文献…', vars: { n: 120 }
    })
    expect(zh('已拉取 {n} 条文献…', { n: 120 })).toBe('已拉取 120 条文献…')
  })

  it('reproduces the exact Chinese summary the smoke run looks for', () => {
    const line = syncLine(status('done', { summary, message: '同步完成：…' }))!
    expect(zh(line.key, line.vars)).toBe(
      '同步完成：5691 条文献，42 个文件夹，本地 PDF 匹配 4120/5691，回收站对账 7 条'
    )
    expect(zh(line.key, line.vars)).toMatch(/^同步完成/)
    const incremental = syncLine(status('done', {
      summary: { kind: 'incremental', changed: 3, docs: 5691, folders: 42, trash: 7 }
    }))!
    expect(zh(incremental.key, incremental.vars)).toMatch(/^增量同步/)
    expect(zh(incremental.key, incremental.vars)).toContain('共 5691 条文献')
  })

  it('answers all three kinds of finished pull without the raw message', () => {
    const cases: [SyncSummary, string][] = [
      [summary, 'Sync complete'],
      [{ kind: 'incremental', changed: 3, docs: 5691, folders: 42, trash: 7 }, 'Incremental sync'],
      [{ kind: 'demo', docs: 12, folders: 2, trash: 0 }, 'Demo mode']
    ]
    for (const [s, prefix] of cases) {
      const line = syncLine(status('done', { summary: s, message: 'ENOENT' }))!
      expect(line.key).not.toContain('ENOENT')
      expect(keys.has(line.key), line.key).toBe(true)
      expect(en(line.key, line.vars).startsWith(prefix), line.key).toBe(true)
      expect(en(line.key, line.vars)).not.toMatch(/[\u4e00-\u9fff]/)
    }
    // A done push without structured counts (a status from an older main
    // process) still gets a short answer, never a raw sentence.
    expect(syncLine(status('done', { message: '同步完成：anything' }))).toEqual({
      key: '同步完成'
    })
  })

  it('only the finished answer retires on its own', () => {
    expect(syncIdleDelayMs('done')).toBe(SYNC_DONE_VISIBLE_MS)
    expect(SYNC_DONE_VISIBLE_MS).toBeGreaterThan(0)
    for (const phase of ['idle', 'folders', 'documents', 'files', 'pdf', 'error'] as
      SyncStatus['phase'][]) {
      expect(syncIdleDelayMs(phase), phase).toBeNull()
    }
    expect(syncIdleDelayMs(undefined)).toBeNull()
  })
})

describe('syncDetailLine: the hover answer is translated too', () => {
  it('maps every main-process stage label to a dictionary key', () => {
    const stages = [
      ['拉取文件夹', 'Reading folders…'],
      ['核对回收站', 'Checking the online trash…'],
      ['拉取改动', 'Fetching changes since the last sync…'],
      ['拉取文献', 'Fetching the whole library…'],
      ['核对 PDF 挂载', 'Checking which papers have online PDFs…'],
      ['匹配本地 PDF', 'Matching files in the local PDF folder…']
    ] as const
    for (const [message, english] of stages) {
      const detail = syncDetailLine(status('documents', { done: 12, message }))!
      expect(keys.has(detail.key), detail.key).toBe(true)
      expect(en(detail.key, detail.vars), detail.key).toBe(english)
      expect(en(detail.key, detail.vars)).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('never repeats the visible line, prints a raw error, or invents a tooltip', () => {
    expect(syncDetailLine(null)).toBeNull()
    expect(syncDetailLine(status('done', { summary, message: '同步完成：…' }))).toBeNull()
    expect(syncDetailLine(status('error', { message: '401' }))).toBeNull()
    expect(syncDetailLine(status('documents', { message: 'ENOENT' }))).toBeNull()
    expect(syncDetailLine(status('folders', { message: '拉取文件夹' }))).toBeNull()
    expect(syncLine(status('folders'))).toEqual({ key: '正在读取文件夹…' })
    expect(syncDetailLine(status('documents', { message: '拉取文件夹' })))
      .toEqual({ key: '正在读取文件夹…' })
  })
})

describe('the translated hover label needs no document-wide listener', () => {
  it('the status row sets one CSS custom property and no pointerover handler', () => {
    const bar = read('src/components/StatusBar.tsx')
    expect(bar).toContain('syncDetailLine(status)')
    expect(bar).toContain("root.style.setProperty('--own-label'")
    expect(bar).toContain('t(syncNote.key, syncNote.vars)')
    expect(bar).not.toContain('pointerover')
    // The row does own two listeners now, but only for `online` / `offline`:
    // the document-wide capturing hover listener this rule forbids is still
    // absent.
    expect(bar).not.toContain('document.addEventListener')
    expect((bar.match(/addEventListener\(/g) ?? [])).toHaveLength(2)
    expect(bar).not.toContain('data-own-label')
    expect(bar).not.toContain('status?.message')
  })

  it('the CSS reads the inherited label instead of an attribute on each link', () => {
    const css = read('src/styles/tree-actions.css')
    expect(css).toContain('content: var(--own-label')
    expect(css).not.toContain('attr(data-own-label)')
  })
})

describe('the structured answer is wired end to end', () => {
  it('main sends counts, not only a sentence', () => {
    expect(read('shared/types.ts')).toContain('export interface SyncSummary')
    expect(read('shared/types.ts')).toContain('summary?: SyncSummary')
    expect(read('electron/main/library.ts')).toContain('summary: {')
    expect(read('electron/main/library.ts')).toContain("kind: since ? 'incremental' : 'full'")
    expect(read('electron/main/ipc/library.ts')).toContain("kind: 'demo'")
  })

  it('the status row translates the answer and keeps details in a tooltip', () => {
    const bar = read('src/components/StatusBar.tsx')
    expect(bar).toContain("from '../lib/syncLine'")
    expect(bar).toContain('syncLine(status)')
    expect(bar).toContain('t(sync.key, sync.vars)')
    expect(bar).toContain('title={syncDetail ?? undefined}')
    expect(bar).not.toContain("status?.message ?? ''")
  })

  it('the hook retires the answer and clears its timer', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('syncIdleDelayMs')
    expect(hook).toContain('syncIdleTimer.current')
    expect(hook).toContain('offSync()')
    expect(hook).toContain("shown?.phase === 'done' ? null : shown")
  })

  it('the status row keeps its no-ellipsis rule', () => {
    expect(read('src/styles/statusbar.css')).toContain('.status-line.sync')
    expect(read('src/styles/statusbar.css')).toContain('overflow-wrap: anywhere')
  })
})
