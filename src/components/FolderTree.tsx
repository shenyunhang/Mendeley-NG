import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import ResultCapHint from './ResultCapHint'
import {
  FOLDER_NAME_CAP,
  FOLDER_RENAME_CAP_HINT_ID,
  clipFolderName,
  folderNameAtCap,
  folderNameCapMessage
} from '../lib/folderNameCap'
import type { Folder, SavedSearch } from '../../shared/types'
import { savedSearchTips } from '../lib/savedSearchTip'
import { createFolderLabelCache } from '../lib/folderRowLabels'
import { isSelfOrDescendant, type Tree } from '../lib/tree'
import { MAX_FOLDER_DEPTH } from '../lib/tree'
import { normaliseQuery } from '../lib/searchScope'
import { PANE_FILTER_CAP, clipPaneFilterText, paneFilterAtCap, shouldClearPaneFilter } from '../lib/paneFilterInput'
import { inputCapMessage } from '../lib/inputCeiling'
import { queryMatches } from '../lib/searchMatch'
import { rovingTreeId } from '../lib/treeRoving'
import { shouldHandoffFocus } from '../lib/focusTrap'
import { shouldAnswerRenameRequest } from '../lib/renameRequestOnce'
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isSingleEscapePress } from '../lib/compositionKey'
import { useI18n } from '../lib/i18nContext'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import {
  isCloudIdAllowed,
  isWithinLength,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXPORT_PLAN_FILES
} from '../../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../../shared/skipSample'
import {
  FOLDER_PAGE_SIZE,
  firstPage,
  nextPage,
  pagingKey,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'

interface Props {
  folders: Folder[]
  /** The same tree App already builds for the folder filter and the rollup.
   *  Both panes used to call `buildTree(folders)` independently on the very
   *  same array, doubling the byId map, the name-sorted children and the
   *  recursive subtree for every folder edit. */
  tree: Tree
  counts: Map<string, number>
  total: number
  selected: string | null
  /** Folders the currently selected paper belongs to. A weaker highlight than
   *  `selected`, which names the folder filtering the list: showing where the
   *  paper lives must not change what the list shows. */
  related?: readonly string[]
  /** named filters, stored locally; Mendeley has no server-side equivalent */
  saved?: SavedSearch[]
  savedCounts?: Map<string, number>
  activeSearch?: string | null
  onSelectSearch?: (s: SavedSearch) => void
  onDeleteSearch?: (id: string) => void
  onSelect: (id: string | null) => void
  /** documents dropped onto a folder.  A list, because what travels is the
   *  selection and not the row the drag started on. */
  onDrop?: (folderId: string, docIds: string[]) => void
  onRename?: (id: string, name: string) => void
  onDelete?: (id: string) => void
  /** a folder dropped onto another folder becomes its child */
  onMove?: (id: string, parentId: string | null) => void
  /**
   * Ask for the rename box on `id`.  Carries a counter rather than being a
   * plain id, because pressing F2 twice in a row has to be two requests: with
   * an id alone the second press would find the state unchanged and the box
   * would not come back after the first one was dismissed.
   */
  renameRequest?: { id: string; n: number } | null
}

/** One drag carries a selection, and the largest legitimate selection is a
 *  whole library of local PDFs. External pages can set the same custom MIME
 *  types, so the payload is bounded before `JSON.parse`, before the `Set` in
 *  `dropOnFolder`, and per id by the cloud-id shape of the ids that are
 *  actually acted on. */
const MAX_DRAGGED_IDS_TEXT = MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3)

/**
 * The documents a drag is carrying.  Several travel as one JSON list because
 * the gesture means the selection, not the row it started on; a single one is
 * still written under the old key, which older drop targets read.
 */
function draggedDocs(dt: DataTransfer): string[] {
  const many = dt.getData('text/doc-ids')
  if (many && isWithinLength(many, MAX_DRAGGED_IDS_TEXT)) {
    try {
      const ids: unknown = JSON.parse(many)
      if (Array.isArray(ids)) {
        return ids.slice(0, MAX_EXPORT_PLAN_FILES).filter(
          (x): x is string => typeof x === 'string' && isCloudIdAllowed(x)
        )
      }
    } catch {
      /* not our payload, or truncated; fall back to the single id */
    }
  }
  const one = dt.getData('text/doc-id')
  return one && isCloudIdAllowed(one) ? [one] : []
}

/** The folder being moved uses a custom MIME type too, so an external page
 *  can set it to anything. `onMove` goes straight to `window.api.patchFolder`
 *  whose main-process door asks `isCloudIdAllowed`; asking the same domain at
 *  the drag boundary keeps one id domain on both sides, and stops a huge
 *  payload from being cloned into every drop target's state. */
function draggedFolder(dt: DataTransfer): string | null {
  const id = dt.getData('text/folder-id')
  return isCloudIdAllowed(id) ? id : null
}

export default memo(function FolderTree({
  folders,
  tree,
  counts,
  total,
  selected,
  related,
  saved,
  savedCounts,
  activeSearch,
  onSelectSearch,
  onDeleteSearch,
  onSelect,
  onDrop,
  onRename,
  onDelete,
  onMove,
  renameRequest
}: Props) {
  const t = useI18n()
  /** A folder row says the same four sentences on every paint. The cache is
   *  keyed by the row object and the language, so typing in this pane's own
   *  filter or dragging over a row does not re-interpolate them. */
  const labels = useMemo(() => createFolderLabelCache(), [])
  const [filter, setFilter] = useState('')
  /** The box answers the key on this frame; walking a tree of hundreds of
   *  folders and saved searches catches up through the deferred value, the
   *  same rule the notes, trash and library panes already use. The paging
   *  cap limits how many rows are drawn, not how many are derived. */
  const deferredFilter = useDeferredValue(filter)
  /** The DOM cap stops ordinary typing, but a paste that lands at the limit
   *  used to lose the rest without a word. The hint is a status line, so a
   *  screen reader hears the whole sentence rather than just 「已达上限」. */
  const atCap = paneFilterAtCap(filter)
  const capMessage = useMemo(() => inputCapMessage(t, t('筛选词'), PANE_FILTER_CAP), [t])
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  /** F2 hands focus to an input that unmounts with the answer. Remember which
   *  row owns the box so Enter, Escape and a blur that landed nowhere can put
   *  focus back on that row instead of <body>, while a blur onto another
   *  control keeps the focus the press already chose. */
  const renameReturnId = useRef<string | null>(null)
  /** The last F2 counter that actually opened a box. `renameRequest` is
   *  never cleared by App, so this ref is the only record of consumption. */
  const answeredRename = useRef(0)
  const treeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (editing !== null) return
    const id = renameReturnId.current
    renameReturnId.current = null
    if (!id || !shouldHandoffFocus(document.activeElement)) return
    let handed = false
    for (const row of document.querySelectorAll<HTMLElement>('.folder-row[data-folder-id]')) {
      if (row.dataset.folderId !== id) continue
      row.focus()
      handed = true
      break
    }
    // A filter, fold or page change can take that row out of the drawn
    // window while the rename box is open. The tree itself is a programmatic
    // tab stop, so focus still lands inside the widget instead of <body>.
    if (!handed) treeRef.current?.focus()
  }, [editing])
  // F2 editing has its own ceiling, the one the naming dialogs already use.
  // A separate name keeps this hint from being confused with the filter's.
  const renameAtCap = folderNameAtCap(draft)
  const renameCapMessage = useMemo(() => folderNameCapMessage(t), [t])
  /** A library can carry hundreds of folders and saved searches, and each
   *  row owns a twisty, two buttons and six event handlers.  Drawing the
   *  whole tree on every keystroke of the main search box was the last
   *  catalogue-sized list in the window without a paging rule. */
  const [page, setPage] = useState<ResultPage>(() => firstPage('', FOLDER_PAGE_SIZE))
  const [savedPage, setSavedPage] = useState<ResultPage>(() => firstPage(''))

  const relatedIds = useMemo(() => new Set(related ?? []), [related])

  const rows = useMemo(() => {
    const q = normaliseQuery(deferredFilter)
    const out: { folder: Folder; depth: number }[] = []
    // A cloud answer with a bad parent_id can make two folders each other's
    // child. buildTree already guards its own walk, but that guard protects
    // `subtree` and cannot protect this render: without one here a reachable
    // cycle recurses until the stack is gone and the whole window goes white.
    const seen = new Set<string>()

    const visit = (f: Folder, depth: number) => {
      // The cycle guard below protects against two folders being each other's
      // child; it says nothing about a straight 20,000-folder chain. Use the
      // same ceiling as buildTree's subtree walk so the two walks agree on
      // how deep a cloud-shaped tree may go.
      if (depth > MAX_FOLDER_DEPTH) return
      if (seen.has(f.id)) return
      seen.add(f.id)
      if (!q || queryMatches(normaliseQuery(f.name), q, true)) out.push({ folder: f, depth })
      // when filtering, children of a match still need to be reachable, so we
      // always descend even if the parent itself was filtered out
      const kids = tree.children.get(f.id) ?? []
      if (collapsed.has(f.id) && !q) return
      for (const c of kids) visit(c, depth + 1)
    }

    // the tree arrives in name order; sorting here by how many papers a
    // folder holds made the column readable and the positions unstable, so a
    // folder moved every time a paper did
    for (const r of tree.roots) visit(r, 0)
    return out
  }, [tree, deferredFilter, collapsed])

  // The filter is one box for the whole column, so it has to narrow the saved
  // searches too. Otherwise a word that matches nothing still lists every
  // saved search under "没有匹配的文件夹" — the sentence and the screen
  // disagree about what is empty.
  const visibleSaved = useMemo(() => {
    const q = normaliseQuery(deferredFilter)
    return (saved ?? []).filter((s) => !q || queryMatches(normaliseQuery(s.name), q, true))
  }, [saved, deferredFilter])

  // Both windows reset during render when their answer changes, the same
  // rule the other catalogue-sized panes use: an effect would draw the old
  // full-sized window once before clearing it.
  const folderKey = pagingKey(deferredFilter, rows.length, collapsed.size)
  const limit = shownLimit(page, folderKey, rows.length, FOLDER_PAGE_SIZE)
  const more = nextPage(page, folderKey, rows.length, FOLDER_PAGE_SIZE)
  const shownRows = rows.slice(0, limit)
  const savedKey = pagingKey(deferredFilter, visibleSaved.length)
  const savedLimit = shownLimit(savedPage, savedKey, visibleSaved.length)
  const savedMore = nextPage(savedPage, savedKey, visibleSaved.length)
  const shownSaved = useMemo(() => visibleSaved.slice(0, savedLimit), [visibleSaved, savedLimit])
  // Only the drawn rows own a tooltip. The table used to translate the whole
  // filtered saved list on every language or library change while the column
  // could show at most `savedLimit` of them. A stable window keeps the memo
  // from rebuilding on unrelated renders too.
  const savedTips = useMemo(() => savedSearchTips(shownSaved, t), [shownSaved, t])
  // The visible label and the delete button's accessible name are two more
  // exits of the same saved name the tooltip above already bounds. [推断]
  const savedNames = useMemo(
    () => new Map(shownSaved.map((s) => [s.id, boundedSkipSampleName(s.name)])),
    [shownSaved]
  )
  // `.folders .ft-more-pager .ft-empty-action` clips these two labels when
  // the column is dragged narrow. The full sentence belongs on the button as
  // well as in it, and computing it once keeps the tooltip and the text from
  // drifting apart on a language switch.
  const folderMoreLabel = t('再显示 {n} 个文件夹…', {
    n: remainingCount(page, folderKey, rows.length, FOLDER_PAGE_SIZE)
  })
  const savedMoreLabel = t('再显示 {n} 个保存的搜索…', {
    n: remainingCount(savedPage, savedKey, visibleSaved.length)
  })

  // The request arrives from a key press handled somewhere else, so it is
  // answered here rather than in the event: the box belongs to a row and only
  // this component knows which row that is.  A folder currently filtered out
  // of the column is not offered for renaming either — there would be nowhere
  // to put the box, and a box that opens somewhere else is worse than none.
  useEffect(() => {
    if (!renameRequest) return
    if (!shouldAnswerRenameRequest(answeredRename.current, renameRequest)) return
    const f = folders.find((x) => x.id === renameRequest.id)
    if (!f) return
    if (!shownRows.some((r) => r.folder.id === f.id)) return
    // Claim the counter only on the successful arm: a press made before the
    // list arrived, or on a row outside the drawn window, stays pending.
    answeredRename.current = renameRequest.n
    setDraft(f.name)
    renameReturnId.current = f.id
    setEditing(f.id)
    // `shownRows` is deliberately not a dependency: it is derived state, and
    // re-running this because the column changed would reopen the box over a
    // reader who had just closed it. `folders` is a real dependency: an F2
    // pressed before the folder list arrived must not be dropped forever.
    // The answered counter above is what stops a later folder answer from
    // replaying an already consumed request through that real dependency.
  }, [renameRequest, folders])

  // One tab stop for the whole tree: the selected row owns it.  Arrow keys
  // move between visible rows and Enter/Space select.  These keys stop here so
  // the library's own global arrows and Enter do not also move the document
  // list while the tree has focus. Both memberships are built once per their
  // own input, not on every keystroke of the column's filter box.
  const savedIds = useMemo(() => new Set((saved ?? []).map((s) => s.id)), [saved])
  const shownFolderIds = useMemo(
    () => new Set(rows.slice(0, limit).map((r) => r.folder.id)),
    [rows, limit]
  )
  const rovingId = rovingTreeId(activeSearch, selected, savedIds, shownFolderIds)

  const setFolderCollapsed = (id: string, collapsedState: boolean) => {
    setCollapsed((s) => {
      const n = new Set(s)
      if (collapsedState) n.add(id)
      else n.delete(id)
      return n
    })
  }

  const onTreeKey = (
    e: ReactKeyboardEvent<HTMLDivElement>,
    folderId?: string,
    hasChildren = false
  ) => {
    // A rename field and the row's own action buttons own their keys.  Taking
    // Space from the field would make a folder name impossible to type.
    if (e.target !== e.currentTarget) return
    // Holding Enter or Space used to click the row once per key repeat. Each
    // click selected a folder, rebuilt the filtered library and painted the
    // whole window. Arrow repeats stay live on purpose: holding an arrow to
    // walk the tree is the point of that shortcut.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.click()
      return
    }
    // aria-expanded is only honest if a keyboard reader can change it.  The
    // twisty is a span with aria-hidden, so Left/Right are its keyboard form.
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      // Only a row with children has an aria-expanded to change. Swallowing
      // the key on "全部文献", on saved searches and on leaf folders used to
      // leave a keyboard reader with a completely dead key and no way for
      // the window to answer it either.
      if (!folderId || !hasChildren) return
      e.preventDefault()
      e.stopPropagation()
      setFolderCollapsed(folderId, e.key === 'ArrowLeft')
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    // Swallow the arrow even at the first or last row: falling through here
    // used to let the global handler move the document list instead.
    e.preventDefault()
    e.stopPropagation()
    const items = Array.from(
      e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []
    )
    const i = items.indexOf(e.currentTarget)
    const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)]
    if (!next) return
    next.focus()
    next.click()
  }

  const commitRename = (id: string) => {
    const name = draft.trim()
    setEditing(null)
    if (name) onRename?.(id, name)
  }

  return (
    <>
      <div className="pane-search">
        <input
          aria-label={t('筛选文件夹')}
          placeholder={t('筛选文件夹')}
          value={filter}
          maxLength={PANE_FILTER_CAP}
          aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.paneFilter}
          title={t('按 Esc 清空筛选')}
          aria-describedby={atCap ? 'folder-filter-cap-hint' : undefined}
          onChange={(e) => setFilter(clipPaneFilterText(e.target.value))}
          // Escape clears this box only while there is something in it, so
          // one press never also closes a sheet or leaves the pane.
          onKeyDown={(e) => {
            if (filter && shouldClearPaneFilter(e)) {
              e.preventDefault()
              e.stopPropagation()
              setFilter('')
            }
          }}
        />
        {atCap && (
          <span
            id="folder-filter-cap-hint"
            className="cap-hint search-cap-hint"
            aria-live="off"
            title={capMessage}
          >
            {t('已达上限')}
            <span className="sr-only">{capMessage}</span>
          </span>
        )}
        {filter && (
          <button
            className="search-clear"
            title={t('清空搜索')}
            aria-label={t('清空搜索')}
            onClick={() => setFilter('')}
          >
            ×
          </button>
        )}
      </div>
      {/* A flat ARIA tree: levels and positions carry the nesting that the
          padding-left only draws. Without them a reader hears one long list
          of equal rows and cannot tell a parent from its child. */}
      <div
        ref={treeRef}
        tabIndex={-1}
        className="folders"
        role="tree"
        aria-label={t('文件夹与保存的搜索')}
        aria-multiselectable={false}
        onDragOver={(e) => e.preventDefault()}
      >
        <div
          className={'folder-row' + (selected === null ? ' sel' : '')}
          role="treeitem"
          aria-selected={selected === null && !activeSearch}
          aria-level={1}
          aria-posinset={1}
          aria-setsize={rows.length + visibleSaved.length + 1}
          tabIndex={rovingId === 'all' ? 0 : -1}
          onKeyDown={onTreeKey}
          onClick={() => onSelect(null)}
        >
          <span className="name">{t('全部文献')}</span>
          <span className="n">{total}</span>
        </div>

        {shownRows.map(({ folder: f, depth }, i) => {
          const kids = tree.children.get(f.id) ?? []
          const dragging = dragOver === f.id
          const rowLabels = labels.labelsFor(f, t)
          // The rename box stops at MAX_DIALOG_TEXT; the drawn name and the
          // two accessible names use the same one-line room, so a hand-edited
          // folder name cannot make an aria-label longer than the input.
          const shownName = boundedSkipSampleName(f.name)
          return (
            <div
              key={f.id}
              data-folder-id={f.id}
              className={
                'folder-row' +
                (selected === f.id ? ' sel' : '') +
                (relatedIds.has(f.id) ? ' related' : '') +
                (dragging ? ' drag' : '')
              }
              style={{ paddingLeft: `calc(var(--tree-indent) + ${depth} * var(--tree-step))` }}
              role="treeitem"
              aria-selected={selected === f.id && !activeSearch}
              aria-expanded={kids.length ? !collapsed.has(f.id) : undefined}
              aria-level={depth + 2}
              aria-posinset={i + 2}
              aria-setsize={rows.length + visibleSaved.length + 1}
              tabIndex={rovingId === `f:${f.id}` ? 0 : -1}
              onKeyDown={(e) => onTreeKey(e, f.id, kids.length > 0)}
              // the gesture has no other affordance, and a reader who does not
              // know it is there will not discover it by accident
              title={rowLabels.dropHint}
              onClick={() => onSelect(f.id)}
              draggable={editing !== f.id}
              onDragStart={(e) => {
                e.dataTransfer.setData('text/folder-id', f.id)
                e.dataTransfer.effectAllowed = 'move'
              }}
              // dropping a folder here would nest it; dropping a document adds it
              onDragOver={(e) => {
                e.preventDefault()
                // dragover fires continuously; only a change of row is a
                // change of the whole tree's render.
                if (dragOver !== f.id) setDragOver(f.id)
              }}
              onDragLeave={(e) => {
                // Moving onto a child bubbles a dragleave from the row; the
                // highlight used to flicker off on every such crossing.
                if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
                setDragOver((v) => (v === f.id ? null : v))
              }}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(null)
                const ids = draggedDocs(e.dataTransfer)
                const folderId = draggedFolder(e.dataTransfer)
                if (ids.length) {
                  onDrop?.(f.id, ids)
                } else if (folderId && folderId !== f.id) {
                  // a folder cannot become a child of its own descendant
                  if (!isSelfOrDescendant(tree, folderId, f.id)) onMove?.(folderId, f.id)
                }
              }}
            >
              <span
                className="twisty"
                aria-hidden="true"
                onClick={(e) => {
                  e.stopPropagation()
                  if (!kids.length) return
                  setFolderCollapsed(f.id, !collapsed.has(f.id))
                }}
              >
                {kids.length ? (collapsed.has(f.id) ? '▸' : '▾') : ''}
              </span>

              {editing === f.id ? (
                <>
                <input
                  className="rename"
                  autoFocus
                  aria-label={rowLabels.renameLabel}
                  // F2 hands the caret to this inline field. It answers both
                  // keys a dialog field answers, so say so in the tree too.
                  aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}
                  // The dialog that named this folder stopped at MAX_DIALOG_TEXT;
                  // the inline box has to stop there too, or a long paste is
                  // refused at the cloud door with a generic failure line.
                  maxLength={FOLDER_NAME_CAP}
                  aria-describedby={renameAtCap ? FOLDER_RENAME_CAP_HINT_ID : undefined}
                  value={draft}
                  onChange={(e) => setDraft(clipFolderName(e.target.value).text)}
                  onBlur={() => commitRename(f.id)}
                  onKeyDown={(e) => {
                    // Enter can be the IME's "take this candidate" key. Commit
                    // only when the folder name itself is finished, so one
                    // press never submits a draft and unmounts the box twice.
                    if (shouldCommitOnEnter(e)) {
                      e.stopPropagation()
                      commitRename(f.id)
                    }
                    if (isSingleEscapePress(e)) {
                      // Cancel the rename only: the window-level Escape also
                      // clears the multi-selection in the library view.
                      e.preventDefault()
                      e.stopPropagation()
                      setEditing(null)
                    }
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
                {renameAtCap && (
                  // sr-only keeps the tree row's grid and touch targets as
                  // they were; aria-describedby names the whole ceiling
                  // sentence once instead of a live region saying it twice.
                  <span id={FOLDER_RENAME_CAP_HINT_ID} className="cap-hint sr-only" aria-live="off">
                    {t('已达上限')}
                    <span className="sr-only">{renameCapMessage}</span>
                  </span>
                )}
                </>
              ) : (
                <span className="name">{shownName}</span>
              )}

              <span className="n">{counts.get(f.id) ?? 0}</span>

              <span className="acts">
                <button
                  className="mini"
                  title={rowLabels.renameTitle}
                  aria-label={`${rowLabels.renameTitle} ${shownName}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setDraft(f.name)
                    setEditing(f.id)
                  }}
                >
                  ✎
                </button>
                <button
                  className="mini"
                  title={rowLabels.deleteTitle}
                  aria-label={`${rowLabels.deleteTitle} ${shownName}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDelete?.(f.id)
                  }}
                >
                  ✕
                </button>
              </span>
            </div>
          )
        })}

        {more && (
          <div className="ft-more-pager" role="presentation">
            <button className="ft-empty-action" title={folderMoreLabel} onClick={() => setPage(more)}>
              {folderMoreLabel}
            </button>
          </div>
        )}
        <ResultCapHint total={rows.length} shown={limit} t={t} />

        {shownSaved.length ? (
          <>
            <div className="group-head" role="presentation">{t('保存的搜索')}</div>
            {shownSaved.map((s, i) => (
              <div
                key={s.id}
                className={'folder-row' + (activeSearch === s.id ? ' sel' : '')}
                role="treeitem"
                aria-selected={activeSearch === s.id}
                aria-level={1}
                aria-posinset={rows.length + i + 2}
                aria-setsize={rows.length + visibleSaved.length + 1}
                tabIndex={rovingId === `s:${s.id}` ? 0 : -1}
                onKeyDown={onTreeKey}
                title={savedTips.get(s.id) ?? ''}
                onClick={() => onSelectSearch?.(s)}
              >
                <span className="name"><span aria-hidden="true">🔍</span> {savedNames.get(s.id) ?? ''}</span>
                <span className="n">{savedCounts?.get(s.id) ?? 0}</span>
                <span className="acts">
                  <button
                    className="mini"
                    title={t('删除这个保存的搜索')}
                    aria-label={`${t('删除这个保存的搜索')} ${savedNames.get(s.id) ?? ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onDeleteSearch?.(s.id)
                    }}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
            {savedMore && (
              <div className="ft-more-pager" role="presentation">
                <button className="ft-empty-action" title={savedMoreLabel} onClick={() => setSavedPage(savedMore)}>
                  {savedMoreLabel}
                </button>
              </div>
            )}
            <ResultCapHint total={visibleSaved.length} shown={savedLimit} t={t} />
          </>
        ) : null}

        {!rows.length && !visibleSaved.length && (
          <div className="empty" role="presentation">
            {t('没有匹配的文件夹或保存的搜索')}
            {/* The container must stay presentational to keep the tree's
                owned-children contract, so the empty answer needs its own
                live line or a screen reader never hears the filter change. */}
            <span className="sr-only" role="status">
              {t('没有匹配的文件夹或保存的搜索')}
            </span>
            {filter && (
              <button className="ft-empty-action" onClick={() => setFilter('')}>
                {t('清空搜索')}
              </button>
            )}
          </div>
        )}

        {/* dropping a folder on empty space moves it back to the top level */}
        <div
          className="drop-root"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const folderId = draggedFolder(e.dataTransfer)
            if (folderId) onMove?.(folderId, null)
          }}
        />
      </div>
    </>
  )
})

