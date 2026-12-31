import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useEffect, useRef, useState } from 'react'
import { DEFAULT_PDF_TEMPLATE } from '../../../shared/types'
import { runBoundCancel } from '../boundedLocalRead'
import { createPressClaim } from '../pressClaim'
import {
  BATCH_CLEAN_MESSAGE_VISIBLE_MS, IPC_STATUS_TIMEOUT_MS, RENAME_RESULT_MESSAGE_VISIBLE_MS
} from '../timing'
import { createExportRunLife } from '../exportRunLife'
import { friendlyError } from '../actionFailure'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { createRunProgressPublisher } from '../runProgressPush'
import { renameBudgetMs, type RenameProgress } from '../../../shared/renamePlan'
import { writeConfig } from '../configWrite'
import type { useConfig } from './useConfig'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'

export function usePdfRename(
  { nameTemplate, setNameTemplate }: ReturnType<typeof useConfig>,
  { setErr, translator, setAsk, actionGuard, askConfirm }: ReturnType<typeof useWindowSession>,
  { lib, refreshLibraryFromCache }: ReturnType<typeof useLibrary>,
  { flashBatch }: ReturnType<typeof useBatchFeedback>
) {
  const [renameRun, setRenameRun] = useState<RenameProgress | null>(null)
  const [renameStopping, setRenameStopping] = useState(false)

  const renameLife = useRef(createExportRunLife())
  /** The rename cancel's own synchronous claim, separate from the run life
   *  that scopes its answers. */
  const renameStopClaim = useRef(createPressClaim())
  /** The main process caps a rename pass at 64 pushes, but every one of
   *  them still rendered the whole window for a number on the bar. */
  const renameProgress = useRef(createRunProgressPublisher())
  useEffect(() => {
    renameLife.current.revive()
    return () => renameLife.current.dispose()
  }, [])
  const cancelRename = async () => {
    if (renameStopping) return
    if (!renameStopClaim.current.claim()) return
    if (!renameLife.current.mayReport()) return
    setRenameStopping(true)
    try {
      // The cancel only raises a local stop flag; the neutral ceiling keeps
      // a lost channel from being reported as a network failure.
      await raceWithTimeout(
        window.api.cancelRenamePdfs(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      )
    } catch (e) {
      if (renameLife.current.mayReport()) {
        setErr(friendlyError(e, translator('停止改名失败'), translator))
      }
    } finally {
      // Gate first: `mayReport()` answers for the tree's visible line, not
      // for the run's claim.
      renameStopClaim.current.release()
      if (renameLife.current.mayReport()) setRenameStopping(false)
    }
  }

  const renameStep = async (
    template: string,
    apply: boolean
  ): Promise<Awaited<ReturnType<typeof window.api.renamePdfs>> | null> => {
    const phase: RenameProgress['phase'] = apply ? 'rename' : 'check'
    if (!renameLife.current.mayReport()) return null
    const budgetMs = renameBudgetMs(lib?.docs?.length ?? 0, apply ? 2 : 1)
    setRenameStopping(false)
    setRenameRun({ phase, done: 0, total: 0 })
    renameProgress.current.reset()
    renameProgress.current.accept({ done: 0, total: 0 })
    const off = window.api.onRenameProgress((p) => {
      if (renameProgress.current.shouldPublish(p)) setRenameRun(p)
    })
    // A tree that went away between the confirmation and this line must not
    // start the pass; `install` removes the subscription it was just handed.
    if (!renameLife.current.install(off)) return null
    try {
      return await raceWithTimeout(
        window.api.renamePdfs(template, apply), budgetMs,
        () => unresponsiveIpcError(budgetMs)
      )
    } catch (e) {
      if (renameLife.current.mayReport()) {
        setErr(friendlyError(e, translator(apply ? '重命名本地 PDF' : '检查 PDF 文件名'), translator))
      }
      void runBoundCancel(() => window.api.cancelRenamePdfs(), (e) =>
        ignoreFailure(FAILURE.renameStopAfterTimeout, e)
      )
      return null
    } finally {
      renameLife.current.retire(off)
      if (renameLife.current.mayReport()) {
        setRenameRun(null)
        setRenameStopping(false)
      }
    }
  }
  const askNameTemplate = () => {
    setAsk({
      title: 'PDF 文件名模板（可用 {title} {year} {authors} {journal} {key} {type} {doi}）',
      initial: nameTemplate,
      onOk: async (v) => {
        setAsk(null)
        const next = v.trim() || DEFAULT_PDF_TEMPLATE
        setNameTemplate(next)
        void writeConfig({ pdfNameTemplate: next })
        const outcome: { plan: Awaited<ReturnType<typeof window.api.renamePdfs>> | null } = { plan: null }
        const planned = await actionGuard.run('检查 PDF 文件名', async () => {
          outcome.plan = await renameStep(next, false)
        })
        const preview = outcome.plan
        // An oversized template is refused before a single file is read. Say
        // so instead of letting an empty preview read as "nothing to rename".
        if (planned && preview?.error) {
          setErr(translator('PDF 文件名模板太长，请缩短后重试'))
          return
        }
        // A stopped or failed check has no plan to confirm. The bar already
        // said the check was stopped, so a short line closes that story.
        if (planned && preview?.stopped) {
          flashBatch(translator('已停止检查文件名'), BATCH_CLEAN_MESSAGE_VISIBLE_MS)
        }
        if (!planned || !preview || preview.stopped || !preview.total) return
        const go = await askConfirm({
          title: '按新模板要改名 {n} 个本地 PDF',
          vars: {
            n: preview.total,
            // The sample names are reader data: they travel as one value so
            // the sentence around them stays a dictionary key.
            sample:
              preview.sample.join('\n') +
              (preview.total > preview.sample.length
                ? '\n' + translator('…还有 {n} 个', { n: preview.total - preview.sample.length })
                : '')
          },
          body: '{sample}\n\n同名的会跳过，不会覆盖。',
          ok: '改名'
        })
        if (!go) return
        void actionGuard.run('重命名本地 PDF', async () => {
          const r = await renameStep(next, true)
          if (!r) return
          await refreshLibraryFromCache()
          if (r.renamed || r.stopped) {
            flashBatch(
              r.stopped
                ? translator('已停止，重命名了 {n} 个文件', { n: r.renamed })
                : translator('已重命名 {n} 个文件{extra}', {
                  n: r.renamed,
                  extra: r.skipped ? translator('，跳过 {m} 个', { m: r.skipped }) : ''
                }),
              RENAME_RESULT_MESSAGE_VISIBLE_MS
            )
          }
        })
      }
    })
  }

  return { renameRun, renameStopping, cancelRename, askNameTemplate }
}
