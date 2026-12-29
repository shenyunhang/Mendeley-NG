import { useEffect, useMemo, useRef, useState } from 'react'
import type { FtStatus, Language, SkyMode, Theme, UpdateState } from '../../shared/types'
import { DEFAULT_PDF_TEMPLATE, SKY_MODES } from '../../shared/types'
import { LANGUAGE_LABEL, SKY_MODE_LABEL } from '../lib/i18n'
import { PAGE_BUDGET_FIELD_CAP, pendingBudgetChange } from '../lib/pageBudgetCommit'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import { SHORTCUT_ACCESSIBLE_KEYS, shortcutRows } from '../lib/shortcutHelp'
import { citeStyleHint, DEFAULT_CITE_STYLE, isCiteStyle } from '../lib/cite'
import { formatFullTextPageBudget, isFullTextAllPages } from '../../shared/fullTextPages'
import { updateActionFor } from '../lib/updateAction'
import { menuDisabledHint, menuItemTitle } from '../lib/menuDisabledHint'
import { updateLine } from '../lib/updateText'
import CopyValueButton from './CopyValueButton'
import { useI18n } from '../lib/i18nContext'
import { useDialogFocus } from '../lib/hooks/useDialogFocus'
import { useVeilArm } from '../lib/hooks/useVeilArm'
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isComposingKey } from '../lib/compositionKey'
import logoUrl from '../../assets/logo.svg'

interface Props {
  theme: Theme
  skyMode: SkyMode
  language: Language
  fontSize: number
  pdfDir: string
  nameTemplate: string
  citeStyle: string
  /** Whether a pull happens on its own at start-up.  Off still leaves the
   *  同步云端 button, and saying so is the point: a switch whose other
   *  position nobody can describe is a switch nobody can decide about. */
  syncOnStart: boolean
  /** Whether a manual pull also brings down the PDFs this disk is missing. */
  syncPdfsOnSync: boolean
  /** A pull already in flight: the full resync must not start a second one. */
  syncBusy: boolean
  /** A full pull asked for from the section that explains what syncing does. */
  onFullResync: () => void
  /** A failed clipboard write needs the same actionable line as every other
   *  short local command. The sheet has no error banner of its own. */
  onErr: (message: string) => void
  /** Full-text index state, shown rather than described: whether the index
   *  exists is the one thing that decides whether the page budget matters. */
  ft: FtStatus | null
  ftPages: number
  version: string
  /** The section to open on, when something other than the settings sheet
   *  itself sent the reader here.  A sheet that always opens at the top makes
   *  "去设置里改" into a hunt: the row is four screens down a scrolling box,
   *  and a reader who was told one number is the answer will not recognise it
   *  when they finally scroll past it. */
  focus?: string | null
  /** What the updater is doing, so the two versions can be compared here
   *  rather than in a toolbar line that vanishes. */
  upd?: UpdateState | null
  onCheckUpdate?: () => void
  onDownloadUpdate?: () => void
  onInstallUpdate?: () => void
  onClose: () => void
  onTheme: (t: Theme) => void
  onSkyMode: (mode: SkyMode) => void
  onLanguage: (language: Language) => void
  onFont: (n: number) => void
  onPickPdfDir: () => void
  onNameTemplate: () => void
  onCiteStyle: (s: string) => void
  onSyncOnStart: (v: boolean) => void
  onSyncPdfsOnSync: (v: boolean) => void
  onFtPages: (n: number) => void
}

/**
 * Everything the app remembers, in one place.
 *
 * It used to be spread over four corners of the toolbar — the theme behind an
 * icon, the font behind two A's, the PDF directory and the naming template
 * behind two more buttons in the pane header — which meant a new user had to
 * be told where to look rather than being able to look.
 */
export default function Settings({
  theme,
  skyMode,
  language,
  fontSize,
  pdfDir,
  nameTemplate,
  citeStyle,
  syncOnStart,
  syncPdfsOnSync,
  syncBusy,
  ft,
  ftPages,
  version,
  focus,
  upd,
  onCheckUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onClose,
  onTheme,
  onSkyMode,
  onLanguage,
  onFont,
  onPickPdfDir,
  onNameTemplate,
  onCiteStyle,
  onSyncOnStart,
  onSyncPdfsOnSync,
  onFullResync,
  onErr,
  onFtPages
}: Props) {
  const t = useI18n()
  // the page budget is applied on blur rather than on every keystroke: each
  // change drops the index, and an index dropped per digit is not a setting.
  // The field holds a word for the all-pages budget, not the number 0, so the
  // default reads as an answer rather than as a malformed input.
  const [pages, setPages] = useState(() =>
    formatFullTextPageBudget(ftPages, t('全部'))
  )
  /** A field the reader is still typing in must not be reset underneath
   *  them, but a value that arrived late (or a language change) has to. The
   *  sheet used to initialise once: when the config read finished after the
   *  sheet opened, it showed the default rather than the saved budget, and
   *  switching to English left the Chinese word 全部 in the box. */
  const [pagesDirty, setPagesDirty] = useState(false)
  useEffect(() => {
    if (pagesDirty) return
    setPages(formatFullTextPageBudget(ftPages, t('全部')))
  }, [ftPages, t, pagesDirty])
  /** A ref, not the state, is what the exit path reads: setState is async and
   *  a close in the same commit must see whether the text was already sent. */
  const dirtyRef = useRef(false)
  const pendingRef = useRef({ raw: pages, applied: ftPages, label: t('全部'), onFtPages })
  pendingRef.current = { raw: pages, applied: ftPages, label: t('全部'), onFtPages }
  // Closing the sheet is the last chance to apply an edit that never blurred.
  // The in-sheet paths commit first; this covers an unmount nobody owns, such
  // as an error boundary taking the pane down.
  useEffect(() => () => {
    if (!dirtyRef.current) return
    dirtyRef.current = false
    const p = pendingRef.current
    const { applied, changed } = pendingBudgetChange(p.raw, p.applied, p.label)
    if (changed) p.onFtPages(applied)
  }, [])
  const sheet = useRef<HTMLDivElement>(null)
  // Opening on the sheet itself lets a screen reader announce the dialog's
  // name before its first command, and the first Tab then walks the controls
  // from the top. Every other dialog passes a control it needs opened on.
  useDialogFocus(sheet, sheet)
  const canDismiss = useVeilArm()

  // Scrolls to the section that was asked for.  It cannot be done by id: the
  // sections are headings in a scrolling box and there is nowhere to put an
  // anchor that does not move the layout.  Read from the live box rather than
  // from a map of names, so a section that is renamed cannot leave the reader
  // at the top of a sheet that claims to have taken them somewhere.
  useEffect(() => {
    if (!focus) return
    // The caller names the section in Chinese, which is also the translation
    // key. Translate that name too, or switching language would leave a
    // "go to settings" jump looking for a heading that is no longer there.
    const sec = [...(sheet.current?.querySelectorAll('.set-sec') ?? [])].find(
      (s) => (s.textContent ?? '').trim() === t(focus)
    )
    sec?.scrollIntoView({ block: 'start' })
  }, [focus, t])

  const pending = pendingBudgetChange(pages, ftPages, t('全部'))
  const ftPagesAtCap = atInputCap(pages, PAGE_BUDGET_FIELD_CAP)
  const ftPagesCapMessage = useMemo(
    () => inputCapMessage(t, t('这段内容'), PAGE_BUDGET_FIELD_CAP),
    [t]
  )
  const commit = () => {
    if (!dirtyRef.current) return
    dirtyRef.current = false
    setPages(pending.shown)
    setPagesDirty(false)
    // Leaving the field after Enter used to commit a second time. The guard
    // refused it with "still in progress", and a change to the same value
    // drops the index again. Only a value that is actually different is a
    // change worth sending up.
    if (pending.changed) onFtPages(pending.applied)
  }
  /** Every close that starts inside the sheet commits before it goes, so a
   *  value typed and never blurred is not silently discarded. */
  const close = () => {
    commit()
    onClose()
  }

  // updateLine returns a key + vars now; render it through the translator so
  // the about panel and the status bar agree in both languages.
  const update = updateLine(upd, version)
  const updAction = updateActionFor(upd)

  /** Shortcuts that already work, listed where someone who wonders "is there
   *  a faster way" would look. A shortcut nobody can find is a feature that
   *  does not exist. */
  const shortcuts = useMemo(() => shortcutRows(t), [t])
  // The toolbar's picker already carried the sample of the chosen style.
  // Here the same six options were a blind choice until the reader went
  // back to the bar and hovered it.
  const citeHint = useMemo(
    () => citeStyleHint(t, isCiteStyle(citeStyle) ? citeStyle : DEFAULT_CITE_STYLE),
    [t, citeStyle]
  )

  return (
    <div
      className="modal-veil"
      onPointerDown={(e) => {
        if (canDismiss() && e.target === e.currentTarget) close()
      }}
    >
      <div
        className="modal settings"
        ref={sheet}
        tabIndex={-1}
        data-focus={focus ?? undefined}
        role="dialog"
        aria-modal="true"
        aria-keyshortcuts="Escape"
        aria-labelledby="settings-dialog-title"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head" id="settings-dialog-title">{t('设置')}</div>

        <div className="set-sec" role="heading" aria-level={2}>{t('外观')}</div>
        <div className="set-row" role="group" aria-labelledby="settings-theme">
          <span className="set-key" id="settings-theme">{t('主题')}</span>
          <button
            aria-pressed={theme === 'dark'}
            className={theme === 'dark' ? 'primary' : ''}
            onClick={() => onTheme('dark')}
          >
            {t('深色')}
          </button>
          <button
            aria-pressed={theme === 'light'}
            className={theme === 'light' ? 'primary' : ''}
            onClick={() => onTheme('light')}
          >
            {t('浅色')}
          </button>
          <button
            aria-pressed={theme === 'system'}
            className={theme === 'system' ? 'primary' : ''}
            onClick={() => onTheme('system')}
            title={t('深浅色与强调色都跟着系统设置变化')}
          >
            {t('跟随系统')}
          </button>
        </div>
        <div className="set-row" role="group" aria-labelledby="settings-sky-mode">
          <span className="set-key" id="settings-sky-mode">{t('星空背景')}</span>
          {SKY_MODES.map((mode) => (
            <button
              key={mode}
              aria-pressed={skyMode === mode}
              className={skyMode === mode ? 'primary' : ''}
              onClick={() => onSkyMode(mode)}
            >
              {SKY_MODE_LABEL[language][mode]}
            </button>
          ))}
        </div>
        <div className="set-row" data-lang-row role="group" aria-labelledby="settings-language">
          <span className="set-key" id="settings-language">{t('语言')}</span>
          <button
            data-lang="zh"
            aria-pressed={language === 'zh'}
            className={language === 'zh' ? 'primary' : ''}
            onClick={() => onLanguage('zh')}
          >
            {LANGUAGE_LABEL.zh}
          </button>
          <button
            data-lang="en"
            aria-pressed={language === 'en'}
            className={language === 'en' ? 'primary' : ''}
            onClick={() => onLanguage('en')}
          >
            {LANGUAGE_LABEL.en}
          </button>
        </div>
        <div className="set-row">
          <span className="set-key">{t('字号')}</span>
          <button
            onClick={() => onFont(fontSize - 1)}
            title={t('缩小界面字号')}
            aria-label={t('缩小界面字号')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.smallerFont}
          >
            A−
          </button>
          <span className="set-val" role="status" aria-live="polite">{fontSize}px</span>
          <button
            onClick={() => onFont(fontSize + 1)}
            title={t('放大界面字号')}
            aria-label={t('放大界面字号')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.largerFont}
          >
            A＋
          </button>
          <span className="set-note">{t('只影响界面，不影响 PDF 的清晰度')}</span>
        </div>

        <div className="set-sec" role="heading" aria-level={2}>{t('文件')}</div>
        <div className="set-row">
          <span className="set-key">{t('PDF 目录')}</span>
          <span className="set-path" title={pdfDir || t('未设置')}>
            {pdfDir || t('未设置')}
          </span>
          {/* These two values are clipped to the sheet's width. The folder is
              needed in a file manager and the template in a rename script,
              and 选择… / 修改… both change the setting instead of copying it. */}
          {pdfDir && (
            <CopyValueButton
              value={pdfDir}
              failure="复制失败"
              label="把当前 PDF 目录的完整路径复制到剪贴板"
              onErr={onErr}
            />
          )}
          <button onClick={onPickPdfDir}>{t('选择…')}</button>
        </div>
        <div className="set-row">
          <span className="set-key">{t('命名模板')}</span>
          <span className="set-path" title={nameTemplate || DEFAULT_PDF_TEMPLATE}>
            {nameTemplate || DEFAULT_PDF_TEMPLATE}
          </span>
          <CopyValueButton
            value={nameTemplate || DEFAULT_PDF_TEMPLATE}
            failure="复制失败"
            label="把当前命名模板复制到剪贴板"
            onErr={onErr}
          />
          <button onClick={() => { commit(); onNameTemplate() }}>{t('修改…')}</button>
        </div>
        <div className="set-note">
          {t('可用')} {'{title} {year} {authors} {journal} {key} {type} {doi}'}
        </div>
        <div className="set-row">
          <span className="set-key">{t('引文样式')}</span>
          {/* The hint above already falls back to the default style; the
              control itself must read the same value or an out-of-domain
              config answer shows an empty picker next to a valid sample. */}
          <select aria-label={t('引文样式')} title={citeHint} value={isCiteStyle(citeStyle) ? citeStyle : DEFAULT_CITE_STYLE} onChange={(e) => onCiteStyle(e.target.value)}>
            <option value="author-year">{t('作者（年份）')}</option>
            <option value="authors">{t('全部作者')}</option>
            <option value="numeric">{t('编号')}</option>
            <option value="full">{t('完整条目')}</option>
            <option value="key">{t('BibTeX key')}</option>
            <option value="bibtex">{t('BibTeX 条目')}</option>
          </select>
        </div>

        <div className="set-sec" role="heading" aria-level={2}>{t('同步')}</div>
        <div className="set-row">
          <span className="set-key">{t('启动时')}</span>
          <label className="set-check">
            <input
              type="checkbox"
              checked={syncOnStart}
              onChange={(e) => onSyncOnStart(e.target.checked)}
            />
            {t('打开软件时自动同步一次')}
          </label>
        </div>
        <div className="set-note">
          {t('只拉增量，失败不出声；关掉就只有点「同步云端」时才同步。')}
        </div>
        <div className="set-row">
          <span className="set-key">{t('同步时')}</span>
          <label className="set-check">
            <input
              type="checkbox"
              checked={syncPdfsOnSync}
              onChange={(e) => onSyncPdfsOnSync(e.target.checked)}
            />
            {t('把云端有、本地没有的 PDF 一起下载下来')}
          </label>
        </div>
        <div className="set-note">
          {t('点「同步云端」或「重新全量同步」之后在后台三路并发下载；启动时的静默同步也会逐篇下载，占用带宽更小。两种都能随时停止。')}
        </div>
        <div className="set-row">
          <span className="set-key">{t('重新同步')}</span>
          <button
            data-full-resync
            disabled={syncBusy}
            aria-busy={syncBusy || undefined}
            title={menuItemTitle(
              t('忽略上次同步时间，重新拉全库；每次同步都会对账云端回收站'),
              menuDisabledHint(t, 'syncBusy'),
              syncBusy
            )}
            onClick={() => { commit(); onFullResync() }}
          >
            {syncBusy ? t('同步中…') : t('重新全量同步')}
            {/* A disabled button is not a focus stop, so its title never
                reaches the accessibility tree; the reason joins its name. */}
            <span className="sr-only">
              {syncBusy ? menuDisabledHint(t, 'syncBusy') : ''}
            </span>
          </button>
          <span className="set-note">{t('忽略上次同步时间，重新拉全库')}</span>
        </div>

        <div className="set-sec" role="heading" aria-level={2}>{t('全文检索')}</div>
        <div className="set-row">
          <span className="set-key">{t('每篇索引页数')}</span>
          <input
            id="settings-ft-pages"
            type="text"
            aria-label={t('每篇索引页数')}
            aria-describedby={ftPagesAtCap
              ? 'settings-ft-pages-note settings-ft-pages-cap-hint'
              : 'settings-ft-pages-note'}
            aria-keyshortcuts="Enter Escape"
            value={pages}
            maxLength={PAGE_BUDGET_FIELD_CAP}
            onChange={(e) => {
              dirtyRef.current = true
              setPagesDirty(true)
              setPages(clipInputText(e.target.value, PAGE_BUDGET_FIELD_CAP).text)
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              // Escape over a field with a change still in it commits first
              // and stops there: one key press answers one layer. With no
              // pending change it goes up to the window and closes the sheet.
              if (e.key === 'Escape' && dirtyRef.current) {
                // Enter already uses shouldCommitOnEnter; Escape used the
                // bare key, so a held Escape repeated commit() and blur(),
                // and a composition's cancelling Escape committed a value
                // that was not finished being typed.
                if (isComposingKey(e) || e.repeat) {
                  e.preventDefault()
                  e.stopPropagation()
                  return
                }
                e.preventDefault()
                e.stopPropagation()
                commit()
                return
              }
              // Enter also commits. Blur will fire afterwards if focus leaves
              // the field, but commit() refuses a run that is already clean,
              // so the second press is not a second index rebuild.
              // A composing Enter would commit an unfinished page budget and
              // start a full-text index rebuild on a half-typed value.
              if (shouldCommitOnEnter(e)) commit()
            }}
          />
          <span className="set-note" id="settings-ft-pages-note">
            {ft?.indexed
              ? isFullTextAllPages(ft.pages)
                ? t('已索引 {indexed} 篇，每篇全文；改动后需要重建', {
                    indexed: ft.indexed
                  })
                : t('已索引 {indexed} 篇，每篇前 {pages} 页；改动后需要重建', {
                    indexed: ft.indexed,
                    pages: ft.pages
                  })
              : t('还没建索引；改动后下次建索引生效')}
          </span>
          {ftPagesAtCap && (
            <span id="settings-ft-pages-cap-hint" className="cap-hint" aria-live="off">
              {ftPagesCapMessage}
            </span>
          )}
        </div>
        {pagesDirty && pending.changed && (
          <div className="set-pending" role="status">
            {t('改动还没生效，按 Enter 或点别处应用')}
          </div>
        )}
        <div className="set-note">
          {t('填「全部」索引整篇 PDF；也可以填 1–50 只索引前几页来省空间。前 3 页约 60 MB，全文约 293 MB。')}
        </div>

        <div className="set-sec" role="heading" aria-level={2}>{t('快捷键')}</div>
        <div className="shortcut-list" role="list" aria-label={t('快捷键')}>
          {shortcuts.map(([key, what]) => (
            <div className="shortcut-row" role="listitem" key={key}>
              <kbd>{key}</kbd>
              <span>{what}</span>
            </div>
          ))}
        </div>

        <div className="set-sec" role="heading" aria-level={2}>{t('关于')}</div>
        <div className="about">
          <img className="about-logo" src={logoUrl} alt="" width={56} height={56} />
          <div>
            <div>
              Mendeley NG {version}
              {/* A bug report needs the exact build, not a retyped one. */}
              <CopyValueButton
                value={version}
                failure="复制失败"
                label="把版本号复制到剪贴板"
                onErr={onErr}
              />
            </div>
            <div className="set-note">
              {t('Mendeley Desktop 1.19.8 的替代品，本地优先，高 DPI 原生正常。')}
            </div>
            {/* Both numbers, side by side.  A reader who was told a build is
                fixed needs to know whether the version in front of them is
                the fixed one or the one they reported, and that is a question
                about two versions, not one. */}
            <div className="about-upd">
              {update ? (
                // StatusBar's sr-only line already says one sentence per
                // phase (and assertive on error). This visible row carries
                // the downloading percent that changes on every push, so a
                // second live region here re-announced the whole sentence
                // and the button dozens of times in one background download.
                <span
                  className={upd?.phase === 'error' ? 'upd-line err' : 'upd-line'}
                  aria-live="off"
                >
                  {t(update.key, update.vars)}
                </span>
              ) : (
                <span className="upd-line">{t('当前 {version}', { version })}</span>
              )}
              <button
                disabled={updAction.disabled}
                aria-busy={updAction.disabled || undefined}
                title={menuItemTitle(
                  t('当前 {version}。启动时自动检查并在后台下载新版本，装好后询问是否重启', { version }),
                  menuDisabledHint(t, 'updateBusy'),
                  updAction.disabled
                )}
                onClick={() => {
                  if (updAction.intent === 'install') onInstallUpdate?.()
                  // An `available` answer is disabled while main is already
                  // downloading it; the branch is only a stray press's guard.
                  // An error needs a loud check instead of a download channel
                  // that would answer "已是最新版本" after a failed check.
                  else if (upd?.phase === 'available') onDownloadUpdate?.()
                  else if (updAction.intent === 'check') onCheckUpdate?.()
                }}
              >
                {t(updAction.labelKey, updAction.labelVars)}
                {/* A disabled button cannot be focused, so its title never
                    reaches a screen reader; the reason belongs in its name. */}
                <span className="sr-only">
                  {updAction.disabled ? menuDisabledHint(t, 'updateBusy') : ''}
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="modal-acts">
          <button className="primary" onClick={close}>
            {t('完成')}
          </button>
        </div>
      </div>
    </div>
  )
}
