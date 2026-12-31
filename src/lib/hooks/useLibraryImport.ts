import {
  isPdfImportFileName, limitPickedFilePaths, MAX_IMPORT_TEXT_ENTRIES, MAX_PICKED_FILES,
  MAX_PICKED_TOTAL_BYTES, pickedFileByteCap, pickedSizeVerdict, splitPickedImportFiles,
  type PickedImportPdf
} from '../../../shared/importFileRules'
import { parseAny, type Entry } from '../import'
import { useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { isImportPdfSizeAllowed, isImportPdfTooLargeError, MAX_IMPORT_PDF_BYTES } from '../../../shared/ipcInputCaps'
import { BATCH_PROGRESS_STEPS } from '../budgets'
import { readImportBytes } from '../boundedLocalRead'
import { IMPORT_FINISHED_MESSAGE_VISIBLE_MS, IPC_PDF_DOWNLOAD_TIMEOUT_MS } from '../timing'
import { extractIds } from '../pdfmeta'
import { describeActionFailure, failureDetail, friendlyError } from '../actionFailure'
import { runStoppableBatch } from '../stoppableBatch'
import {
  IMPORT_PDF_FLUSH_EVERY, IMPORT_PDF_LANES, formatFileNames, progressEvery,
  retryableImportPdfFiles, summarizeImportAnswers, type ImportPdfAnswer, type ImportPdfSource
} from '../importPdfBatch'
import { raceWithTimeout } from '../ipcTimeout'
import { userDialogAnswer } from '../dialogAnswer'
import { shouldPublishProgress } from '../../../shared/progressSteps'
import { useFlashMessage } from './useFlashMessage'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'

export function useLibraryImport(
  { translator, setErr, viewRef, setView }: ReturnType<typeof useWindowSession>,
  { setLib }: ReturnType<typeof useLibrary>
) {
  const [dropping, setDropping] = useState(false)

  const importing = useRef(false)

  const [importRun, setImportRun] = useState<{ done: number; total: number; stopping: boolean } | null>(null)
  /** Sources that did not import, kept for the one-press retry. */
  const [retryImport, setRetryImport] = useState<ImportPdfSource[] | null>(null)
  const importStop = useRef(false)
  const { message: importMsg, flash: flashImport } = useFlashMessage()

  const importPdfFiles = async (files: ImportPdfSource[]) => {
    if (importing.current) {
      flashImport(translator('上一次导入还没完成'), IMPORT_FINISHED_MESSAGE_VISIBLE_MS)
      return
    }
    importing.current = true
    importStop.current = false
    setRetryImport(null)
    try {
      const accepted: ImportPdfSource[] = []
      const skipped: string[] = []
      for (const f of files) {
        if (f.size !== undefined && !isImportPdfSizeAllowed(f.size)) skipped.push(f.name)
        else accepted.push(f)
      }
      setImportRun({ done: 0, total: accepted.length, stopping: false })
      let done = 0
      const every = progressEvery(accepted.length, BATCH_PROGRESS_STEPS)
      const pending: Doc[] = []
      const flush = () => {
        if (!pending.length) return
        const rows = pending.splice(0, pending.length)
        setLib((l) => (l ? { ...l, docs: [...l.docs, ...rows] } : l))
      }
      const { answers, attempted, stopped } = await runStoppableBatch(
        accepted,
        IMPORT_PDF_LANES,
        async (f): Promise<ImportPdfAnswer> => {
          try {
            const buf = await readImportBytes(f.readBytes)
            // The post-read boundary covers a file that changed size and
            // callers that cannot declare a size up front.
            if (!isImportPdfSizeAllowed(buf.byteLength)) return { name: f.name, tooLarge: true }
            const ids = await extractIds(buf)
            const doc = await raceWithTimeout(
              window.api.importPdf(f.name, buf, ids),
              IPC_PDF_DOWNLOAD_TIMEOUT_MS
            )
            pending.push(doc)
            if (pending.length >= IMPORT_PDF_FLUSH_EVERY) flush()
            return { name: f.name, doc }
          } catch (e) {
            console.warn('[mendeley-ng] importPdf:', f.name, failureDetail(e))
            if (isImportPdfTooLargeError(e)) return { name: f.name, tooLarge: true }
            return { name: f.name, error: e }
          } finally {
            done++
            if (shouldPublishProgress(done, accepted.length, every)) {
              setImportRun({ done, total: accepted.length, stopping: importStop.current })
            }
          }
        },
        () => importStop.current
      )
      // In-flight papers must land even when the reader pressed stop.
      flush()
      const { docs, failed, tooLarge, firstError } = summarizeImportAnswers(answers)
      const oversized = [...skipped, ...tooLarge]
      const ok = docs.length
      const parts: string[] = []
      if (oversized.length) {
        parts.push(translator('{n} 个 PDF 超过 {size} MB，已跳过：{names}。', {
          n: oversized.length,
          size: Math.round(MAX_IMPORT_PDF_BYTES / (1024 * 1024)),
          names: formatFileNames(oversized)
        }))
      }
      // The old line said 导入完成 even when every file failed, and the red
      // banner beside it said `Error: ...`. It also never said which files
      // failed, so a hundred-PDF drop offered no way to pick them out again.
      if (failed.length) {
        const names = formatFileNames(failed)
        const what = ok === 0
          ? translator('导入没有成功：{names}。请检查文件是否可以读取，然后重新拖入重试', { names })
          : translator('{ok} 篇导入成功，{failed} 篇失败：{names}。可以重新拖入失败的文件再试',
              { ok, failed: failed.length, names })
        parts.push(translator('{what}。{detail}', {
          what, detail: describeActionFailure(firstError, translator)
        }))
      }
      if (parts.length) setErr(parts.join(' '))
      const retry = retryableImportPdfFiles(accepted, answers, attempted)
      setRetryImport(retry.length ? retry : null)
      // A stop raised after the last file was claimed is not a truncated run:
      // do not tell the reader there are papers left to drag in again.
      const cutShort = stopped && attempted < accepted.length
      const finished = cutShort
        ? translator('已停止，导入了 {n} 篇，剩下的可以重新拖入', { n: ok })
        : ok === 1 && accepted.length === 1
          ? translator('导入完成')
          : ok > 0
            ? translator('已导入 {n} 篇', { n: ok })
            : null
      if (finished) flashImport(finished, IMPORT_FINISHED_MESSAGE_VISIBLE_MS)
    } catch (e) {
      console.warn('[mendeley-ng] importPdfFiles:', failureDetail(e))
      setErr(friendlyError(e, translator('导入 PDF 失败'), translator))
    } finally {
      importing.current = false
      importStop.current = false
      setImportRun(null)
    }
  }
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDropping(false)
    const files = Array.from(e.dataTransfer.files).filter((f) =>
      isPdfImportFileName(f.name)
    )
    if (!files.length) return
    const { overflow } = limitPickedFilePaths(files.map((f) => f.name))
    const kept = files.slice(0, MAX_PICKED_FILES)
    let used = 0
    const accepted: typeof files = []
    const overBudget: string[] = []
    for (const f of kept) {
      const verdict = pickedSizeVerdict(f.size, used, pickedFileByteCap(f.name), MAX_PICKED_TOTAL_BYTES)
      // An unknown size is not a refusal: the post-read `importPdfFiles`
      // guard still owns that boundary, same as in the picker.
      if (verdict === 'unknown-size' || verdict === 'ok') {
        accepted.push(f)
        if (verdict === 'ok') used += f.size
      } else overBudget.push(f.name)
    }
    const notices: string[] = []
    if (overBudget.length) {
      notices.push(translator('一次拖入的文件加起来太大，已跳过 {n} 个：{names}。请分批再拖一次。', {
        n: overBudget.length, names: formatFileNames(overBudget)
      }))
    }
    if (overflow) {
      notices.push(translator('一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。', {
        n: MAX_PICKED_FILES, m: overflow
      }))
    }
    if (notices.length) setErr(notices.join(' '))
    if (!accepted.length) return
    await importPdfFiles(
      accepted.map((f) => ({ name: f.name, size: f.size, readBytes: () => f.arrayBuffer() }))
    )
  }
  /** PDFs picked in the import dialog take exactly the dropped-file path.
   *  Their bytes are already in memory, so the thunk only hands them over. */
  const importPickedPdfs = (pdfs: PickedImportPdf[]) =>
    importPdfFiles(
      pdfs.map((f) => ({
        name: f.name,
        size: f.bytes.byteLength,
        readBytes: () => Promise.resolve(f.bytes)
      }))
    )

  const openImportFiles = async () => {
    const from = viewRef.current.read()
    try {
      const { files, skipped, overflow } = await userDialogAnswer(window.api.openRefFiles({
        all: translator('参考文献与 PDF'),
        pdf: translator('PDF'),
        references: translator('参考文献')
      }))
      const notices: string[] = []
      if (skipped.length) {
        const names = formatFileNames(skipped)
        notices.push(translator('有 {n} 个文件没能读取，已跳过：{names}。请确认文件还在原处、可以读取后重新选择。', {
          n: skipped.length, names
        }))
      }
      if (overflow) {
        notices.push(translator('一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。', {
          n: MAX_PICKED_FILES, m: overflow
        }))
      }
      if (notices.length) {
        if (!viewRef.current.still(from)) return
        setErr(notices.join(' '))
      }
      const { pdfs, bibliographies } = splitPickedImportFiles(files)
      if (pdfs.length) await importPickedPdfs(pdfs)
      if (!bibliographies.length) return
      if (!viewRef.current.still(from)) return
      const all: Entry[] = []
      for (const f of bibliographies) {
        const entries = parseAny(f.name, f.text ?? '')
        for (const entry of entries) {
          if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break
          all.push(entry)
        }
        if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break
      }
      setView({ kind: 'import', entries: all })
    } catch (e) {
      if (!viewRef.current.still(from)) return
      console.warn('[mendeley-ng] openRefFiles:', failureDetail(e))
      setErr(friendlyError(e, translator('选择导入文件失败'), translator))
    }
  }

  return {
    dropping, setDropping, importRun, setImportRun, retryImport, setRetryImport, importStop,
    importMsg, importPdfFiles, onDrop, importPickedPdfs, openImportFiles
  }
}
