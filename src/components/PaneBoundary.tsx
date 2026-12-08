import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { Translator } from '../lib/i18n'
import { useI18n } from '../lib/i18nContext'
import { paneFailed, shouldRetryPane } from '../lib/paneRecovery'

/**
 * A broken pane must not take the window with it.
 *
 * React removes the whole tree for an uncaught render error, so one bad field
 * in a PDF's metadata used to end in a blank window with no way back but the
 * task manager.  A boundary around each independent pane keeps the toolbar,
 * the library and the other panes alive, and the reader gets two real ways
 * out instead of a stack trace: retry this pane, or reload the window.
 *
 * `scope` is what the pane is showing.  When it changes, the error is cleared
 * automatically — opening another paper is already a fresh attempt, and
 * making somebody press a retry button to see it would be a needless step.
 */
interface BoundaryProps {
  scope: string
  translator: Translator
  children: ReactNode
}

interface BoundaryState {
  failed: boolean
}

export class PaneErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return paneFailed()
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // The technical detail belongs in the console, not on the reader's screen.
    console.error('[mendeley-ng] a pane could not render:', error, info.componentStack)
  }

  componentDidUpdate(previous: BoundaryProps) {
    if (shouldRetryPane(previous.scope, this.props.scope, this.state.failed)) {
      this.setState({ failed: false })
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    const t = this.props.translator
    return (
      <div className="pane-error" role="alert">
        <p className="pane-error-title">{t('这一栏没能显示。')}</p>
        <p className="sub">{t('文献库本身没有改动。可以重新打开这一栏；如果反复出现，重启窗口即可。')}</p>
        <div className="pane-error-actions">
          <button className="primary" onClick={() => this.setState({ failed: false })}>
            {t('重新打开这一栏')}
          </button>
          <button onClick={() => window.location.reload()}>{t('重新载入窗口')}</button>
        </div>
      </div>
    )
  }
}

/** The context version, so the recovery card follows the interface language
 *  without threading a translator through every component above it. */
export function PaneBoundary({ scope, children }: { scope: string; children: ReactNode }) {
  const t = useI18n()
  return (
    <PaneErrorBoundary scope={scope} translator={t}>
      {children}
    </PaneErrorBoundary>
  )
}
