import { useRef } from 'react'
import { useI18n } from '../lib/i18nContext'
import { useUpdatePromptFocus } from '../lib/hooks/useUpdatePromptFocus'

interface Props {
  /** The version whose installer is staged on disk. */
  version?: string
  /** Defer the restart without throwing the installer away. */
  onLater: () => void
  onRestart: () => void
  /** What changed in this version. A restart is a decision; the changelog is
   *  the reason to be glad the update arrived. */
  onChangelog?: () => void
}

/**
 * The one question the updater asks.
 *
 * Finding a version, downloading it and staging the installer all happen
 * without a press, so this is the first thing the reader sees of an update.
 * It is a card rather than a modal veil: a restart is a decision about the
 * whole app, but it is not a destructive action, and a box that covers the
 * library would make a background download feel like an interruption.
 *
 * "稍后" only puts this card away.  The main process has
 * `autoInstallOnAppQuit` on, so the staged installer is still used at the
 * next quit; the status row and the settings sheet keep a restart button in
 * the meantime.  Escape is wired to the same answer in App.
 */
export default function UpdatePrompt({ version, onLater, onRestart, onChangelog }: Props) {
  const t = useI18n()
  const card = useRef<HTMLDivElement>(null)
  useUpdatePromptFocus(card)
  // The title is a single ellipsised line in a narrow card. `aria-labelledby`
  // gives assistive tech the whole sentence, but a mouse or a long press has
  // no way to recover a clipped version; `TouchTooltip` reads `title`.
  const titleLine = version
    ? t('新版本 {version} 已就绪', { version })
    : t('新版本已就绪')
  // role="dialog" plus the focus handed to this card already announces its
  // title and note. A polite live region on the same container read the whole
  // subtree again — including the three buttons — and re-read it on any later
  // change, while the reader was still in the middle of a paper.
  return (
    <div
      ref={card}
      className="update-prompt"
      role="dialog"
      aria-modal="false"
      aria-keyshortcuts="Escape"
      tabIndex={-1}
      aria-labelledby="update-prompt-title"
      aria-describedby="update-prompt-note"
    >
      <svg
        className="update-prompt-icon"
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="8" width="18" height="4" rx="1" />
        <path d="M5 12v9h14v-9M12 8v13" />
        <path d="M12 8C9 8 7 7 7 5.5A2.5 2.5 0 0 1 12 5a2.5 2.5 0 0 1 5 .5C17 7 15 8 12 8Z" />
      </svg>
      <div className="update-prompt-copy">
        <div className="update-prompt-title" id="update-prompt-title" title={titleLine}>
          {titleLine}
        </div>
        <div className="update-prompt-note" id="update-prompt-note">
          {t('已在后台下载完成。重启后完成安装；选「稍后」则退出时静默安装。')}
        </div>
      </div>
      <div className="update-prompt-acts">
        {onChangelog && (
          <button
            onClick={onChangelog}
            title={t('在默认浏览器里看这次更新改了什么')}
          >
            {t('更新日志 ↗')}
          </button>
        )}
        <button
          onClick={onLater}
          title={t('退出应用时静默安装，不用现在打断阅读')}
        >
          {t('稍后')}
        </button>
        <button
          className="primary"
          onClick={onRestart}
          title={t('关闭应用，静默安装新版本并重新启动')}
        >
          {t('立刻重启')}
        </button>
      </div>
    </div>
  )
}
