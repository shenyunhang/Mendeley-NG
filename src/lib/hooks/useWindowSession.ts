import { setFailureSink, FAILURE } from '../../../shared/failures'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { makeTranslator } from '../i18n'
import { createViewGeneration } from '../viewGeneration'
import { type ManualSyncError } from '../offline'
import { failureDetail, friendlyError } from '../actionFailure'
import { createTokenAnswerScope } from '../tokenAnswer'
import { createSelectionScope } from '../selectionScope'
import { createConfirmQueue, type ConfirmRequest, type Queued as QueuedConfirm } from '../confirmQueue'
import { createActionGuard } from '../actionGuard'
import { setConfigWriteReporter } from '../configWrite'
import { LIBRARY, type View } from '../view'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'

// 窗口级反馈、对话框与视图身份。异步回执通过引用读取当前语言和选择。
export function useWindowSession(
  { language }: Pick<ReturnType<typeof useConfig>, 'language'>,
  { selId }: Pick<ReturnType<typeof useSelection>, 'selId'>
) {
  const [err, setErr] = useState<string | ManualSyncError | null>(null)
  const [view, setView] = useState<View>(LIBRARY)

  const viewRef = useRef(createViewGeneration(view.kind))
  viewRef.current.set(view.kind)

  const selScope = useRef(createSelectionScope())
  selScope.current.switchTo(selId)

  const translator = useMemo(() => makeTranslator(language), [language])
  const translatorRef = useRef(translator)
  translatorRef.current = translator

  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      console.error('[mendeley-ng] unhandled rejection:', e.reason)
      setErr(translator('有个操作没能完成，文献库没有改动。可以再试一次；如果反复出现，重启窗口即可。'))
    }
    window.addEventListener('unhandledrejection', onRejection)
    return () => window.removeEventListener('unhandledrejection', onRejection)
  }, [translator])
  const [ask, setAsk] = useState<{
    title: string
    initial: string
    onOk: (v: string) => void
  } | null>(null)

  const [confirm, setConfirm] = useState<QueuedConfirm<ConfirmRequest> | null>(null)

  const confirmQueue = useRef(createConfirmQueue<ConfirmRequest>(setConfirm))
  const askConfirm = useCallback((req: ConfirmRequest) => confirmQueue.current.ask(req), [])
  useEffect(() => () => confirmQueue.current.clear(), [])
  // 未操作时优先展示本地库；已接入账号的空库仍保留原来的同步引导。
  const [showSetup, setShowSetup] = useState<boolean | null>(null)

  const tokenScope = useRef(createTokenAnswerScope(view.kind))
  tokenScope.current.observe(view.kind, showSetup === true || view.kind === 'reauthorize')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setConfigWriteReporter((e) => {
      const tr = translatorRef.current
      setErr(friendlyError(e, tr('设置未能保存'), tr))
    })
    setFailureSink((reason, kind) => {
      if (kind !== 'reported' || reason === FAILURE.startupAnnotationSync) return
      console.warn('[mendeley-ng] reported failure:', reason)
      setErr(translatorRef.current('云端操作没有生效，本地改动仍在。'))
    })
    return () => {
      setConfigWriteReporter(null)
      setFailureSink(null)
    }
  }, [])
  /** The guard is created once, but its wording has to follow the language
   *  that is current when the failure happens, not the one at mount. */
  const actionGuard = useRef(
    createActionGuard<string>({
      report: (message) => setErr(message),
      describe: (e, what) =>
        friendlyError(e, translatorRef.current(what), translatorRef.current),
      busy: (what) =>
        translatorRef.current('「{what}」还在进行中，请等它完成后再试。', {
          what: translatorRef.current(what)
        }),
      log: (what, e) => console.warn('[mendeley-ng]', what, failureDetail(e))
    })
  ).current

  return {
    setErr, err, view, setView, viewRef, selScope, translator, translatorRef, setAsk, ask,
    confirm, confirmQueue, askConfirm, setShowSetup, showSetup, tokenScope, searchRef,
    actionGuard
  }
}
