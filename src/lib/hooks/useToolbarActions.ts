import { type PickedImportPdf } from '../../../shared/importFileRules'
import { type Entry } from '../import'
import { useMemo, useRef } from 'react'
import type { SavedView } from '../../../shared/types'
import { type SearchScope } from '../searchScope'
import type { MenuItem } from '../../components/MenuButton'
import type Toolbar from '../../components/Toolbar'
import { type ListFilter } from '../filters'
import { friendlyError } from '../actionFailure'
import { EXPORT_FORMAT_LABEL, exportFormatTitle } from '../exportFormatTitles'
import { viewAfterReadingToggle } from '../view'
import type { useWindowSession } from './useWindowSession'
import type { usePdfDownloads } from './usePdfDownloads'
import type { useSearchControls } from './useSearchControls'
import type { useCitationRefresh } from './useCitationRefresh'
import type { useLibraryNotes } from './useLibraryNotes'
import type { useLibraryImport } from './useLibraryImport'
import type { useSavedPresets } from './useSavedPresets'
import type { useRowNavigation } from './useRowNavigation'
import type { useLibraryTrash } from './useLibraryTrash'
import type { useLibraryPreferences } from './useLibraryPreferences'
import type { useLibraryExport } from './useLibraryExport'

// 工具栏与批量导出共用操作，保持传给记忆化组件的函数引用不变。
export function useToolbarActions(input: {
  session: ReturnType<typeof useWindowSession>
  downloads: ReturnType<typeof usePdfDownloads>
  searchControls: ReturnType<typeof useSearchControls>
  citations: ReturnType<typeof useCitationRefresh>
  annotations: ReturnType<typeof useLibraryNotes>
  imports: ReturnType<typeof useLibraryImport>
  presets: ReturnType<typeof useSavedPresets>
  rows: ReturnType<typeof useRowNavigation>
  trash: ReturnType<typeof useLibraryTrash>
  preferences: ReturnType<typeof useLibraryPreferences>
  exportActions: ReturnType<typeof useLibraryExport>
}) {
  const { setShowSetup, setView, setErr, translatorRef, translator } = input.session
  const { syncAndFetchPdfs } = input.downloads
  const { onScope, onQuery, toggleFilter } = input.searchControls
  const { refreshCitationCounts } = input.citations
  const { openNotes } = input.annotations
  const { openImportFiles, importPickedPdfs } = input.imports
  const { saveView, applyView, deleteView, saveSearch } = input.presets
  const { citationTarget } = input.rows
  const { openTrash } = input.trash
  const { toggleTheme, followSystemTheme } = input.preferences
  const {
    exportNotes, exportAnnotations, leaveLibrary, copyCitation, exportBib, exportRis,
    exportEndnote, saving
  } = input.exportActions

  const chromeLive = useRef({
    setShowSetup, setView, openImportFiles, exportNotes, exportAnnotations,
    leaveLibrary, copyCitation, citationTarget, openNotes,
    syncAndFetchPdfs, importPickedPdfs, exportBib, exportRis, exportEndnote,
    onScope, onQuery, toggleFilter, saveView, applyView, deleteView,
    openTrash, saveSearch, toggleTheme, followSystemTheme, refreshCitationCounts
  })
  chromeLive.current = {
    setShowSetup, setView, openImportFiles, exportNotes, exportAnnotations,
    leaveLibrary, copyCitation, citationTarget, openNotes,
    syncAndFetchPdfs, importPickedPdfs, exportBib, exportRis, exportEndnote,
    onScope, onQuery, toggleFilter, saveView, applyView, deleteView,
    openTrash, saveSearch, toggleTheme, followSystemTheme, refreshCitationCounts
  }
  const chromeDelegates = useRef<Pick<React.ComponentProps<typeof Toolbar>,
    'onSetup' | 'onRead' | 'onImportRefs' | 'onImportFiles' | 'onImportPdfs' |
    'onExportNotes' | 'onExportAnnotations' | 'onLeave' | 'onCopyCitation' | 'onNotes' |
    'onSync' | 'onExportBib' | 'onExportRis' | 'onExportEndnote' | 'onScope' | 'onQuery' |
    'onToggleFilter' | 'onSaveView' | 'onApplyView' | 'onDeleteView' | 'onTrash' |
    'onSaveSearch' | 'onRefreshCitationCounts' | 'onTheme' | 'onThemeSystem'
  > | null>(null)
  const chrome = chromeDelegates.current ??= {
    onSetup: () => chromeLive.current.setShowSetup(true),
    onRead: () => chromeLive.current.setView(viewAfterReadingToggle),
    onImportRefs: (entries: Entry[]) => chromeLive.current.setView({ kind: 'import', entries }),
    onImportFiles: () => void chromeLive.current.openImportFiles(),
    onExportNotes: () => void chromeLive.current.exportNotes(),
    onExportAnnotations: () => void chromeLive.current.exportAnnotations(),
    onLeave: () => void chromeLive.current.leaveLibrary(),
    onCopyCitation: () => void chromeLive.current.copyCitation(chromeLive.current.citationTarget),
    onNotes: () => void chromeLive.current.openNotes(),
    onSync: (full: boolean) => void chromeLive.current.syncAndFetchPdfs(full).catch((e) =>
      setErr(friendlyError(e, translatorRef.current('同步失败'), translatorRef.current))
    ),
    onImportPdfs: (pdfs: PickedImportPdf[]) => chromeLive.current.importPickedPdfs(pdfs),
    onExportBib: () => chromeLive.current.exportBib(),
    onExportRis: () => chromeLive.current.exportRis(),
    onExportEndnote: () => chromeLive.current.exportEndnote(),
    onScope: (s: SearchScope) => chromeLive.current.onScope(s),
    onQuery: (q: string) => chromeLive.current.onQuery(q),
    onToggleFilter: (k: ListFilter) => chromeLive.current.toggleFilter(k),
    onSaveView: () => chromeLive.current.saveView(),
    onApplyView: (v: SavedView) => chromeLive.current.applyView(v),
    onDeleteView: (id: string) => void chromeLive.current.deleteView(id),
    onTrash: () => chromeLive.current.openTrash(),
    onSaveSearch: () => chromeLive.current.saveSearch(),
    onRefreshCitationCounts: () => void chromeLive.current.refreshCitationCounts(),
    onTheme: () => chromeLive.current.toggleTheme(),
    onThemeSystem: () => chromeLive.current.followSystemTheme()
  }

  const batchExportItems = useMemo<MenuItem[]>(() => [
    {
      label: EXPORT_FORMAT_LABEL.bib,
      disabled: saving,
      title: exportFormatTitle('bib', saving, translator),
      run: () => chromeLive.current.exportBib()
    },
    {
      label: EXPORT_FORMAT_LABEL.ris,
      disabled: saving,
      title: exportFormatTitle('ris', saving, translator),
      run: () => chromeLive.current.exportRis()
    },
    {
      label: EXPORT_FORMAT_LABEL.endnote,
      disabled: saving,
      title: exportFormatTitle('endnote', saving, translator),
      run: () => chromeLive.current.exportEndnote()
    }
  ], [saving, translator])

  return { chrome, batchExportItems }
}
