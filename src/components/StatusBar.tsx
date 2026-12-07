import { useEffect } from 'react'
import type { SyncStatus, UpdateState } from '../../shared/types'
import { updateLine } from '../lib/updateText'
import { syncLine } from '../lib/syncLine'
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
export default function StatusBar({
  upd,
  status,
  onRestartUpdate
}: {
  upd: UpdateState | null
  status: SyncStatus | null
  /** Offered once the foreground restart card has been put aside with 稍后,
   *  so "later" still has a visible way back without opening settings. */
  onRestartUpdate?: () => void
}) {
  const t = useI18n()
  const update = updateLine(upd, upd?.current ?? '')
  const updateText = update ? t(update.key, update.vars) : null
  // The main process writes `message` for the smoke run and the log. The
  // reader sees the structured answer through the dictionary instead, so an
  // English interface does not get a Chinese sentence and a raw `401` never
  // reaches this row.
  const sync = syncLine(status)
  const syncText = sync ? t(sync.key, sync.vars) : null

  // `.pdf-link.own` is rendered by PdfViewer, which this pass must not touch,
  // so its hover label cannot be a span added in that component.  The text is
  // still produced by t() here, on the one row that is always mounted, and
  // handed to CSS through a data attribute (see tree-actions.css).  A single
  // delegated pointerover covers links rebuilt as pages are turned.
  useEffect(() => {
    const label = t('库内')
    document
      .querySelectorAll('a.pdf-link.own[data-own-label]')
      .forEach((el) => el.setAttribute('data-own-label', label))
    const onOver = (e: PointerEvent) => {
      if (!(e.target instanceof Element)) return
      const el = e.target.closest('a.pdf-link.own')
      if (el && el.getAttribute('data-own-label') !== label) {
        el.setAttribute('data-own-label', label)
      }
    }
    document.addEventListener('pointerover', onOver, true)
    return () => document.removeEventListener('pointerover', onOver, true)
  }, [t])

  if (!updateText && !syncText) return null

  // The line itself is fully visible now; a tooltip is only worth having for
  // the release notes (or the raw error) that are not part of it. Compare
  // against the rendered text, not the key/vars object.
  const detail = upd?.message && upd.message !== updateText ? upd.message : null
  // Same rule for the sync row: the main-process sentence is a diagnostic,
  // not a second copy of the line. It is only offered when it says more.
  const syncDetail =
    status?.message && status.message !== syncText ? status.message : null

  return (
    <div className="status-bar" role="status" aria-live="polite">
      {updateText && (
        <div
          className={'status-line' + (upd?.phase === 'error' ? ' err' : ' update')}
          aria-live={upd?.phase === 'error' ? 'assertive' : undefined}
          title={detail ?? undefined}
          // A tooltip on a plain div is unreachable from the keyboard and
          // invisible to a screen reader. When there is more to say, the row
          // becomes a tab stop and the detail is its description.
          tabIndex={detail ? 0 : undefined}
          aria-describedby={detail ? 'status-update-detail' : undefined}
        >
          {updateText}
          {detail && <span className="sr-only" id="status-update-detail">{detail}</span>}
          {upd?.phase === 'downloaded' && onRestartUpdate && (
            <button className="status-restart" onClick={onRestartUpdate}>
              {t('重启并安装')}
            </button>
          )}
        </div>
      )}
      {syncText && (
        <div
          className="status-line sync"
          title={syncDetail ?? undefined}
          tabIndex={syncDetail ? 0 : undefined}
          aria-describedby={syncDetail ? 'status-sync-detail' : undefined}
        >
          {syncText}
          {syncDetail && <span className="sr-only" id="status-sync-detail">{syncDetail}</span>}
        </div>
      )}
    </div>
  )
}
