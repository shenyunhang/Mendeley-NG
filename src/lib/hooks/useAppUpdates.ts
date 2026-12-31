import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateState } from '../../../shared/types'
import { updateIdleDelayMs } from '../updateText'
import { updateCheckAnswer, updateInstallAnswer } from '../updateAnswer'
import { createUpdateStatePublisher } from '../updateStatePush'
import { friendlyError } from '../actionFailure'
import { runAcknowledgedAction } from '../openAction'
import { runBoundAcknowledgedAction } from '../localAckAnswer'
import type { useWindowSession } from './useWindowSession'

export function useAppUpdates(
  { translatorRef, setErr, translator, actionGuard, viewRef }: ReturnType<typeof useWindowSession>
) {
  const [upd, setUpd] = useState<UpdateState | null>(null)

  const updateStatePublisher = useRef(createUpdateStatePublisher())
  /** Only "已是最新版本" retires on its own; see lib/updateText.ts. */
  const updateIdleTimer = useRef<number | null>(null)

  const [updateDeferredFor, setUpdateDeferredFor] = useState<string | null>(null)
  const readyVersion = upd?.phase === 'downloaded' ? (upd.version ?? '') : null
  const showUpdatePrompt = readyVersion !== null && updateDeferredFor !== readyVersion

  const deferUpdatePrompt = useCallback(() => {
    setUpdateDeferredFor(readyVersion)
    // The main process answers `{ ok: false }` when there is no staged
    // installer. A bare `void` used to hide that and any rejected IPC too.
    void runBoundAcknowledgedAction(
      () => window.api.deferUpdate(),
      '稍后安装',
      translatorRef.current,
      setErr
    )
  }, [readyVersion])
  useEffect(() => {
    let dead = false
    updateStatePublisher.current.reset()
    const offUpd = window.api.onUpdateState((s) => {
      if (dead) return
      if (updateStatePublisher.current.shouldPublish(s)) setUpd(s)
      if (s.phase === 'downloaded') {
        // 主进程记录「稍后」，macOS 关窗再开时不重复弹同一个版本的提示。
        setUpdateDeferredFor(s.deferred ? (s.version ?? '') : null)
      }
      if (updateIdleTimer.current !== null) {
        window.clearTimeout(updateIdleTimer.current)
        updateIdleTimer.current = null
      }
      const delay = updateIdleDelayMs(s.phase)
      if (delay !== null) {
        updateIdleTimer.current = window.setTimeout(() => {
          updateIdleTimer.current = null
          updateStatePublisher.current.reset()
          setUpd(null)
        }, delay)
      }
    })
    return () => {
      dead = true
      if (updateIdleTimer.current !== null) {
        window.clearTimeout(updateIdleTimer.current)
        updateIdleTimer.current = null
      }
      offUpd()
    }
  }, [])
  const restartUpdate = useCallback(() => void runAcknowledgedAction(
    () => updateInstallAnswer(window.api.installUpdate()),
    '安装更新', translator, setErr
  ), [translator])

  const retryUpdate = useCallback(() => void actionGuard.attempt('检查更新', async () => {
    const from = viewRef.current.read()
    const r = await updateCheckAnswer(window.api.checkUpdate())
    if (!viewRef.current.still(from)) return
    if (r?.error) setErr(friendlyError(r.error, translator('检查更新'), translator))
  }), [translator])

  return { upd, showUpdatePrompt, deferUpdatePrompt, restartUpdate, retryUpdate }
}
