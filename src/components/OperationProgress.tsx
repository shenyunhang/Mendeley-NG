
import type { useOverlayStack } from '../lib/hooks/useOverlayStack'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useBatchFeedback } from '../lib/hooks/useBatchFeedback'
import type { usePdfDownloads } from '../lib/hooks/usePdfDownloads'
import type { useCitationRefresh } from '../lib/hooks/useCitationRefresh'
import type { useLibraryImport } from '../lib/hooks/useLibraryImport'
import type { usePdfRename } from '../lib/hooks/usePdfRename'
import type { useLibraryExport } from '../lib/hooks/useLibraryExport'

type Props = {
  overlays: ReturnType<typeof useOverlayStack>
  session: ReturnType<typeof useWindowSession>
  feedback: ReturnType<typeof useBatchFeedback>
  downloads: ReturnType<typeof usePdfDownloads>
  citations: ReturnType<typeof useCitationRefresh>
  imports: ReturnType<typeof useLibraryImport>
  rename: ReturnType<typeof usePdfRename>
  exportActions: ReturnType<typeof useLibraryExport>
}

export function OperationProgress(props: Props) {
  const { setSetSec, setSettings } = props.overlays
  const { translator } = props.session
  const { batchStage, batchProgressLine, batchMsg } = props.feedback
  const { dlRun, dlStopping, dlStop, setDlStopping } = props.downloads
  const { citationRefreshRun, citationRefreshStopping, stopCitationRefresh } = props.citations
  const { importRun, importStop, setImportRun } = props.imports
  const { renameRun, renameStopping, cancelRename } = props.rename
  const { leaveRun, leaveStopping, cancelLeave } = props.exportActions

  return (
    <>
      {importRun && (
        <div className="batch-bar" aria-live="off">
          <span>
            {translator('正在导入 PDF {done} / {total}…', {
              done: importRun.done, total: importRun.total
            })}
          </span>
          <span className="grow" />
          <button
            className="mini-btn"
            disabled={importRun.stopping}
            aria-busy={importRun.stopping || undefined}
            title={translator('停下这次导入，已经导入的文献会留着')}
            onClick={() => {
              importStop.current = true
              setImportRun((r) => (r ? { ...r, stopping: true } : r))
            }}
          >
            {translator(importRun.stopping ? '正在停止…' : '停止')}
          </button>
        </div>
      )}
      {dlRun && (
        <div className="batch-bar" aria-live="off">
          <span>
            {translator('正在下载 PDF {done} / {total}…', {
              done: dlRun.done, total: dlRun.total
            })}
            {dlRun.quiet && ` · ${translator('启动时按设置自动补齐')}`}
          </span>
          <span className="grow" />
          {dlRun.quiet && (
            <button
              className="mini-btn"
              disabled={dlStopping}
              aria-busy={dlStopping || undefined}
              title={translator('停下这次下载，并打开控制它的设置')}
              onClick={() => {
                dlStop.current = true
                setDlStopping(true)
                setSetSec('同步')
                setSettings(true)
              }}
            >
              {translator(dlStopping ? '正在停止…' : '停止并去设置')}
            </button>
          )}
          <button
            className="danger mini-btn"
            disabled={dlStopping}
            aria-busy={dlStopping || undefined}
            title={translator('停下。已经下载下来的会留着')}
            onClick={() => {
              dlStop.current = true
              setDlStopping(true)
            }}
          >
            {translator(dlStopping ? '正在停止…' : '停止')}
          </button>
        </div>
      )}
      {renameRun && (
        <div className="batch-bar" aria-live="off">
          <span>
            {renameRun.total > 0
              ? translator(
                renameRun.phase === 'check'
                  ? '正在检查本地 PDF 文件名 {done} / {total}…'
                  : '正在按新模板改名本地 PDF {done} / {total}…',
                { done: renameRun.done, total: renameRun.total }
              )
              : translator(
                renameRun.phase === 'check'
                  ? '正在检查本地 PDF 文件名…'
                  : '正在按新模板改名本地 PDF…'
              )}
          </span>
          <span className="grow" />
          <button
            className="danger mini-btn"
            disabled={renameStopping}
            aria-busy={renameStopping || undefined}
            title={translator(
              renameRun.phase === 'check'
                ? '停下。这次只是检查，不会改动文件'
                : '停下。已经改名的文件会留着'
            )}
            onClick={() => void cancelRename()}
          >
            {renameStopping ? translator('正在停止…') : translator('停止')}
          </button>
        </div>
      )}
      {citationRefreshRun && (
        <div className="batch-bar" aria-live="off">
          <span>
            {citationRefreshRun.total > 0
              ? translator('正在补查被引次数 {done} / {total}…', {
                done: citationRefreshRun.done, total: citationRefreshRun.total
              })
              : translator('正在补查被引次数…')}
          </span>
          <span className="grow" />
          <button
            className="danger mini-btn"
            disabled={citationRefreshStopping}
            aria-busy={citationRefreshStopping || undefined}
            title={translator('停下。已经记录的数字会保留')}
            onClick={() => void stopCitationRefresh()}
          >
            {citationRefreshStopping ? translator('正在停止…') : translator('停止')}
          </button>
        </div>
      )}
      {leaveRun && (
        <div className="batch-bar" aria-live="off">
          <span>
            {translator('复制 PDF {done}/{total}…', {
              done: leaveRun.done, total: leaveRun.total
            })}
          </span>
          <span className="grow" />
          <button
            className="danger mini-btn"
            disabled={leaveStopping}
            aria-busy={leaveStopping || undefined}
            title={translator('停下。已经复制的 PDF 会留着')}
            onClick={() => void cancelLeave()}
          >
            {leaveStopping ? translator('正在停止…') : translator('停止')}
          </button>
        </div>
      )}
      {batchStage && (
        <span className="sr-only" role="status" aria-live="polite">{batchStage}</span>
      )}
      {batchProgressLine && (
        <div className="pdf-msg" aria-live="off" title={batchProgressLine}>{batchProgressLine}</div>
      )}
      {batchMsg && <div className="pdf-msg" role="status" title={batchMsg}>{batchMsg}</div>}
    </>
  )
}
