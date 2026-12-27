import type { SyncStatus, SyncSummary } from '../../shared/types'
import { SYNC_DONE_VISIBLE_MS } from './timing'

/**
 * The one place that turns a pushed sync status into the line the reader sees.
 *
 * Before this, `StatusBar` printed `status.message` verbatim. That string is
 * written in the main process, so English mode showed a Chinese sentence for
 * every phase and a failed pull could put a raw `401` onto the one row that
 * is always mounted. It also meant the final "同步完成：…" stayed on screen
 * for the rest of the session, long after it had been read.
 *
 * The answer here is a dictionary key plus its variables, exactly like
 * `updateLine` does for the updater. The counts come from `SyncSummary`, which
 * main sends as data; the `message` sentence is still produced for the smoke
 * run and logs, but the interface never prints it. Chinese mode returns the
 * key verbatim, so the Chinese DOM (and the smoke run's prefix check) is
 * unchanged for a finished pull.
 */

export interface SyncLine {
  key: string
  vars?: Record<string, string | number>
}

/** Prose for the stages that are not finished and have no counts to report. */
const PHASE_LINE: Record<SyncStatus['phase'], string | null> = {
  idle: null,
  folders: '正在读取文件夹…',
  documents: null, // answered from `done`, see below
  files: '正在核对 PDF 挂载…',
  pdf: '正在匹配本地 PDF…',
  done: null, // answered from `summary`, see below
  // A failed pull has its own actionable banner; the quiet start-up pull
  // must not leave a raw error on the status row.
  error: null
}

/** Counts as variables, never as a sentence built in the renderer. */
function doneLine(s: SyncSummary): SyncLine {
  switch (s.kind) {
    case 'incremental':
      return {
        key: '增量同步：改动 {changed} 条，回收站对账 {trash} 条，共 {docs} 条文献',
        vars: {
          changed: s.changed ?? 0,
          trash: s.trash,
          docs: s.docs
        }
      }
    case 'full':
      return {
        key: '同步完成：{docs} 条文献，{folders} 个文件夹，本地 PDF 匹配 {matched}/{total}，回收站对账 {trash} 条',
        vars: {
          docs: s.docs,
          folders: s.folders,
          matched: s.pdfMatched ?? 0,
          total: s.pdfTotal ?? 0,
          trash: s.trash
        }
      }
    case 'demo':
      return { key: '演示模式' }
  }
}

/**
 * The extra sentence offered on a hover, one dictionary key per main-process
 * stage label.
 *
 * `status.message` is a Chinese sentence written in the main process for the
 * smoke run and the log. It used to be handed straight to `title`, which is
 * why an English interface still answered "what is the sync doing?" in
 * Chinese, and why a raw `401` could reach the tooltip. The status already
 * carries `phase`, `done` and `summary`, so the interface can say the same
 * thing properly; an unrecognised sentence is simply not a tooltip.
 */
const DETAIL_BY_MESSAGE: Record<string, string> = {
  '拉取文件夹': '正在读取文件夹…',
  '核对回收站': '正在核对云端回收站…',
  '拉取改动': '正在拉取上次同步以来的改动…',
  '拉取文献': '正在拉取全部文献…',
  '核对 PDF 挂载': '正在核对哪些文献带有云端 PDF…',
  '匹配本地 PDF': '正在匹配本地 PDF 目录里的文件…'
}

/** The hover answer, or null when it would only repeat the visible line. */
export function syncDetailLine(status: SyncStatus | null | undefined): SyncLine | null {
  if (!status) return null
  // A finished pull already prints every count on the row, and a failed one
  // has its own actionable banner. Neither needs a second copy in a tooltip.
  if (status.phase === 'done' || status.phase === 'error' || status.phase === 'idle') return null
  const key = status.message ? DETAIL_BY_MESSAGE[status.message] : undefined
  if (!key) return null
  return syncLine(status)?.key === key ? null : { key }
}

/** The sentence a live region may announce once per stage.
 *
 *  The `documents` stage pushes `done` once per fetched document, so its
 *  counted line is a visual counter, not a status announcement. Everything
 *  else is a phase sentence or the final summary and is announced as shown.
 */
export function syncSpokenLine(status: SyncStatus | null | undefined): SyncLine | null {
  if (status?.phase === 'documents') return { key: '正在拉取文献…' }
  return syncLine(status)
}

/** The line to show, or null when this phase has nothing to say. */
export function syncLine(status: SyncStatus | null | undefined): SyncLine | null {
  if (!status) return null
  if (status.phase === 'done') {
    return status.summary ? doneLine(status.summary) : { key: '同步完成' }
  }
  if (status.phase === 'documents') {
    return status.done > 0
      ? { key: '已拉取 {n} 条文献…', vars: { n: status.done } }
      : { key: '正在拉取文献…' }
  }
  const key = PHASE_LINE[status.phase]
  return key ? { key } : null
}

/**
 * Which sync lines retire on their own. The final answer has been read once
 * it has sat there for a few seconds; the in-progress lines must not be timed
 * out by anything except the next push. Named so the renderer's timer and the
 * rule behind it can be tested apart.
 */
export function syncIdleDelayMs(phase: SyncStatus['phase'] | undefined): number | null {
  return phase === 'done' ? SYNC_DONE_VISIBLE_MS : null
}
