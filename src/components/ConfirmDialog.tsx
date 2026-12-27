import { useEffect, useRef } from 'react'
import { isCaptureEscapePress } from '../lib/compositionKey'
import { useI18n } from '../lib/i18nContext'
import { useDialogFocus } from '../lib/hooks/useDialogFocus'
import { useVeilArm } from '../lib/hooks/useVeilArm'

interface Props {
  /** What is about to happen, named: "删除文件夹「综述」" */
  title: string
  /**
   * What it means, including whether it can be taken back.  "移入回收站，
   * 可以在回收站里恢复" and "彻底删除，不可恢复" are two different decisions,
   * and a box that does not say which one this is has not really asked.
   */
  body?: string
  /** Placeholder values for the two sentences above.  Paper titles and folder
   *  names are reader data, so they travel as values and never as keys. */
  vars?: Record<string, string | number>
  /** Label for the button that does it.  Defaults to 删除. */
  ok?: string
  /** Label for the other one, when 取消 does not say what it is choosing —
   *  "只导出数据" and "什么都不做" are different answers. */
  cancel?: string
  onOk: () => void
  onCancel: () => void
}

/**
 * The second question before anything that cannot be taken back.
 *
 * It exists instead of `window.confirm` for three reasons.  A native dialog
 * does not follow the theme, so it is a white system box over a dark app.  It
 * cannot say whether the thing can be undone, which is most of what the
 * reader is deciding on.  And it cannot be tested: the smoke run had to stub
 * it to always refuse, which meant the paths behind it were never exercised.
 *
 * Focus starts on 取消 rather than on the button that does it.  A box that
 * puts the cursor on 确定 turns a stray Enter into a deletion, and the whole
 * point of asking is that it should take a deliberate press.
 */
export default function ConfirmDialog({
  title,
  body,
  vars,
  ok = '删除',
  cancel = '取消',
  onOk,
  onCancel
}: Props) {
  const t = useI18n()
  const dialog = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useDialogFocus(dialog, cancelRef)
  const canDismiss = useVeilArm()

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // `settle(false)` publishes the next queued question on this same key.
      // One held press must not answer a whole queue of confirmations.
      if (isCaptureEscapePress(e)) {
        e.preventDefault()
        e.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [onCancel])

  return (
    <div
      className="modal-veil"
      onPointerDown={(e) => {
        if (canDismiss() && e.target === e.currentTarget) onCancel()
      }}
    >
      <div className="modal confirm-modal" ref={dialog} role="dialog" aria-modal="true" aria-keyshortcuts="Escape" aria-labelledby="confirm-dialog-title" aria-describedby={body ? "confirm-dialog-body" : undefined} onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-head" id="confirm-dialog-title">{t(title, vars)}</div>
        {body ? <div className="confirm-body" id="confirm-dialog-body">{t(body, vars)}</div> : null}
        <div className="modal-acts">
          <button className="danger" onClick={onOk}>
            {t(ok)}
          </button>
          <button ref={cancelRef} onClick={onCancel}>
            {t(cancel)}
          </button>
        </div>
      </div>
    </div>
  )
}
