import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../lib/i18nContext'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import { createClipboardGate } from '../lib/clipboardGate'
import { ignoreFailure, FAILURE } from '../../shared/failures'

/**
 * One press surface for every value the reader can see but could not take.
 *
 * A clipped UUID, a BibTeX key, a full local path or a long source URL used
 * to be readable only through a tooltip: the value was on screen, yet the
 * only way to carry it into a manuscript or a bug report was to retype it.
 * The five places that needed this answer now share one button, so the short
 * ceiling, the actionable failure line and the success receipt cannot drift
 * apart between panes.
 *
 * `failure` and `label` are dictionary keys, not finished sentences. The
 * translator comes from context, so switching the interface language changes
 * the button and its failure line without threading a prop through App.
 */

interface Props {
  /** The whole value, never the clipped text shown beside the button. */
  value: string
  /** Dictionary key for the failed action, e.g. '复制失败'. */
  failure: string
  /** Dictionary key for the accessible name and the tooltip. */
  label: string
  onErr?: (message: string) => void
  /** Optional visible word; the shared '复制' is the default. */
  text?: string
}

/** How long 「已复制」 stays in the tooltip and the announced status. */
const RECEIPT_MS = 2400

export default function CopyValueButton({ value, failure, label, onErr, text }: Props) {
  const t = useI18n()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const receipt = useRef<ReturnType<typeof setTimeout> | null>(null)
  // `busy` is React state: two presses in the same tick both read false.
  // The notes pane and the reader already close that gap with this ref-level
  // claim; this was the only copy surface still guarded by state alone.
  const gate = useRef(createClipboardGate())

  // StrictMode's cleanup-only mount must not leave a dead button behind, and
  // an unmounted pane must not get a state write from a late receipt timer.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (receipt.current !== null) clearTimeout(receipt.current)
      receipt.current = null
    }
  }, [])

  const press = () => {
    if (busy) return
    if (!gate.current.claim()) return
    setBusy(true)
    if (receipt.current !== null) clearTimeout(receipt.current)
    receipt.current = null
    setCopied(false)
    void runBoundAcknowledgedAction(
      () => window.api.copyText(value),
      failure,
      t,
      onErr
    ).then((ok) => {
      if (!alive.current || !ok) return
      setCopied(true)
      receipt.current = setTimeout(() => {
        receipt.current = null
        if (alive.current) setCopied(false)
      }, RECEIPT_MS)
    }).finally(() => {
      // The reporter inside the acknowledged action can throw, and so can a
      // state write in the receipt arm above. Keeping the reset inside the
      // `.then` made those two exits skip the only release of `busy`, which
      // left `aria-busy` and the busy dot on a button the reader could no
      // longer press. `finally` runs on every exit of the original chain.
      if (alive.current) setBusy(false)
      // The claim is release-once for every exit, including an unmounted
      // pane; only the state write needs the alive guard.
      gate.current.release()
    }).catch((e: unknown) => {
      // `.finally` answers with a derived promise of its own. Without a tail
      // it becomes the unhandled rejection that raises the app error banner.
      ignoreFailure(FAILURE.copyReceiptTail, e)
    })
  }

  const title = copied ? t('已复制') : t(label)
  return (
    <>
      <button
        type="button"
        className="mini-btn copy-value"
        title={title}
        aria-label={title}
        // The clipboard channel has an eight-second ceiling. Without this
        // the button looked idle for the whole wait and readers pressed it
        // again, or decided the copy had failed before its answer arrived.
        aria-busy={busy || undefined}
        onClick={press}
      >
        {busy && <span className="busy-dot" />}
        {text ? t(text) : t('复制')}
      </button>
      {/* The accessible name wins over the tooltip, so the mouse-only
          「已复制」 would otherwise be silent to a screen reader. The same
          live line says when the copy is still in flight. */}
      <span className="sr-only" role="status">
        {copied ? t('已复制') : busy ? t('正在复制…') : ''}
      </span>
    </>
  )
}
