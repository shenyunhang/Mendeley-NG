import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { PickedImportPdf } from '../../shared/importFileRules'
import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { FAILURE, ignoreFailure } from '../../shared/failures'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import {
  PROJECT_URL,
  type Doc,
  type FtStatus,
  type SavedView,
  type Theme,
  type UpdateState
} from '../../shared/types'
import { CommandIcon } from './CommandIcon'
import ColumnPicker from './ColumnPicker'
import FilterMenu from './FilterMenu'
import TitleBar, { TitleBarControls } from './TitleBar'
import MenuButton, { type MenuItem } from './MenuButton'
import SortMenu from './SortMenu'
import { citeStyleHint, citeStyleOptions, isCiteStyle, type CiteStyle } from '../lib/cite'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { duplicateGroupsFor } from '../lib/duplicateScan'
import { EXPORT_FORMAT_LABEL, exportFormatTitle } from '../lib/exportFormatTitles'
import { menuDisabledHint } from '../lib/menuDisabledHint'
import { FULL_TEXT_TOGGLE_KEYS, fullTextToggleView } from '../lib/fullTextToggle'
import type { Entry } from '../lib/import'
import type { ColKey, SortKey } from '../lib/columns'
import type { ListFilter } from '../lib/filters'
import { type SearchScope } from '../lib/searchScope'
import { scopeOptions, scopeSelectHint } from '../lib/scopeOptions'
import { shouldClearSearchBox } from '../lib/paneFilterInput'
import { searchBoxTitle, searchPlaceholderKey } from '../lib/recentSearches'
import { updateActionFor } from '../lib/updateAction'
import { updateCheckAnswer, updateInstallAnswer } from '../lib/updateAnswer'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import type { FtStatusReadEpoch } from '../lib/ftStatusRead'
import { LIBRARY, type View } from '../lib/view'
import { useI18n } from '../lib/i18nContext'
import { failureDetail, friendlyError } from '../lib/actionFailure'
import { raceWithTimeout, unresponsiveIpcError } from '../lib/ipcTimeout'
import { createPressClaim } from '../lib/pressClaim'
import { userDialogAnswer } from '../lib/dialogAnswer'
import { createTokenAnswerScope, tokenAnswerIntent, type TokenAnswerIntent } from '../lib/tokenAnswer'
import { IPC_STATUS_TIMEOUT_MS } from '../lib/timing'

export interface ToolbarProps {
  /** Focused by Ctrl+F from wherever the reader is typing. */
  searchRef: RefObject<HTMLInputElement>

  // Keeping: the only commands on this bar that need the network.
  busy: boolean
  onSync: (full: boolean) => void
  upd: UpdateState | null
  onSettings: () => void
  /** Reopen the first-run guide. Choosing offline use once used to leave no
   *  way back to connecting an account for a non-empty library. */
  onSetup: () => void
  onImportRefs: (entries: Entry[]) => void
  /** PDFs chosen in the same dialog as a bibliography file. They are created
   *  from the file itself, so they never appear in the import preview. */
  onImportPdfs: (pdfs: PickedImportPdf[]) => Promise<void>
  /** The same file dialog, shared with the empty-library call to action. */
  onImportFiles: () => void
  onExportBib: () => void
  onExportRis: () => void
  onExportEndnote: () => void
  /** Notes are exported separately: they are not on a `Doc`, no bibliography
   *  format carries them, and Mendeley has nowhere to keep a copy. */
  onExportNotes: () => void
  canExportNotes: boolean
  /** The same for highlights and their notes, which live in their own store
   *  and are the other half of what cannot be fetched again. */
  onExportAnnotations: () => void
  canExportAnnotations: boolean
  /** All of it at once, into one folder: the way out, as one action. */
  onLeave: () => void
  /** A second export cannot be started while one is choosing a folder,
   *  planning or copying: the main process only tracks one run at a time. */
  leaveBusy: boolean
  /** A native save dialog is open for one of the file exports. Its duration
   *  is the reader's decision, so it gets a busy state rather than a clock. */
  exportBusy: boolean

  /**
   * Reading is one of the two things the program is for, so it has a button
   * on the bar.  It did not used to: find, outline and annotations all lived
   * inside the viewer, and the bar — which is how the program says what it
   * thinks it is for — had none of them.
   */
  canRead: boolean
  onRead: () => void

  // Getting things back out of the library.
  docs: Doc[]
  filtered: Doc[]
  target: Doc[]
  /** Only the rows the reader actually picked. `target` falls back to the
   *  whole view for export, which would put the whole view on the clipboard. */
  citationTarget: Doc[]
  onCopyCitation: () => void
  citeStyle: CiteStyle
  onCiteStyle: (s: CiteStyle) => void

  // Finding.
  view: View
  onView: (v: View) => void
  query: string
  /** The list is one keystroke behind the box while a big library is being
   *  matched. Saying so keeps the short wait from reading as a wrong count. */
  searching?: boolean
  onQuery: (q: string) => void
  /** Which fields this search is limited to. A native select, not a card:
   *  it adds no second input to the bar and no layer to the Esc stack. */
  scope: SearchScope
  onScope: (s: SearchScope) => void
  ftQuery: string
  onFtQuery: (q: string) => void
  /** Settled terms from earlier sessions, offered by the box as suggestions.
   *  Bounded and sanitised in useConfig, so this is only ever short text. */
  recentSearches: string[]
  onClearRecentSearches: () => void
  /** End the search: empty the box and come back out of full-text mode.
   *  Folders and filters are not touched — they are not in this box. */
  onClearSearch: () => void
  onFtStatus: (s: FtStatus) => void
  /** The one-off status read this button starts must claim the same epoch as
   *  the four other status doors: an index build's progress that lands while
   *  the read is in flight is newer, and a stale "not indexed" answer must
   *  not put itself over a running index. */
  statusReadEpoch: FtStatusReadEpoch
  filters: ListFilter[]
  filterCounts: Record<ListFilter, number>
  onToggleFilter: (k: ListFilter) => void
  onClearFilters: () => void
  // Which card is open stays with the window, not with this row.  Esc closes
  // one thing per press and in a fixed order — the sheet, then the columns,
  // then the sorting, then the filters, then the selection — and that order
  // is a property of the window: a row that dismissed its own card without
  // knowing what was stacked above it would close two layers on one key.
  showFilters: boolean
  onShowFilters: (v: boolean) => void
  showSort: boolean
  onShowSort: (v: boolean) => void
  showCols: boolean
  onShowCols: (v: boolean) => void
  sort: { key: SortKey; dir: 1 | -1 }
  onSort: (k: SortKey) => void
  cols: ColKey[]
  onCols: (c: ColKey[]) => void
  views: SavedView[]
  onSaveView: () => void
  onApplyView: (v: SavedView) => void
  onDeleteView: (id: string) => void

  // Incidental, and kept off the bar for that reason.
  onUndo: () => void
  undoLabel: string | null
  /** A rollback holds cloud calls for a while; the menu says so instead of
   *  offering the next undo while the previous one is still running. */
  undoing: boolean
  onNotes: () => void
  onTrash: () => void
  canSaveSearch: boolean
  onSaveSearch: () => void
  /** One bounded full-library pass over the cited-by sources whose local
   *  slots have not answered yet. The progress bar belongs to App. */
  citationRefreshBusy: boolean
  onRefreshCitationCounts: () => void
  onErr: (m: string) => void

  // How it looks.
  fontSize: number
  onFont: (d: number) => void
  theme: Theme
  onTheme: () => void
  onThemeSystem: () => void
}

/**
 * The single row of commands across the top.
 *
 * It is its own component because it is a quarter of the window's markup and
 * because nothing below it needs to know a button was pressed.  Which of its
 * three cards is open is *not* its own state, for the reason given against
 * those props.
 *
 * Everything it acts on is handed to it as a callback.  That is a long list,
 * and it is long because a toolbar is nothing but ways to start something —
 * it is not passing state down only to have it passed back up.
 */
export default memo(function Toolbar(p: ToolbarProps) {
  const t = useI18n()
  // Three labels that only change with the language, not with the query that
  // re-renders this bar on every keystroke.
  const citeOptions = useMemo(() => citeStyleOptions(t), [t])
  const citeHint = useMemo(() => citeStyleHint(t, p.citeStyle), [t, p.citeStyle])
  const scopeChoices = useMemo(() => scopeOptions(t), [t])
  // The narrow select clips its longer English labels, so the tooltip names
  // the value that is actually selected as well as what the control is for.
  const scopeHint = useMemo(() => scopeSelectHint(t, p.scope), [t, p.scope])
  // What the box looks in is decided by the scope selector and the 全文
  // button, so the tooltip follows them instead of promising every field.
  const searchTitle = useMemo(
    () => searchBoxTitle(t, p.view.kind, p.scope),
    [t, p.view.kind, p.scope]
  )
  /** The main process refuses a query past MAX_SEARCH_QUERY and answers with
   *  an empty result, which reads exactly like "this word is not in your
   *  library". Keep the box inside that ceiling and say what happened to the
   *  rest of a pasted paragraph. One dictionary lookup per language change. */
  const capMessage = useMemo(
    () => inputCapMessage(t, t('搜索词'), MAX_SEARCH_QUERY),
    [t]
  )
  const filterBtn = useRef<HTMLButtonElement>(null)
  const sortBtn = useRef<HTMLButtonElement>(null)
  const colsBtn = useRef<HTMLButtonElement>(null)
  /** The toggle also starts a status read. Without a gate an eight-second
   *  wait could be started again and again from the same button, and a late
   *  error banner from a view the reader had already left sat over the
   *  library list until somebody found its × . */
  const [statusPending, setStatusPending] = useState(false)
  const toggleView = fullTextToggleView(statusPending, p.view.kind === 'fulltext')
  const viewKind = useRef(p.view.kind)
  viewKind.current = p.view.kind
  /** The token picker is opened from the setup menu, which can be reached
   *  from any view. Its answer starts a whole sync, so it must not land on
   *  the view the reader moved to while the native dialog was open. */
  const tokenScope = useRef(createTokenAnswerScope(p.view.kind))
  tokenScope.current.observe(p.view.kind, true)
  /** A toggle back and forth is a new context even though the kind on screen
   *  has come back to the same word. */
  const toggleGeneration = useRef(0)
  /** `statusPending` is committed after the press. Two presses in the same
   *  frame otherwise both start a status read, switch the view twice and
   *  advance the generation/epoch doors once too often. Only the arm that
   *  enters full text has an async body, so only that arm claims. */
  const toggleClaim = useRef(createPressClaim())

  /** The answer of the status read belongs to the view that asked, but the
   *  busy lock belongs to this bar for as long as it is mounted. Leaving the
   *  full-text pane during the eight-second ceiling made `belongsHere()`
   *  false in the `finally`, so `statusPending` never came back: the toggle
   *  stayed disabled and `aria-busy` never dropped when the reader returned,
   *  and the only button that could start a releasing read was that toggle.
   *  Releasing on the view change is safe because a second press takes a new
   *  generation, which keeps the older read's `finally` out of its lock. */
  useEffect(() => {
    if (p.view.kind !== 'fulltext') setStatusPending(false)
    // Leaving the pane retires the in-flight read's claim too. Swap the
    // instance rather than releasing it: the old finally carries its own
    // local claim, so it cannot unlock a press the reader made afterwards.
    if (p.view.kind !== 'fulltext') toggleClaim.current = createPressClaim()
  }, [p.view.kind])

  const searching = p.view.kind === 'fulltext' ? p.ftQuery : p.query
  const atCap = atInputCap(searching, MAX_SEARCH_QUERY)
  // In full-text mode the × is offered with an empty box too: what is being
  // left is the mode, and the way out of it used to be finding the same
  // toggle that got in.
  const showClear = p.view.kind === 'fulltext' || searching.length > 0
  const clearLabel = t(
    p.view.kind === 'fulltext' ? '退出全文搜索，回到书目字段' : '清空搜索'
  )

  /** What is left here is what has no home of its own.  It used to hold eight
   *  items, four of which were only here because nothing had claimed them:
   *  adding by identifier is another way of importing, importing a token is
   *  what makes syncing possible, and checking for updates and opening the
   *  project page are both about this program rather than about the library.
   *  A menu called 更多 grows by admitting that a command had nowhere to go,
   *  so the four that did have somewhere went there. */
  const more: MenuItem[] = useMemo(() => [
    {
      label: t('查重'),
      disabled: !p.docs.length,
      disabledHint: menuDisabledHint(t, 'noDocs'),
      title: t('按 DOI / arXiv id / 标题找重复条目'),
      // The scan is asked for on the press, not while building this menu,
      // and answered from the last version of the library on a second press.
      run: () => p.onView({ kind: 'dupes', groups: duplicateGroupsFor(p.docs) })
    },
    {
      label: t('全部标注'),
      title: t('列出全部标注，跨所有文献，点一条直接翻到那一页'),
      run: () => void p.onNotes()
    },
    {
      label: t('回收站'),
      title: t('浏览回收站并恢复'),
      run: () => void p.onTrash()
    },
    {
      label: t('保存搜索'),
      disabled: !p.canSaveSearch,
      disabledHint: menuDisabledHint(t, 'noSavedSearch'),
      title: t('把当前的文件夹 + 搜索词 + 筛选存成一个虚拟文件夹'),
      run: p.onSaveSearch
    },
    {
      label: t('清空最近的搜索'),
      disabled: !p.recentSearches.length,
      disabledHint: menuDisabledHint(t, 'noRecentSearches'),
      title: t('不再把用过的搜索词显示成建议'),
      run: p.onClearRecentSearches
    },
    {
      label: p.citationRefreshBusy ? t('刷新中…') : t('刷新被引次数'),
      disabled: p.citationRefreshBusy,
      disabledHint: menuDisabledHint(t, 'refreshBusy'),
      title: t('按 DOI 补查三种来源的被引次数；已查过的来源不会重复请求'),
      run: p.onRefreshCitationCounts
    },
    { sep: true },
    {
      label: p.undoing
        ? t('撤销中…')
        : p.undoLabel ? t('撤销：{label}', { label: p.undoLabel }) : t('撤销'),
      disabled: !p.undoLabel || p.undoing,
      disabledHint: menuDisabledHint(t, p.undoing ? 'undoBusy' : 'noUndo'),
      // The label names the batch this press would reverse. A long one is
      // clipped in the menu, so the tooltip has to carry the same sentence
      // or the reader cannot tell what is about to be undone.
      title: p.undoLabel
        ? t('撤销：{label}  (Ctrl+Z)', { label: p.undoLabel })
        : t('撤销上一次批量操作  (Ctrl+Z)'),
      keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.undo,
      run: () => p.onUndo()
    },
    { sep: true },
    {
      label: t('缩小界面字号'),
      title: t('当前 {size}px；与 Ctrl+- 相同', { size: p.fontSize }),
      keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.smallerFont,
      run: () => p.onFont(-1)
    },
    {
      label: t('放大界面字号'),
      title: t('当前 {size}px；与 A+ / Ctrl+= 相同', { size: p.fontSize }),
      keyshortcuts: SHORTCUT_ACCESSIBLE_KEYS.largerFont,
      run: () => p.onFont(1)
    },
    {
      label: p.theme === 'dark' ? t('切到浅色主题') : t('切到深色主题'),
      title: t('切换界面主题，原生滚动条和窗口控制按钮也跟着变'),
      run: () => p.onTheme()
    },
    {
      label: t('跟随系统主题'),
      title: t('深浅色与强调色都跟着系统设置变化'),
      run: () => p.onThemeSystem()
    },
    {
      label: t('{filtered} / {total} 篇', {
        filtered: p.filtered.length,
        total: p.docs.length
      }),
      note: true,
      title: t('当前筛选结果 / 库内总数')
    }
  ], [
    t, p.docs, p.filtered.length, p.docs.length, p.undoing, p.undoLabel, p.fontSize,
    p.theme, p.recentSearches.length, p.canSaveSearch, p.citationRefreshBusy,
    p.onView, p.onNotes, p.onTrash, p.onSaveSearch, p.onClearRecentSearches,
    p.onRefreshCitationCounts, p.onUndo, p.onFont, p.onTheme, p.onThemeSystem
  ])

  /** The two ways a paper arrives, under the word that already covers both.
   *  Adding by identifier used to sit two menus away from the button called
   *  导入文献 while being the same job without a file — and it is the one a
   *  reader who has no PDF yet needs first. A picked PDF takes the same path
   *  as a dropped one; only the bibliography formats need the preview. */
  const imports: MenuItem[] = useMemo(() => [
    {
      label: t('导入文件…'),
      title: t('导入 BibTeX / RIS / EndNote XML / PDF'),
      run: () => p.onImportFiles()
    },
    {
      label: t('按标识符添加…'),
      title: t('按 DOI / arXiv id / 标题添加条目，不需要 PDF'),
      run: () => p.onView({ kind: 'add' })
    }
  ], [t, p.onImportFiles, p.onView])

  /** The program itself: how it is set up, whether it is current, and where
   *  it lives.  These four were in 更多 for want of anywhere else, not because
   *  they belong beside 查重 and 回收站.  The settings panel already carries a
   *  同步 section and its own update button, which is exactly where somebody
   *  who has just found out that they have no token goes looking. */
  const setup: MenuItem[] = useMemo(() => [
    {
      label: t('设置…'),
      title: t('主题、字号、PDF 目录、命名模板、全文索引'),
      run: () => p.onSettings()
    },
    {
      label: t('接入 Mendeley 账号…'),
      title: t('重新打开接入引导：授权并接入、选一个已有的授权文件，或继续离线使用'),
      run: () => p.onSetup()
    },
    {
      label: t('导入授权文件…'),
      title: t('选一份已有的授权文件，用来接入你的 Mendeley 账号'),
      run: () => {
        const from = tokenScope.current.read()
        const act = (intent: TokenAnswerIntent, failure: unknown) => {
          if (!tokenScope.current.mayReport(from)) return
          if (intent === 'sync') return p.onSync(false)
          if (intent === 'silent') return
          p.onErr(friendlyError(failure, t('导入授权文件失败'), t))
        }
        void userDialogAnswer(window.api.importToken())
          .then((r) => act(tokenAnswerIntent(r), r?.error))
          .catch((e) => act('report', e))
          // The reporter composes the failure sentence with a translator.
          // If that arm itself throws, name the derived tail instead of
          // letting the window's unhandledrejection gate show a second,
          // unrelated banner.
          .catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
      }
    },
    { sep: true },
    {
      // The download no longer needs a press: main starts it as soon as a
      // version is found.  What this item offers at the end is the restart,
      // which is the one thing that must not happen unasked.
      label:
        p.upd?.phase === 'downloaded'
          ? t('重启并安装 {version}', { version: p.upd.version ?? '' })
          : t(updateActionFor(p.upd).labelKey, updateActionFor(p.upd).labelVars),
      // The settings sheet and this menu share one rule: `available` means
      // the download is already under way, so neither copy offers a press
      // that would answer `{ ok: true }` without starting anything. It also
      // owns the wording, so a disabled 检查更新 says 检查中… here as it does
      // on the button in 设置, and the reason replaces the promise in the
      // tooltip and in the accessible name of the off item.
      disabled: updateActionFor(p.upd).disabled,
      disabledHint: menuDisabledHint(t, 'updateBusy'),
      title: p.upd?.current
        ? t('当前 {version}。启动时自动检查并在后台下载新版本，装好后询问是否重启', {
            version: p.upd.current
          })
        : t('启动时自动检查并在后台下载新版本，装好后询问是否重启'),
      run: () => {
        // Neither channel rejects on failure: checkUpdate resolves with
        // `{ error }`, installUpdate with `{ ok: false }`. A bare .catch()
        // therefore left the most common outcome of this menu item silent,
        // while the Settings entry already showed the actionable line.
        const installing = p.upd?.phase === 'downloaded'
        const what = t(installing ? '安装更新' : '检查更新')
        // The native check and the restart can both be slow. The same scope
        // the token picker already owns keeps their answer off a view the
        // reader moved to while the round trip was out: an update failure
        // banner belongs to the surface that asked for the update.
        const from = tokenScope.current.read()
        const call = installing
          ? updateInstallAnswer(window.api.installUpdate()).then((r) => (r.ok ? null : r))
          : updateCheckAnswer(window.api.checkUpdate()).then((r) => r.error ?? null)
        void call
          .then((failure) => {
            if (!tokenScope.current.mayReport(from)) return
            if (failure) p.onErr(friendlyError(failure, what, t))
          })
          .catch((e) => {
            if (!tokenScope.current.mayReport(from)) return
            p.onErr(friendlyError(e, what, t))
          })
          .catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
      }
    },
    {
      // the ↗ is the whole warning: this one leaves the app, which none of
      // the others do, and a menu item that opens a browser without saying so
      // is a surprise rather than a convenience
      label: t('项目主页 ↗'),
      title: t('在默认浏览器里打开 GitHub 仓库：说明、源码、更新日志'),
      run: () => {
        // This local channel has a ceiling, so its failure line can still be
        // out when the reader has moved to another view. The two other
        // answer arms of this menu read tokenScope before their round trip.
        const from = tokenScope.current.read()
        void runBoundAcknowledgedAction(
          () => window.api.openExternal(PROJECT_URL),
          '打开项目主页失败', t, (message) => {
            if (!tokenScope.current.mayReport(from)) return
            p.onErr(message)
          }
        )
      }
    }
  ], [t, p.upd, p.onSettings, p.onSetup, p.onSync, p.onErr])

  /** The export card is built from the same stable pieces as the three
   *  named menus. It used to be an array literal in the JSX, so every
   *  keystroke in the search box allocated the whole card again even though
   *  not one of those six entries depends on the query. */
  const exports: MenuItem[] = useMemo(() => [
    {
      label: EXPORT_FORMAT_LABEL.bib,
      disabled: p.exportBusy,
      title: exportFormatTitle('bib', p.exportBusy, t),
      run: p.onExportBib
    },
    {
      label: EXPORT_FORMAT_LABEL.ris,
      disabled: p.exportBusy,
      title: exportFormatTitle('ris', p.exportBusy, t),
      run: p.onExportRis
    },
    {
      label: EXPORT_FORMAT_LABEL.endnote,
      disabled: p.exportBusy,
      title: exportFormatTitle('endnote', p.exportBusy, t),
      run: p.onExportEndnote
    },
    {
      label: t('笔记（Markdown）'),
      disabled: p.exportBusy || !p.canExportNotes,
      // said out loud because the disabled state alone does not say why:
      // a note is the one thing here with no other copy, so the way out
      // has to exist, and has to be visible even when there is nothing
      // to carry
      title: p.exportBusy
        ? t('上一次导出还在选择保存位置，选好或取消后可以再导出。')
        : p.canExportNotes
          ? t('笔记只存在本机，Mendeley 云端不保存，这是把它们带走的方式')
          : t('当前这些文献没有写笔记'),
      run: p.onExportNotes
    },
    {
      label: t('标注（Markdown）'),
      disabled: p.exportBusy || !p.canExportAnnotations,
      title: p.exportBusy
        ? t('上一次导出还在选择保存位置，选好或取消后可以再导出。')
        : p.canExportAnnotations
          ? t('高亮与批注按篇分组导出，带页码和被划的那句话')
          : t('当前这些文献没有任何标注'),
      run: p.onExportAnnotations
    },
    { sep: true },
    {
      // named by what the reader is really asking: not "导出" but "can I
      // take all of this somewhere else".  The count is in the label
      // because "整个库" would be a lie when a folder is selected, and a
      // menu item that silently exports something else than it says is
      // worse than one that never offers it.
      label:
        p.target.length === 0 || p.target.length === p.docs.length
          ? t('带走整个库…')
          : t('带走这 {n} 篇…', { n: p.target.length }),
      disabled: p.leaveBusy,
      title: p.leaveBusy
        ? t('上一次导出还在进行，可以在进度条上停止它')
        : t('书目（BibTeX + RIS + EndNote XML）、笔记、标注、PDF，一次写进一个文件夹，附一份说明哪个文件是什么、哪两样别处导入不了'),
      run: p.onLeave
    }
  ], [
    t, p.exportBusy, p.canExportNotes, p.canExportAnnotations, p.target.length,
    p.docs.length, p.leaveBusy, p.onExportBib, p.onExportRis, p.onExportEndnote,
    p.onExportNotes, p.onExportAnnotations, p.onLeave
  ])

  return (
    <div className="toolbar">
      <TitleBar />
      {/* Reading comes first because it is what the library was gathered for.
          Syncing used to own this spot and the highlight that went with it,
          which put the only action in the program that needs the network at
          the front of the bar. The button is a toggle: from the reader the
          very same press goes back to the table, so it stays enabled there
          even when no PDF is attached any more. */}
      {/* Colour alone cannot say that the whole window is in a mode. The
          same press also goes back to the table, so `aria-pressed` is the
          state a screen reader needs to hear while the label stays put. */}
      <button
        className={'reading-button' + (p.view.kind === 'reader' ? ' primary' : '')}
        onClick={p.onRead}
        aria-pressed={p.view.kind === 'reader'}
        disabled={p.view.kind !== 'reader' && !p.canRead}
        title={
          p.view.kind === 'reader'
            ? t('回到列表（Esc 也可以）')
            : t('把这篇 PDF 放到整个窗口里读（Esc 回到列表）')
        }
      >
        <CommandIcon name="read" />{t('阅读')}
      </button>
      <button
        className="command-sync"
        onClick={() => p.onSync(false)}
        disabled={p.busy}
        aria-busy={p.busy}
        title={t('从云端拉取上次同步之后新增和改动的文献；要重新读全库请用设置里的「重新全量同步」')}
      >
        {p.busy ? <span className="busy-dot" /> : <CommandIcon name="sync" />}
        <span className="command-label">{p.busy ? t('同步中…') : t('同步云端')}</span>
      </button>
      <MenuButton
        icon="export"
        label={p.exportBusy ? t('导出中…') : t('导出')}
        title={p.exportBusy
          ? t('上一次导出还在选择保存位置，选好或取消后可以再导出。')
          : t('把当前列表写成 BibTeX / RIS / EndNote XML，或把写在这里的笔记与标注导出成 Markdown；列表为空时导出整库')}
        disabledHint={!p.docs.length ? menuDisabledHint(t, 'noDocsToExport') : undefined}
        disabled={!p.docs.length}
        busy={p.exportBusy}
        items={exports}
      />
      <span className="cite-box">
        <button
          onClick={() => p.onCopyCitation()}
          disabled={!p.citationTarget.length}
          title={!p.citationTarget.length
            ? menuDisabledHint(t, 'noSelectionToCopy')
            : t('把选中条目的格式化引文复制到剪贴板  (Ctrl+Shift+C)')}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}
        >
          <CommandIcon name="cite" /><span className="command-label">{t('复制引文')}</span>
          {/* A disabled button is not a focus stop, so an external
              aria-describedby target is never reached. The reason joins the
              accessible name the way MenuButton's opener already does. */}
          {!p.citationTarget.length && (
            <span className="sr-only"> · {menuDisabledHint(t, 'noSelectionToCopy')}</span>
          )}
        </button>
        <select
          value={p.citeStyle}
          onChange={(e) => {
            const s = e.target.value
            if (!isCiteStyle(s)) return
            p.onCiteStyle(s)
          }}
          title={citeHint}
          aria-label={t('引文样式')}
          aria-describedby="cite-style-hint"
        >
          {citeOptions.map((c) => (
            <option key={c.key} value={c.key} title={c.sample}>
              {c.label}
            </option>
          ))}
        </select>
        {/* `aria-label` is the short name; the whole sentence, including the
            sample citation, still belongs in the accessibility tree. */}
        <span id="cite-style-hint" className="sr-only">{citeHint}</span>
      </span>

      <MenuButton
        icon="import"
        label={t('导入')}
        title={t('把条目弄进库里：读一个书目文件，或按 DOI / arXiv id / 标题添加（不需要 PDF）')}
        items={imports}
      />
      <div className="menu-btn">
        <button
          ref={filterBtn}
          className={p.filters.length ? 'primary' : ''}
          aria-haspopup="dialog"
          aria-expanded={p.showFilters}
          onClick={() => p.onShowFilters(!p.showFilters)}
          title={t('按星标 / 未读 / 有没有 PDF / 归没归文件夹来收窄列表')}
        >
          <CommandIcon name="filter" /><span className="command-label">{t('筛选')}</span>
          {p.filters.length ? t('（{n}）', { n: p.filters.length }) : ''}
        </button>
        {p.showFilters && (
          <FilterMenu
            anchor={filterBtn}
            on={p.filters}
            counts={p.filterCounts}
            onToggle={p.onToggleFilter}
            onClear={p.onClearFilters}
            onClose={() => p.onShowFilters(false)}
          />
        )}
      </div>
      <div className="menu-btn">
        <button
          ref={sortBtn}
          className={p.showSort ? 'primary' : ''}
          aria-haspopup="dialog"
          aria-expanded={p.showSort}
          onClick={() => p.onShowSort(!p.showSort)}
          title={t('按哪个字段排，以及从哪一头开始读')}
        >
          <CommandIcon name="sort" /><span className="command-label">{t('排序')}</span>
        </button>
        {p.showSort && (
          <SortMenu
            anchor={sortBtn}
            sort={p.sort}
            onPick={p.onSort}
            onClose={() => p.onShowSort(false)}
          />
        )}
      </div>
      <div className="menu-btn">
        <button
          ref={colsBtn}
          className={p.showCols ? 'primary' : ''}
          aria-haspopup="dialog"
          aria-expanded={p.showCols}
          onClick={() => p.onShowCols(!p.showCols)}
          title={t('选择要显示哪些列、按什么顺序，并可以存成视图')}
        >
          <CommandIcon name="columns" /><span className="command-label">{t('列')}</span>
        </button>
        {p.showCols && (
          <ColumnPicker
            anchor={colsBtn}
            cols={p.cols}
            onChange={p.onCols}
            views={p.views}
            onSaveView={p.onSaveView}
            onApplyView={p.onApplyView}
            onDeleteView={p.onDeleteView}
            onClose={() => p.onShowCols(false)}
          />
        )}
      </div>
      {/* the box and its × are one flex item on purpose: two of them would add
          a gap of their own and push the buttons at the far end of the bar */}
      <div className="search-wrap">
        <select
          className="scope-select"
          value={p.scope}
          onChange={(e) => p.onScope(e.target.value as SearchScope)}
          title={scopeHint}
          aria-label={t('搜索范围')}
          aria-describedby="scope-select-hint"
        >
          {scopeChoices.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {/* English long labels are clipped by the 84px selector; the whole
            sentence is still read by assistive technology. */}
        <span id="scope-select-hint" className="sr-only">{scopeHint}</span>
        {/* A native suggestion list, not another floating card: it follows
            the input's own focus and keyboard, adds no layer to the Esc
            stack, and is invisible when there is nothing to suggest. */}
        <datalist id="recent-searches">
          {p.recentSearches.map((term) => (
            <option key={term} value={term} />
          ))}
        </datalist>
        <CommandIcon name="search" />
        <input
          className={'search' + (showClear ? ' has-clear' : '')}
          list="recent-searches"
          ref={p.searchRef}
          // Without this the accessible name is the long two-sentence title,
          // which is a description of what is searched, not a label.
          aria-label={t('搜索文献')}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.searchBox}
          // The placeholder is the only guidance while the box is empty. It
          // follows the same scope and the same view precedence as the title
          // above, so it never promises fields this search will not read.
          placeholder={t(searchPlaceholderKey(p.view.kind, p.scope))}
          title={searchTitle}
          value={p.view.kind === 'fulltext' ? p.ftQuery : p.query}
          // The DOM cap stops ordinary typing and pasting; the pure rule is
          // the second line for a restored query or an IME value that arrives
          // whole. Both feed the same setter, so no extra state is needed.
          maxLength={MAX_SEARCH_QUERY}
          aria-describedby={atCap ? 'search-cap-hint' : undefined}
          onChange={(e) => {
            const setQuery = p.view.kind === 'fulltext' ? p.onFtQuery : p.onQuery
            setQuery(clipInputText(e.target.value, MAX_SEARCH_QUERY).text)
          }}
          onKeyDown={(e) => {
            // Same rule as the three pane filters: one Escape clears one box
            // and goes no further. An empty box let the key belong to the
            // overlay stack, so the clear branch must not claim it.
            if (shouldClearSearchBox(e, searching.length > 0)) {
              e.preventDefault()
              e.stopPropagation()
              p.onClearSearch()
            }
          }}
          // .has-clear makes room for the ×, so a long term does not run
          // underneath it; the state belongs in a class, not an inline style
        />
        {atCap && (
          // An inline chip, not a card hanging below the bar: .toolbar has
          // overflow-x: auto, which also clips overflow-y, so an absolutely
          // positioned descendant would be cut off by the scrolling row.
          // The chip takes its own width and the input gives way to it.
          <span
            id="search-cap-hint"
            className="cap-hint search-cap-hint"
            aria-live="off"
            title={capMessage}
          >
            {t('已达上限')}
            <span className="sr-only">{capMessage}</span>
          </span>
        )}
        {showClear && (
          <button
            className="search-clear"
            // aria-label overrides title as the accessible name, so a reader
            // in full-text mode must not be told this button clears a search
            // when it actually leaves full-text search altogether.
            title={clearLabel}
            aria-label={clearLabel}
            onClick={p.onClearSearch}
          >
            ×
          </button>
        )}
      </div>
      <button
        className={p.view.kind === 'fulltext' ? 'primary' : ''}
        disabled={statusPending}
        aria-busy={statusPending || undefined}
        // Colour alone cannot say that this is a mode the window is in. The
        // button changes where search looks, what Ctrl+F means and what Esc
        // leaves, so its pressed state belongs in the accessibility tree too.
        aria-pressed={p.view.kind === 'fulltext'}
        onClick={async () => {
          if (statusPending) return
          const next = p.view.kind !== 'fulltext'
          const mine = ++toggleGeneration.current
          const belongsHere = () => viewKind.current === 'fulltext' && toggleGeneration.current === mine
          p.onView(next ? { kind: 'fulltext' } : LIBRARY)
          if (next) {
            if (!toggleClaim.current.claim()) return
            const claim = toggleClaim.current
            // Carry the query over before the IPC: a failed ftStatus must not
            // leave the reader in body search with an empty query, nor surface
            // as an unhandled rejection from this async handler.
            if (!p.ftQuery.trim()) p.onFtQuery(p.query.trim())
            // A status read that never answers used to leave an existing
            // index looking like "还没有索引。" with no way to ask again.
            // The ceiling turns it into the normal error banner.
            setStatusPending(true)
            const statusClaim = p.statusReadEpoch.claim()
            try {
              // A local index status read has nothing to do with the
              // network; the neutral ceiling answers "try again" instead.
              const s = await raceWithTimeout(
                window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,
                () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
              )
              // The reader may have toggled straight back to the list. Both
              // the answer and the error belong to the view that asked.
              if (!belongsHere()) return
              // A build started in the panel, another status door or a
              // progress beat published in between has already observed the
              // epoch. `onFtStatus` is the hook's publisher, so letting this
              // older read through would make it the authority and reset the
              // twenty-step progress baseline to a stale snapshot.
              if (!p.statusReadEpoch.isCurrent(statusClaim)) return
              if (s) p.onFtStatus(s)
            } catch (e) {
              console.warn('[ft] status unavailable', failureDetail(e))
              if (belongsHere()) p.onErr(friendlyError(e, t('索引状态读取失败'), t))
            } finally {
              claim.release()
              // The try and catch arms already ask `belongsHere()`. Without
              // the same gate here, a late first read clears the pending flag
              // of the second read: the button unlocks and `aria-busy` drops
              // while its status request is still in flight, so a third
              // press can bypass the generation/epoch doors once.
              if (belongsHere()) setStatusPending(false)
            }
          }
        }}
        title={t(toggleView.titleKey)}
      >
        {toggleView.busy && <span className="busy-dot" />}
        {t('全文')}
      </button>
      {/* A disabled control is not a focus stop, so its tooltip and busy dot
          never reach a screen reader. The one whole sentence the other busy
          controls announce belongs in the accessibility tree too. */}
      <span className="sr-only" role="status">
        {toggleView.busy ? t(FULL_TEXT_TOGGLE_KEYS.reading) : ''}
      </span>
      {/* The empty middle is a drag handle; the window controls are pinned to
          the corner by CSS and the bar's right padding reserves their space.
          Font size, theme and 撤销 moved into 更多 to pay for this row, while
          the full resync sits with the other sync controls in the settings
          sheet; the count stays here because it is read at a glance, not
          behind a menu. */}
      <span className="grow" />
      <span
        className={'badge' + (p.searching ? ' badge-busy' : '')}
        aria-busy={p.searching || undefined}
        aria-live="off"
        title={p.searching ? t('正在按新关键词筛选…') : t('当前筛选结果 / 库内总数')}
      >
        {p.searching
          ? <><span className="busy-dot" />{t('正在筛选…')}</>
          : <>{p.filtered.length} / {p.docs.length}</>}
        {/* The visible badge is two numbers, and both change on every
            keystroke of the search box. A polite live region here queued one
            long sentence per key; the whole sentence stays in the title and
            in the sr-only text for a reader who navigates to the badge. */}
        <span className="sr-only">{t('当前筛选结果 / 库内总数')}</span>
      </span>
      <MenuButton
        icon="settings"
        label={t('设置')}
        title={t('主题、字号、PDF 目录、命名模板、全文索引；导入授权文件、检查更新与项目主页也在这里')}
        items={setup}
      />
      <MenuButton
        icon="more"
        label={t('更多')}
        title={t('查重、全部标注、回收站、保存搜索、撤销与字号主题')}
        items={more}
      />
      <TitleBarControls />
    </div>
  )
})
