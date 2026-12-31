/**
 * The sending half of two long-run ceilings, and the last error and status
 * surfaces that had no way out or no accessible name.
 *
 * `useLibrary` and `useFullText` already cap the state writes a progress
 * beat is allowed to cause, but the beat still crossed the process boundary
 * once per API page and once every 300 ms. The main process now asks the
 * same predicates before sending; `refs:progress` deliberately keeps every
 * beat because the renderer's stall heartbeat reads each one. A rejected
 * background build also gets an idle answer so the bar can retire.
 *
 * The rest are small, reader-visible gaps: a merge fault with only an
 * ignore button, a clipped failure line that a screen reader hears in half,
 * a presentational empty state with no announcement, an import checkbox
 * whose name hides the metadata deciding the tick, an update button whose
 * tooltip promises something its state does not, and a ceiling sentence
 * advising a filter that two panes do not have.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createProgressSender } from '../shared/progressSender'
import { SYNC_STATUS_COUNT_STEP, syncStatusShouldPublish } from '../src/lib/syncStatusPush'
import {
  FT_PROGRESS_STEPS,
  ftProgressShouldPublish
} from '../src/lib/ftProgressPush'
import { resultCapNeutralLine } from '../src/lib/resultCap'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { FtStatus, SyncStatus } from '../shared/types'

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

const zh = makeTranslator('zh')
const en = makeTranslator('en')

const syncStatus = (phase: SyncStatus['phase'], done: number, message = '正在拉取文献…'): SyncStatus =>
  ({ phase, done, total: 0, message })

const ftStatus = (building: boolean, done: number, total = 1000): FtStatus =>
  ({ building, done, total, indexed: done, bytes: done * 100, pages: 0,
    skippedTotal: 0, voidedPages: 0, skipped: [], current: '', reader: null })

describe('the sending end uses the receiving end rule', () => {
  it('a sender answers one beat at a time and remembers only what it sent', () => {
    const seen: number[] = []
    const sender = createProgressSender<number>((before, after) =>
      before === null || after - before >= 10)
    for (const n of [1, 5, 11, 12, 22, 23, 40]) {
      if (sender.shouldSend(n)) seen.push(n)
    }
    expect(seen).toEqual([1, 11, 22, 40])
    sender.reset()
    expect(sender.shouldSend(1)).toBe(true)
    sender.accept(100)
    expect(sender.shouldSend(101)).toBe(false)
    expect(sender.shouldSend(111)).toBe(true)
  })

  it('a sync count ceiling drops the pages the hook would have dropped', () => {
    const sender = createProgressSender(syncStatusShouldPublish)
    let sent = 0
    for (let page = 1; page <= 57; page++) {
      if (sender.shouldSend(syncStatus('documents', page * 100))) sent++
    }
    // 57 pages of 100 papers: the first beat, then one per 500.
    expect(SYNC_STATUS_COUNT_STEP).toBe(500)
    expect(sent).toBeLessThanOrEqual(13)
    expect(sent).toBeGreaterThanOrEqual(11)
    // The terminal answers are never quantised away.
    expect(sender.shouldSend(syncStatus('done', 5700, ''))).toBe(true)
    expect(sender.shouldSend(syncStatus('error', 5700, ''))).toBe(true)
  })

  it('a full-text build stops sending three beats a second', () => {
    const sender = createProgressSender(ftProgressShouldPublish)
    let sent = 0
    // A build does not beat past its own total; 1000 papers, 1200 time beats
    // would say the index kept reading papers that do not exist.
    for (let beat = 1; beat <= 1000; beat++) {
      if (sender.shouldSend(ftStatus(true, beat))) sent++
    }
    expect(FT_PROGRESS_STEPS).toBe(20)
    expect(sent).toBeLessThanOrEqual(FT_PROGRESS_STEPS + 2)
    // The idle answer that retires the bar always lands, even after 1000 beats.
    expect(sender.shouldSend(ftStatus(false, 1000))).toBe(true)
  })

  it('a changed answer beats the count ceiling', () => {
    const sender = createProgressSender(ftProgressShouldPublish)
    expect(sender.shouldSend(ftStatus(true, 1))).toBe(true)
    expect(sender.shouldSend(ftStatus(true, 2, 2000))).toBe(true)
    const withReader = { ...ftStatus(true, 3), reader: 'worker missing' }
    expect(sender.shouldSend(withReader)).toBe(true)
  })

  it('the two main-process channels are wired and refs keeps every beat', () => {
    const window = read('electron/main/window.ts')
    expect(window).toContain("import { createProgressSender } from '../../shared/progressSender'")
    expect(window).toContain('const syncStatusSender = createProgressSender(syncStatusShouldPublish)')
    expect(window).toContain('if (!syncStatusSender.shouldSend(s)) return')
    expect(window).toContain('syncStatusSender.reset()')
    // The named safe-send line is the guard other rounds assert on.
    expect(window).toContain("safeSend(() => win?.webContents.send('sync:status', s)")

    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain('const ftProgressSender = createProgressSender(ftProgressShouldPublish)')
    expect(ftops).toContain('if (!ftProgressSender.shouldSend(s)) return')
    expect(ftops).toContain("safeSend(() => getWin()?.webContents.send('ft:progress', s)")
    expect(ftops).toContain('ftProgressSender.reset()')
    expect(ftops).toContain('const answer = ftAddedAnswer(await statusAnswerAsync(current), localPdfTotal(current), wasVoid)')
    expect(ftops).toContain('ftProgressSender.accept(answer.publish)')
    expect(ftops).toContain("console.error('[ft] build failed', String(e))")
    expect(ftops).toContain('sendFtProgress(await ftStatusAnswerAsync())')
    expect(ftops).toContain("getWin()?.webContents.send('ft:progress', answer.publish)")
    // The status is computed once and the very same object is both sent and
    // accepted as the sender's baseline.
    expect((ftops.match(/statusAnswerAsync\(current\)/g) ?? [])).toHaveLength(1)

    // The references heartbeat still needs the beats a sender would drop.
    const refs = read('electron/main/ipc/refs.ts')
    expect(refs).toContain("safeSend(() => getWin()?.webContents.send('refs:progress', p))")
    expect(refs).not.toContain('createProgressSender')
    expect(read('src/lib/hooks/useReferenceSearch.ts')).toContain('refsBeatRef.current?.()')
  })
})

describe('a merge fault offers the same merge again', () => {
  it('the fault remembers a retry path and the banner offers it', () => {
    const dupes = read('src/components/DupesView.tsx')
    expect(dupes).toContain('retry?: () => void')
    expect(dupes).toContain('const attemptMerge = async (g: DupeGroup, keeper: Doc) =>')
    expect(dupes).toContain('retry: () => { void attemptMerge(g, keeper).catch((err) => ignoreFailure(FAILURE.mergeAnswerTail, err)) }')
    expect(dupes).toContain('onClick={mergeError.retry}')
    expect(dupes).toContain("t('重试')")
    expect(dupes).toContain('onClick={() => { void attemptMerge(g, keeper).catch((e) => ignoreFailure(FAILURE.mergeAnswerTail, e)) }}')
    expect(dupes).toContain('if (!alive.current) return')
    expect(dupes).toContain('if (alive.current) setBusy(null)')
    // The original fault surface and its dismiss path stay intact.
    expect(dupes).toContain('<div className="refs-error" role="alert" title={mergeError.detail}>')
    expect(dupes).toContain('{labels.errorIgnore}')
  })
})

describe('the last clipped, silent and misleading status lines', () => {
  it('a details failure is assertive and carries its whole sentence', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("role={msg.kind === 'err' ? 'alert' : 'status'}")
    expect(panel).toContain("aria-describedby={msg.kind === 'err' ? noteId : undefined}")
    expect(panel).toContain('<span className="sr-only" id={noteId}>')
    expect(panel).toContain("title={msg.text}")
  })

  it('the tree empty state keeps its tree role and gains a live line', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('className="empty" role="presentation"')
    expect(tree).toContain('<span className="sr-only" role="status">')
    expect((tree.match(/role="presentation"/g) ?? [])).toHaveLength(4)
  })

  it('the import checkbox describes the row that decides its tick', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('aria-describedby={detailsId}')
    expect(view).toContain('<span className="sr-only" id={detailsId}>')
    expect(view).toContain('aria-label={entryLabel}')
    expect(view).toContain('filter(Boolean).join(')
  })

  it('a disabled update button names why it cannot be pressed', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('menuDisabledHint, menuItemTitle')
    expect(settings).toContain("menuDisabledHint(t, 'updateBusy')")
    expect(settings).toContain('updAction.disabled')
  })

  it('a pane with no filter gets the neutral ceiling sentence', () => {
    expect(resultCapNeutralLine(zh)).toBe('一次最多显示 512 条')
    expect(resultCapNeutralLine(en)).toBe('Showing up to 512 entries at once')
    expect(new Set(translatedKeys()).has('一次最多显示 {n} 条')).toBe(true)
    const hint = read('src/components/ResultCapHint.tsx')
    expect(hint).toContain("advice?: 'filter' | 'none'")
    expect(hint).toContain("advice === 'none' ? resultCapNeutralLine(t) : resultCapLine(t)")
    expect(hint).toContain('resultCapLine(t)')
    expect(read('src/components/PdfViewer.tsx')).toContain('advice="none"')
    expect(read('src/components/ImportView.tsx')).toContain('advice="none"')
  })

  it('the bin gives the reader the two values most often copied', () => {
    const panel = read('src/components/TrashedDocPanel.tsx')
    expect(panel).toContain('label="把这篇文献的标题复制到剪贴板"')
    expect(panel).toContain('label="把这篇文献的摘要复制到剪贴板"')
    expect(panel).toContain('<div className="trash-doc-title">')
    expect(panel).toContain('<div className="trash-doc-abs">')
    const keys = new Set(translatedKeys())
    expect(keys.has('把这篇文献的标题复制到剪贴板')).toBe(true)
    expect(keys.has('把这篇文献的摘要复制到剪贴板')).toBe(true)
  })
})
