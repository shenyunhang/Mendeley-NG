import { useEffect, useRef, useState } from 'react'
import { DOC_TYPES, DOC_TYPE_LABELS } from '../lib/doctypes'
import { useI18n } from '../lib/i18nContext'
import { useDialogFocus } from '../lib/hooks/useDialogFocus'
import { useVeilArm } from '../lib/hooks/useVeilArm'
import { failureDetail, friendlyError } from '../lib/actionFailure'
import { createActionDeadline } from '../lib/actionDeadline'
import { BATCH_APPLY_TIMEOUT_MS } from '../lib/timing'
import { MAX_CLOUD_BODY_STRING } from '../../shared/ipcInputCaps'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isCaptureEscapePress } from '../lib/compositionKey'

export type BatchOp = 'tag-add' | 'tag-del' | 'type' | 'starred' | 'read'

interface OpDef {
  key: BatchOp
  label: string
  /** A value has to be typed, or picked from this list. */
  options?: { value: string; label: string }[]
  free?: boolean
  placeholder?: string
  /** What the button will do, spelled out before it is clicked. */
  hint: string
}

const OPS: OpDef[] = [
  {
    key: 'tag-add',
    label: '追加标签',
    free: true,
    placeholder: '要加的标签，例如 to-read',
    hint: '追加到每条原有的标签之后，不会覆盖'
  },
  {
    key: 'tag-del',
    label: '移除标签',
    free: true,
    placeholder: '要删掉的标签',
    hint: '只删这一个标签，其余保留'
  },
  {
    key: 'type',
    label: '改类型',
    options: DOC_TYPES.map((t) => ({ value: t, label: DOC_TYPE_LABELS[t] ?? t })),
    hint: '整条覆盖，不保留原类型'
  },
  {
    key: 'starred',
    label: '设星标',
    options: [
      { value: 'true', label: '加星' },
      { value: 'false', label: '取消星' }
    ],
    hint: '覆盖，不取反'
  },
  {
    key: 'read',
    label: '设已读',
    options: [
      { value: 'true', label: '已读' },
      { value: 'false', label: '未读' }
    ],
    hint: '覆盖，不取反'
  }
]

interface Props {
  count: number
  onClose: () => void
  onApply: (op: BatchOp, value: string) => Promise<void>
}

/**
 * One field, many documents.  Batching covered folders, the trash and
 * exports, but not metadata: tagging fifty papers meant fifty edits.
 *
 * `tags` is the only field that cannot simply be overwritten, because a
 * document may already carry some; that merge is the caller's job, not the
 * form's.
 */
export default function BatchEdit({ count, onClose, onApply }: Props) {
  const t = useI18n()
  const [op, setOp] = useState<BatchOp>('tag-add')
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLInputElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  /** `run` outlives the dialog when an apply is still in flight. State
   *  updates on an unmounted component are harmless in React, but the
   *  classified failure and its retry are not: losing the box loses the
   *  only surface that says which of fifty rows were already patched. */
  const alive = useRef(true)
  const busyRef = useRef(false)
  /** This dialog opens from a menu item, so the second press of a fast double
   *  click can land on the veil in the same commit that mounted it. The same
   *  arming rule the other three dialogs use keeps that press from closing it. */
  const canDismiss = useVeilArm()
  useDialogFocus(dialog, ref)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // Half the operations render a <select> for the value, so focusing the
  // input ref alone was a no-op after a switch to 改类型 / 设星标 / 设已读:
  // the caret stayed on 字段 and the keyboard reader needed an extra Tab.
  useEffect(() => {
    const options = OPS.find((o) => o.key === op)?.options
    ;(options ? selectRef.current : ref.current)?.focus()
  }, [op])

  // The value field is a <select> for half the operations, and a select has
  // no onKeyDown of its own to answer Esc. Take the key on the way down so
  // one press closes this dialog and nothing underneath it, including the
  // app's window listener that would drop the multi-selection.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!isCaptureEscapePress(e)) return
      e.preventDefault()
      e.stopPropagation()
      // An apply in progress must finish where its failure can be shown.
      if (busyRef.current) return
      onClose()
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [onClose])

  const def = OPS.find((o) => o.key === op)!
  // A typed value becomes a string in a cloud PATCH body. The door refuses
  // anything past MAX_CLOUD_BODY_STRING; a box that lets it through turns a
  // whole-library edit into a silent rejection after the dialog closed.
  const atCap = atInputCap(val, MAX_CLOUD_BODY_STRING)
  const picked = def.options ? def.options.some((o) => o.value === val) : val.trim().length > 0
  const ready = !busy && picked

  /** The caller's batch reports partial failures itself, but the tail of its
   *  promise chain (undo wiring, translation, a library reload) can still
   *  reject. `finally` used to close the dialog on the way out and hand that
   *  rejection to the window's generic banner, which claims nothing changed
   *  even when some rows were already patched. Keep the dialog open, give a
   *  classified reason and a retry, and say what to do about the partial
   *  result. */
  const run = async () => {
    if (!ready || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      // The batch is one cloud call per selected row on three lanes. Its
      // tail can hang without any of the individual calls hanging, and the
      // dialog blocks Esc, Cancel and Retry for as long as `busy` is set.
      // The ceiling releases the modal with a classified reason and leaves
      // the retry here; the already-patched rows can still be undone.
      await createActionDeadline(BATCH_APPLY_TIMEOUT_MS).race(onApply(op, val.trim()))
      // `catch` and `finally` already gate their own state writes on the
      // same ref; the success arm is the last tail that could call into the
      // parent after the dialog has been unmounted mid-flight.
      if (alive.current) onClose()
    } catch (e) {
      console.warn('[mendeley-ng] batch edit:', failureDetail(e))
      if (alive.current) setError(friendlyError(e, t('批量修改失败'), t))
    } finally {
      busyRef.current = false
      if (alive.current) setBusy(false)
    }
  }

  return (
    <div className="modal-veil" onPointerDown={(e) => {
      if (canDismiss() && !busyRef.current && e.target === e.currentTarget) onClose()
    }}>
      <div className="modal batch-edit" ref={dialog} role="dialog" aria-modal="true" aria-keyshortcuts="Escape" aria-busy={busy || undefined} aria-labelledby="batch-dialog-title" onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-head" id="batch-dialog-title">
          {t('批量修改 {n} 条的字段', { n: count })}
        </div>
        <div className="be-row">
          <span className="be-key">{t('字段')}</span>
          <select aria-label={t('字段')} value={op} onChange={(e) => { setOp(e.target.value as BatchOp); setVal('') }}>
            {OPS.map((o) => (
              <option key={o.key} value={o.key}>
                {t(o.label)}
              </option>
            ))}
          </select>
        </div>
        <div className="be-row">
          <span className="be-key">{t('值')}</span>
          {def.options ? (
            <select ref={selectRef} aria-label={t('值')} value={val} onChange={(e) => setVal(e.target.value)}>
              <option value="">{t('请选择…')}</option>
              {def.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          ) : (
            <input
              ref={ref}
              value={val}
              aria-label={t('值')}
              aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}
              placeholder={def.placeholder ? t(def.placeholder) : undefined}
              maxLength={MAX_CLOUD_BODY_STRING}
              aria-describedby={atCap ? 'be-cap-hint' : undefined}
              onChange={(e) => setVal(clipInputText(e.target.value, MAX_CLOUD_BODY_STRING).text)}
              onKeyDown={(e) => {
                // A composing Enter would write half a pinyin word to every
                // selected paper before the reader could finish the value.
                if (shouldCommitOnEnter(e)) void run()
              }}
            />
          )}
        </div>
        <div className="be-hint">{t(def.hint)}</div>
        {atCap && (
          <div id="be-cap-hint" className="cap-hint be-cap-hint" aria-live="off">
            {inputCapMessage(t, t('这段内容'), MAX_CLOUD_BODY_STRING)}
          </div>
        )}
        {error && (
          <div className="be-error" role="alert">
            <span>{error}</span>
            <span className="dim-text small">{t('已经改动的部分可以撤销。')}</span>
            <button className="mini-btn" disabled={busy} onClick={() => void run()}>
              {t('重试')}
            </button>
          </div>
        )}
        <div className="modal-acts">
          <button className="primary" disabled={!ready} onClick={() => void run()}>
            {busy ? t('应用中…') : t('应用到 {n} 条', { n: count })}
          </button>
          <button disabled={busy} onClick={onClose}>{t('取消')}</button>
        </div>
      </div>
    </div>
  )
}
