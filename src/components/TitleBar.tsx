import { useEffect, useState } from 'react'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import logoUrl from '../../assets/logo.svg?url'
import { useI18n } from '../lib/i18nContext'
import { failureDetail } from '../lib/actionFailure'
import { boundedLocalRead } from '../lib/boundedLocalRead'
import { localAckAnswer } from '../lib/localAckAnswer'
import { createThemeAnswer } from '../lib/themeAnswer'

/** Window controls answer with a boolean and sit over the drag region. A
 *  plain browser preview has no preload bridge, so an uncaught rejection
 *  there was an error dialog over a page that cannot do anything about it.
 *  The detail goes to the console; there is no useful action to offer. The
 *  local ceiling is still worth having: an invoke with no answer is otherwise
 *  the last channel in the window with no clock and no named diagnostic. */
function windowCommand(run: () => Promise<boolean>): void {
  void localAckAnswer(run()).catch((e: unknown) => {
    console.warn('[mendeley-ng] window control:', failureDetail(e))
    ignoreFailure(FAILURE.settledAnswerTail, e)
  })
}

/**
 * The window's identity, first item of the one chrome row rather than a band
 * of its own.  This group and the empty middle are the drag handles; buttons
 * and inputs are not, which is why the drag region lives on these only.
 */
export default function TitleBar() {
  const t = useI18n()
  return (
    <div
      className="title-bar-identity"
      onDoubleClick={() => windowCommand(() => window.api.windowToggleMaximize())}
    >
      <img className="title-bar-mark" src={logoUrl} alt="" draggable={false} />
      <span className="title-bar-name">Mendeley NG</span>
      <span className="title-bar-sep" />
      <span className="title-bar-tag">{t('本地优先')}</span>
    </div>
  )
}

/**
 * The three controls used to be drawn by the OS window-control overlay, an
 * opaque strip that covered the right 138px of the brand hairline.  Drawing
 * them here keeps the whole top edge in the page: CSS pins the group to the
 * window corner so scrolling the one-row toolbar cannot carry it away, and a
 * transparent background lets the hairline run underneath.
 */
export function TitleBarControls() {
  const t = useI18n()
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    let dead = false
    let off: (() => void) | undefined
    // The push is a live answer and the read is a one-shot answer. The read
    // is an IPC round trip of up to eight seconds; a press that maximized the
    // window in that time used to be undone when the older `false` landed, and
    // the glyph stayed wrong until the next maximize/unmaximize. This is the
    // same live-versus-one-shot rule `useConfig` uses for the OS appearance.
    const answer = createThemeAnswer<boolean>()
    try {
      // The glyph has to match the real window from the first frame. A lost
      // channel used to leave it wrong until the next maximize/unmaximize
      // push, with a silent catch nobody could diagnose.
      void boundedLocalRead(
        window.api.windowMaximized(), false,
        (e) => console.warn('[mendeley-ng] window state read:', failureDetail(e))
      ).then((v) => {
        if (!dead) {
          const accepted = answer.read(v)
          // `false` is a real answer, so a null check rather than a truthy one.
          if (accepted !== null) setMaximized(accepted)
        }
      }).catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
      off = window.api.onWindowMaximized((v) => {
        if (!dead) {
          answer.observe()
          setMaximized(v)
        }
      })
    } catch {
      /* a plain browser preview has no preload bridge */
    }
    return () => { dead = true; answer.dispose(); off?.() }
  }, [])

  const toggle = () => windowCommand(() => window.api.windowToggleMaximize())
  return (
    <div
      className="title-bar-controls"
      onDoubleClick={(e) => {
        if (e.target !== e.currentTarget) return
        e.stopPropagation()
        toggle()
      }}
    >
      <button
        type="button"
        className="window-button"
        aria-label={t('最小化')}
        title={t('最小化')}
        onClick={() => windowCommand(() => window.api.windowMinimize())}
      >
        <span aria-hidden="true">─</span>
      </button>
      <button
        type="button"
        className="window-button"
        aria-label={t(maximized ? '还原' : '最大化')}
        title={t(maximized ? '还原' : '最大化')}
        onClick={toggle}
      >
        <span aria-hidden="true">{maximized ? '❐' : '□'}</span>
      </button>
      <button
        type="button"
        className="window-button close"
        aria-label={t('关闭')}
        title={t('关闭')}
        onClick={() => windowCommand(() => window.api.windowClose())}
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  )
}
