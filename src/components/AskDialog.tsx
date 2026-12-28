import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_DIALOG_TEXT } from '../../shared/ipcInputCaps'
import { useI18n } from '../lib/i18nContext'
import { useDialogFocus } from '../lib/hooks/useDialogFocus'
import { useVeilArm } from '../lib/hooks/useVeilArm'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isCaptureEscapePress } from '../lib/compositionKey'

interface Props {
  title: string
  initial?: string
  placeholder?: string
  onOk: (value: string) => void
  onCancel: () => void
}

/**
 * A one-line question, because `window.prompt` throws in Electron:
 * "prompt() is not supported."  It is present — `typeof` says function — so
 * the failure only shows up when the user actually clicks the button that
 * calls it.  `confirm` does work and is still used as-is.
 *
 * Four callers use this box: saving a view, saving a search, naming a folder
 * and setting a rename template. Their answers live in config.json and are
 * rendered in the sidebar and in tooltips, so the same renderer-side ceiling
 * the search box uses applies here. An empty answer is not an answer either:
 * the callers all had their own `if (!name) return`, and a button that looks
 * enabled but does nothing is worse than one that says why it is not.
 */
export default function AskDialog({
  title,
  initial = '',
  placeholder,
  onOk,
  onCancel
}: Props) {
  const first = useMemo(() => clipInputText(initial, MAX_DIALOG_TEXT), [initial])
  const [v, setV] = useState(first.text)
  const [clipped, setClipped] = useState(first.clipped)
  const dialog = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLInputElement>(null)
  const t = useI18n()
  useDialogFocus(dialog, ref)
  const canDismiss = useVeilArm()

  const atCap = atInputCap(v, MAX_DIALOG_TEXT)
  const canSubmit = v.trim().length > 0
  const capMessage = useMemo(() => inputCapMessage(t, t('这段内容'), MAX_DIALOG_TEXT), [t])
  const ok = () => {
    if (canSubmit) onOk(v.trim())
  }

  useEffect(() => {
    ref.current?.select()
  }, [])

  // Esc is taken on the way down, so the app's window listener -- which
  // dismisses the sheets and the multi-selection -- is not reached on the
  // same press. One key closing two things is worse than one closing none.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!isCaptureEscapePress(e)) return
      e.preventDefault()
      e.stopPropagation()
      onCancel()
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
      <div className="modal" ref={dialog} role="dialog" aria-modal="true" aria-keyshortcuts="Escape" aria-labelledby="ask-dialog-title" onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-head" id="ask-dialog-title">{t(title)}</div>
        <input
          ref={ref}
          value={v}
          // A placeholder can be absent and is not a name. The dialog title
          // is the only thing that says what this box is asking for.
          aria-label={t(title)}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}
          placeholder={placeholder ? t(placeholder) : undefined}
          // The DOM cap stops ordinary typing and pasting; the pure rule is
          // the second line for a restored value or an IME value that arrives
          // whole. Both feed the same setter, so no extra state is needed.
          maxLength={MAX_DIALOG_TEXT}
          aria-describedby={atCap || clipped ? 'ask-cap-hint' : undefined}
          onChange={(e) => {
            const got = clipInputText(e.target.value, MAX_DIALOG_TEXT)
            setV(got.text)
            // The hint describes the value in the box now, not one that was
            // clipped earlier. A latch kept aria-describedby pointing at a
            // ceiling sentence long after the text had been deleted.
            setClipped(got.clipped)
          }}
          onKeyDown={(e) => {
            // Enter that confirms an IME candidate belongs to the input
            // method, not to the dialog's submit button.
            if (shouldCommitOnEnter(e)) ok()
          }}
        />
        {(atCap || clipped) && (
          // A line under the field, not a card hanging below the veil: the
          // dialog is centred and scrollable, and aria-describedby names the
          // ceiling when the reader reaches the field. A live role here would
          // announce the same sentence twice.
          <div id="ask-cap-hint" className="cap-hint ask-cap-hint" aria-live="off">
            {t('已达上限')}
            <span className="sr-only">{capMessage}</span>
          </div>
        )}
        <div className="modal-acts">
          <button className="primary" disabled={!canSubmit} onClick={ok}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}>
            {t('确定')}
          </button>
          <button onClick={onCancel}>{t('取消')}</button>
        </div>
      </div>
    </div>
  )
}
