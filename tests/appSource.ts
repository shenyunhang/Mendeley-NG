// App 的接线跨越状态域和视图。跨域及全局排除断言读取完整实现，单域断言直接读相应文件。
const hooks = [
  'useWindowSession', 'useSearchControls', 'useReferenceSearch', 'useAppUpdates',
  'useCitationRefresh', 'useLibraryNotes', 'useLibraryTrash', 'useLibraryPreferences',
  'useWindowShortcuts', 'useCatalog', 'useDocumentActions', 'usePaperTabs',
  'useSavedPresets', 'useRowNavigation', 'useBatchFeedback', 'useRestoreActions',
  'usePdfRename', 'useFolderActions', 'usePdfDownloads', 'useBatchEditing',
  'useDocumentMenu', 'useLibraryExport', 'useLibraryImport', 'useToolbarActions',
  'useDuplicateMerge', 'usePaneActions'
]
const views = [
  'AppHeader', 'LibrarySidebar', 'WorkspaceRoute', 'LibraryList',
  'OperationProgress', 'CatalogResults', 'ReadingPane', 'AppOverlays'
]

export const appFiles = [
  ...hooks.map(name => `src/lib/hooks/${name}.${name === 'useCatalog' ? 'tsx' : 'ts'}`),
  'src/App.tsx',
  ...views.map(name => `src/components/${name}.tsx`)
]

export function readAppSource(read: (path: string) => string): string {
  return appFiles.map(read).join('\n')
}
