import { isComposingKey } from '../compositionKey'
import { useEffect, useRef } from 'react'
import { isClaimedFocus, isTreeRowFocus, isTypingFocus, modalOwnsKeys } from '../keyboardScope'
import { libraryKeysActive, listKeysHaveOwner, viewOwnsEscape } from '../viewKeys'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useOverlayStack } from './useOverlayStack'
import type { useWindowSession } from './useWindowSession'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useSearchControls } from './useSearchControls'
import type { useAppUpdates } from './useAppUpdates'
import type { useCatalog } from './useCatalog'
import type { usePaperTabs } from './usePaperTabs'
import type { useRowNavigation } from './useRowNavigation'
import type { useFolderActions } from './useFolderActions'
import type { useLibraryTrash } from './useLibraryTrash'
import type { useLibraryExport } from './useLibraryExport'

// 键盘监听只随按键归属改变；导航、撤销和复制通过引用读取最新目标。
export function useWindowShortcuts(input: {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  overlays: ReturnType<typeof useOverlayStack>
  session: ReturnType<typeof useWindowSession>
  feedback: ReturnType<typeof useBatchFeedback>
  searchControls: ReturnType<typeof useSearchControls>
  updates: ReturnType<typeof useAppUpdates>
  catalog: ReturnType<typeof useCatalog>
  papers: ReturnType<typeof usePaperTabs>
  rows: ReturnType<typeof useRowNavigation>
  folderActions: ReturnType<typeof useFolderActions>
  trash: ReturnType<typeof useLibraryTrash>
  exportActions: ReturnType<typeof useLibraryExport>
}) {
  const { bumpFont } = input.config
  const { setMulti, lastIdx } = input.selection
  const { closeTopOnEscape } = input.overlays
  const { view, searchRef } = input.session
  const { undoRef } = input.feedback
  const { leaveView, scopeRef, folderId } = input.searchControls
  const { showUpdatePrompt, deferUpdatePrompt } = input.updates
  const { multiRef, filteredRef, filtered, selected } = input.catalog
  const { setRightTab } = input.papers
  const { stepSel, selectOnly, citationTarget } = input.rows
  const { setRenameReq } = input.folderActions
  const { trashDocs } = input.trash
  const { copyCitation } = input.exportActions

  const navigation = {
    step: stepSel,
    edge: (end: boolean) => selectOnly(end ? filtered.length - 1 : 0),
    open: () => {
      if (selected) setRightTab(selected.localPdf ? 'pdf' : 'details')
    },
    del: () => {
      if (selected) void trashDocs([selected])
    }
  }
  const copy = () => void copyCitation(citationTarget)
  const navRef = useRef(navigation)
  const copyRef = useRef(copy)
  navRef.current = navigation
  copyRef.current = copy

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isComposingKey(e)) {
          e.preventDefault()
          return
        }
        if (e.repeat) {
          e.preventDefault()
          return
        }
        if (closeTopOnEscape(e)) return
        if (showUpdatePrompt) {
          e.preventDefault()
          deferUpdatePrompt()
          return
        }
        if (viewOwnsEscape(view.kind)) {
          e.preventDefault()
          leaveView()
          return
        }
        if (multiRef.current.length > 1) {
          e.preventDefault()
          setMulti([])
          return
        }
      }
      if (modalOwnsKeys(document)) return
      const t = e.target as HTMLElement | null
      const claimed = isClaimedFocus(e.target)
      const inTreeRow = isTreeRowFocus(e.target) || !listKeysHaveOwner(view.kind, scopeRef.current)
      if (e.key === 'F2') {
        // A repeat is the same rename request to a reader, but each one
        // resets the draft to the old folder name inside FolderTree.
        if (e.repeat) return
        const a = document.activeElement as HTMLElement | null
        const inTree = !a || a === document.body || !!a.closest?.('.pane-left')
        if (!claimed && folderId && inTree) {
          e.preventDefault()
          setRenameReq((r) => ({ id: folderId, n: (r?.n ?? 0) + 1 }))
        }
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        // One "select all" is one array of ids and one repaint, not one per
        // autorepeat over the whole filtered library.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
        // "全选当前列表" is about the list the reader can see. The global
        // handle below still points at the library while another view owns
        // the middle pane, and selecting rows there is invisible in here.
        if (!libraryKeysActive(view.kind)) return
        if (!listKeysHaveOwner(view.kind, scopeRef.current)) return
        e.preventDefault()
        const all = filteredRef.current
        if (!all.length) return
        // everything the list is showing, which after a search or inside a
        // folder is not the whole library — that is the point of the key
        setMulti(all.map((d) => d.id))
        lastIdx.current = null
        return
      }
      if (libraryKeysActive(view.kind) && !claimed && !inTreeRow && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.repeat && (e.key === 'Delete' || e.key === 'Enter')) {
          e.preventDefault()
          return
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          navRef.current.step(1)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          navRef.current.step(-1)
          return
        }
        if (e.key === 'Home') {
          e.preventDefault()
          navRef.current.edge(false)
          return
        }
        if (e.key === 'End') {
          e.preventDefault()
          navRef.current.edge(true)
          return
        }
        // Delete, not Backspace: Backspace is the browser's own Back on some
        // platforms and wresting it away surprises people
        if (e.key === 'Enter') {
          e.preventDefault()
          navRef.current.open()
          return
        }
        if (e.key === 'Delete') {
          e.preventDefault()
          navRef.current.del()
          return
        }
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        // An IME composition owns this press.
        if (isComposingKey(e)) return
        // Re-focusing and `select()`ing on every repeat wipes the reader's
        // caret and partial selection in the box they just landed in.
        if (e.repeat) {
          e.preventDefault()
          return
        }
        if (modalOwnsKeys(document)) return
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        if (isTypingFocus(e.target)) return
        if (e.repeat || e.isComposing) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        bumpFont(1)
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        if (isTypingFocus(e.target)) return
        if (e.repeat || e.isComposing) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        bumpFont(-1)
      }
      // Undo and citation-copy are data operations, not text operations.
      // In a search box, note box or rename field they must stay with the
      // field's own undo / copy; running the library-level undo here would
      // restore a deleted paper while the reader meant to undo a typo.
      // A button or menu item is not a text field: it declares this key with
      // `aria-keyshortcuts`, so the window still has to answer it there.
      if (isTypingFocus(e.target)) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        if (e.repeat) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        undoRef.current()
      }
      // Ctrl+C stays the browser's own copy; Shift is what asks for a
      // formatted citation instead of whatever text happens to be selected
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        if (e.repeat) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        copyRef.current()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [bumpFont, closeTopOnEscape, deferUpdatePrompt, folderId, leaveView, showUpdatePrompt, view.kind])
}
