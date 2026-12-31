import { useCallback, useState } from 'react'
import { clampFullTextPages, formatFullTextPageBudget } from '../../../shared/fullTextPages'
import type { Language } from '../../../shared/types'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from '../timing'
import { type CiteStyle } from '../cite'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { applyReattachAnswer } from '../reattachAnswer'
import { userDialogAnswer } from '../dialogAnswer'
import { writeConfig } from '../configWrite'
import type { useConfig } from './useConfig'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useSearchControls } from './useSearchControls'

export function useLibraryPreferences(
  { theme, setTheme, setLanguage, setPdfDir, ftPages, setFtPages, setCiteStyle }: ReturnType<typeof useConfig>,
  { actionGuard, translator, setErr, askConfirm }: ReturnType<typeof useWindowSession>,
  { sync: doSync, setLib }: ReturnType<typeof useLibrary>,
  { readFtStatus, setFtStat }: ReturnType<typeof useSearchControls>
) {
  const [reattachErrLine, setReattachErrLine] = useState<string | null>(null)
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    void writeConfig({ theme: next })
  }
  const followSystemTheme = () => {
    setTheme('system')
    void writeConfig({ theme: 'system' })
  }
  const changeLanguage = (next: Language) => {
    setLanguage(next)
    void writeConfig({ language: next })
  }

  /** Pick where PDFs live.  Changing it resyncs, because the whole point of
   *  the directory is which of the documents have a file on disk. */
  const pickDir = () => actionGuard.run('选择 PDF 目录', async () => {
    const p = await userDialogAnswer(window.api.pickPdfDir())
    if (!p) return
    setPdfDir(p)
    await doSync()
    const reattached = await raceWithTimeout(
      window.api.reattachPdfs(), IPC_LOCAL_WRITE_TIMEOUT_MS,
      () => unresponsiveIpcError(IPC_LOCAL_WRITE_TIMEOUT_MS)
    )
    if ('error' in reattached) {
      const line = translator('PDF 目录读不出来，本地 PDF 的对应关系保持原样。请检查目录权限或网络盘连接，再到设置里重选一次目录。')
      setReattachErrLine(line)
      setErr(line)
      return
    }
    setReattachErrLine(null)
    if (reattached.length) setLib((l) => {
      if (!l) return l
      const docs = applyReattachAnswer(l.docs, reattached)
      return docs === l.docs ? l : { ...l, docs }
    })
  })

  const changeFtPages = async (n: number) => {
    const next = clampFullTextPages(n)
    if (next === ftPages) return
    const go = await askConfirm({
      title: '把每篇索引页数改成 {pages}？',
      vars: { pages: formatFullTextPageBudget(next, translator('全部')) },
      body: '现有的全文索引会丢掉，要重新建一次才能搜到 PDF 正文。书目、笔记和标注不受影响。',
      ok: '改页数并重建',
      cancel: '先不改'
    })
    if (!go) return
    return actionGuard.run('修改全文检索页数', async () => {
      setFtPages(next)
      await writeConfig({ ftPages: next })
      // A status read failing must not turn an already-saved page budget into
      // an unhandled rejection; keep the last known status in that case.
      const stat = await readFtStatus({ outsideView: true })
      if (stat) setFtStat(stat)
    })
  }
  const selectCiteStyle = useCallback((s: CiteStyle) => {
    setCiteStyle(s)
    void writeConfig({ citeStyle: s })
  }, [setCiteStyle])

  return {
    reattachErrLine, setReattachErrLine, toggleTheme, followSystemTheme, changeLanguage,
    pickDir, changeFtPages, selectCiteStyle
  }
}
