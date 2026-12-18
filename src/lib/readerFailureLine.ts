import { isReaderFailure } from '../../shared/fulltextRules'

/**
 * One honest sentence for a PDF reader that would not start.
 *
 * `fulltext.ts` puts the first pdf.js worker-level message into
 * `FtStatus.reader` when a build wrote nothing at all. That string is an
 * English exception from a library, not a sentence in the interface
 * language: the full-text pane used to render it verbatim in a monospaced
 * chip, so a Chinese reader met `Setting up fake worker failed` in the
 * middle of otherwise translated copy, and the pane offered no button at
 * all next to advice that said to reinstall or upgrade.
 *
 * The rule below keeps the diagnostic value and drops the jargon from the
 * visible line: the raw text stays available as a `title` for whoever needs
 * to report the install problem, while the sentence the reader actually
 * reads is a dictionary key and is classified by the same rule the main
 * process uses to decide that every document failed identically.
 *
 * Pure: no React, no IPC, no clock.
 */

export type ReaderFailureKind = 'worker' | 'unknown'

/** Dictionary keys, not finished sentences: the pane translates them. */
export const READER_WORKER_LINE =
  '这个安装缺少读取 PDF 正文所需的组件，每一篇都会以同样的方式失败，和 PDF 文件本身无关。'
export const READER_UNKNOWN_LINE =
  '读取 PDF 正文的组件没能正常启动，每一篇都会以同样的方式失败，和 PDF 文件本身无关。'

export interface ReaderFailureLine {
  /** The visible, localized conclusion. */
  key: string
  /** The verbatim pdf.js message, only for `title` and logs. */
  detail: string | null
}

/** `isReaderFailure` is the main process' own classification of the same
 *  string, so the pane cannot disagree with the index about what happened. */
export function readerFailureKind(raw: string | null | undefined): ReaderFailureKind {
  const text = typeof raw === 'string' ? raw.trim() : ''
  return text && isReaderFailure(text) ? 'worker' : 'unknown'
}

export function readerFailureLine(raw: string | null | undefined): ReaderFailureLine {
  return {
    key: readerFailureKind(raw) === 'worker' ? READER_WORKER_LINE : READER_UNKNOWN_LINE,
    detail: typeof raw === 'string' && raw.trim() ? raw.trim() : null
  }
}
