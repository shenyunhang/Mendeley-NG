import { memo, useEffect, useMemo, useState } from 'react'
import type { SyncStatus, UpdateState } from '../../shared/types'
import { updateDetailKey, updateLine, updateSpokenLine } from '../lib/updateText'
import { syncDetailLine, syncLine, syncSpokenLine } from '../lib/syncLine'
import { useI18n } from '../lib/i18nContext'

/**
 * Prose from the updater and from a sync, on a row of their own.
 *
 * The toolbar is one non-wrapping line whose far-end buttons must stay
 * reachable.  Putting sentences there made them the only shrinkable children:
 * two status lines competed for what was left and both lost their tail to an
 * ellipsis.  Here the whole width belongs to the text and it wraps, so the
 * reader never has to hover a tooltip to learn what a sync did.
 */
export default memo(function StatusBar({
  upd,
  status,
  onRestartUpdate,
  onRetryUpdate
}: {
  upd: UpdateState | null
  status: SyncStatus | null
  /** Offered once the foreground restart card has been put aside with 稍后,
   *  so "later" still has a visible way back without opening settings. */
  onRestartUpdate?: () => void
  /** Offered while the row reports a failed check or download. `updateIdleDelayMs`
   *  deliberately keeps an error up until the reader acts, and the four error
   *  sentences tell them to retry, so the row has to carry that command itself
   *  instead of pointing at 更多 ▸ 检查更新 or the settings sheet. */
  onRetryUpdate?: () => void
}) {
  const t = useI18n()
  // Being offline is a normal state for a local-first library, not a failure
  // the reader should discover only after a sync has timed out. Both
  // listeners are removed on unmount, so remounting the row cannot pile up
  // handlers that keep answering after the window changed.
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const onChange = () => setOnline(navigator.onLine)
    window.addEventListener('online', onChange)
    window.addEventListener('offline', onChange)
    return () => {
      window.removeEventListener('online', onChange)
      window.removeEventListener('offline', onChange)
    }
  }, [])
  // A download pushes `percent` over and over while `status` has not moved;
  // keeping the two lines on their own inputs stops each push from answering
  // the other one's structured sentence and interpolating it again.
  const update = useMemo(() => updateLine(upd, upd?.current ?? ''), [upd])
  const updateText = useMemo(() => (update ? t(update.key, update.vars) : null), [update, t])
  // The main process writes `message` for the smoke run and the log. The
  // reader sees the structured answer through the dictionary instead, so an
  // English interface does not get a Chinese sentence and a raw `401` never
  // reaches this row.
  const sync = useMemo(() => syncLine(status), [status])
  const syncText = useMemo(() => (sync ? t(sync.key, sync.vars) : null), [sync, t])
  const syncNote = useMemo(() => syncDetailLine(status), [status])
  const syncDetail = useMemo(() => (syncNote ? t(syncNote.key, syncNote.vars) : null), [syncNote, t])

  // `.pdf-link.own` is rendered by PdfViewer, which this pass must not touch,
  // so its hover label cannot be a span added in that component. The text is
  // produced by t() here, on the one row that is always mounted, and handed
  // to CSS as one inherited custom property (see tree-actions.css). A
  // document-wide capturing hover listener used to run `closest()` on every
  // pointer move in the app just to rewrite an attribute on links
  // that are rebuilt each time a page turns; CSS inheritance does that work
  // with no listener and no per-node writes.
  useEffect(() => {
    const root = document.documentElement
    // A CSS custom property used in `content` has to be a quoted string.
    root.style.setProperty('--own-label', JSON.stringify(t('库内')))
    return () => {
      root.style.removeProperty('--own-label')
    }
  }, [t])

  // Every hook stays above the bailout. The row mounts empty, then an update
  // or sync line appears and later retires. Returning before this useMemo
  // changed the hook count on that transition and React threw #310.
  // The line itself is fully visible now; a tooltip is only worth having for
  // the release notes (or the raw error) that are not part of it. Compare
  // against the rendered text, not the key/vars object.
  const detail = upd?.message && upd.message !== updateText ? upd.message : null
  // The tooltip is diagnostic prose in the main process's language. What a
  // screen reader hears has to be a dictionary sentence instead; see
  // `updateDetailKey`. Most phases have nothing extra to announce.
  const updateDetail = useMemo(() => (detail ? updateDetailKey(upd) : null), [detail, upd])
  const updateSpoken = updateDetail ? t(updateDetail) : null

  /** One text-only live region for the whole row. The visible lines carry a
   *  percent and a `done` count that change on every push; the buttons are
   *  commands, not status text. Both used to sit inside the row's polite
   *  region, so a background download announced the sentence (and 重启并安装
   *  or 重试 with it) dozens of times. Only these fields change the sentence
   *  worth announcing: the updater's phase/version/message, the sync's
   *  phase/summary, and whether the machine is online. The sync's main-process
   *  `message` is diagnostic prose and stays out of the spoken answer. */
  const announcement = useMemo(() => {
    const line = updateSpokenLine(upd, upd?.current ?? '')
    if (line) return t(line.key, line.vars)
    const stage = syncSpokenLine(status)
    if (stage) return t(stage.key, stage.vars)
    return online ? null : t('当前没有联网，同步和下载暂不可用；本地文献照常能读。')
  }, [
    upd?.phase, upd?.version, upd?.message, upd?.current,
    status?.phase, status?.summary,
    online, t
  ])

  // Same rule for the sync row, but the answer is structured: the main-process
  // sentence names a stage, and the dictionary says it in the interface
  // language. An unrecognised sentence (or a raw error) is a diagnostic for
  // the log, never a tooltip in a language the reader did not choose.
  if (!updateText && !syncText && online) return null

  return (
    <div className="status-bar">
      <span
        className="sr-only"
        role="status"
        aria-live={upd?.phase === 'error' ? 'assertive' : 'polite'}
      >
        {announcement}
      </span>
      {updateText && (
        <div
          className={'status-line' + (upd?.phase === 'error' ? ' err' : ' update')}
          title={detail ?? undefined}
          // A tooltip on a plain div is unreachable from the keyboard and
          // invisible to a screen reader. When there is more to say, the row
          // becomes a tab stop and the detail is its description.
          tabIndex={detail ? 0 : undefined}
          // A tab stop on a plain div is an unnamed generic container to a
          // screen reader. Give the focusable row itself a name; the longer
          // detail below stays its description, so nothing is announced twice.
          role={detail ? 'group' : undefined}
          aria-label={detail ? updateText : undefined}
          aria-describedby={updateSpoken ? 'status-update-detail' : undefined}
        >
          {updateText}
          {updateSpoken && <span className="sr-only" id="status-update-detail">{updateSpoken}</span>}
          {upd?.phase === 'downloaded' && onRestartUpdate && (
            <button className="status-restart" onClick={onRestartUpdate}>
              {t('重启并安装')}
            </button>
          )}
          {upd?.phase === 'error' && onRetryUpdate && (
            <button className="status-restart" onClick={onRetryUpdate}>
              {t('重试')}
            </button>
          )}
        </div>
      )}
      {!online && (
        <div className="status-line offline">
          {t('当前没有联网，同步和下载暂不可用；本地文献照常能读。')}
        </div>
      )}
      {syncText && (
        <div
          className="status-line sync"
          title={syncDetail ?? undefined}
          tabIndex={syncDetail ? 0 : undefined}
          // The update row above already solved this: a tab stop on a plain
          // div is an unnamed generic container, so name the focusable row
          // itself and leave the longer detail as its description.
          role={syncDetail ? 'group' : undefined}
          aria-label={syncDetail ? syncText : undefined}
          aria-describedby={syncDetail ? 'status-sync-detail' : undefined}
        >
          {syncText}
          {syncDetail && <span className="sr-only" id="status-sync-detail">{syncDetail}</span>}
        </div>
      )}
    </div>
  )
})
