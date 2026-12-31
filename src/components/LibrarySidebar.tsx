import { CommandIcon } from './CommandIcon'
import FolderTree from './FolderTree'
import { DEFAULT_LEFT_W, LEFT_MAX, LEFT_MIN } from '../lib/panes'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../lib/timing'
import Splitter from './Splitter'
import { PaneBoundary } from './PaneBoundary'
import { paneScope } from '../lib/paneRecovery'
import { cloudActionAnswer } from '../lib/actionAnswer'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useLibrary } from '../lib/hooks/useLibrary'
import type { useSearchControls } from '../lib/hooks/useSearchControls'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { useSavedPresets } from '../lib/hooks/useSavedPresets'
import type { useFolderActions } from '../lib/hooks/useFolderActions'
import type { usePaneWidths } from '../lib/hooks/usePaneWidths'

const NO_FOLDER_IDS: string[] = []

type Props = {
  config: ReturnType<typeof useConfig>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  searchControls: ReturnType<typeof useSearchControls>
  catalog: ReturnType<typeof useCatalog>
  presets: ReturnType<typeof useSavedPresets>
  folderActions: ReturnType<typeof useFolderActions>
  layout: ReturnType<typeof usePaneWidths>
}

export function LibrarySidebar(props: Props) {
  const { saved } = props.config
  const { translator, setAsk, actionGuard } = props.session
  const { setFolders, folders } = props.library
  const { activeSearch, folderId } = props.searchControls
  const { tree, folderCount, docs, savedCounts, selected } = props.catalog
  const { applySearch, deleteSearch } = props.presets
  const { selectFolder, dropOnFolder, renameFolder, renameReq, deleteFolder, moveFolder } = props.folderActions
  const { effective, dragLeft, setLeft } = props.layout

  return (
    <>
      <div className="pane pane-left" style={{ flexBasis: effective.leftW }}>
        <div className="pane-head">
          <CommandIcon name="folder" />
          <span>{translator('文件夹')}</span>
          <span className="grow" />
          <button
            className="pane-head-btn"
            title={translator('新建文件夹')}
            aria-label={translator('新建文件夹')}
            onClick={() =>
              setAsk({
                title: '新文件夹名称',
                initial: '',
                onOk: async (n) => {
                  setAsk(null)
                  if (!n) return
                  void actionGuard.run('新建文件夹', async () => {
                    const f = await cloudActionAnswer(window.api.createFolder(n), IPC_CLOUD_ACTION_TIMEOUT_MS)
                    setFolders((fs) => [...fs, f])
                  })
                }
              })
            }
          >
            +
          </button>
        </div>
        <PaneBoundary scope={paneScope('folders', folders.length)}>
          <FolderTree
            folders={folders}
            tree={tree}
            counts={folderCount}
            total={docs.length}
            saved={saved}
            savedCounts={savedCounts}
            activeSearch={activeSearch}
            onSelectSearch={applySearch}
            onDeleteSearch={deleteSearch}
            selected={folderId}
            // The folders the selected paper belongs to, highlighted without
            // changing which folder filters the list.
            related={selected?.folder_uuids ?? NO_FOLDER_IDS}
            // picking a folder or "all" leaves the saved search
            onSelect={selectFolder}
            onDrop={dropOnFolder}
            onRename={renameFolder}
            renameRequest={renameReq}
            onDelete={deleteFolder}
            onMove={moveFolder}
          />
        </PaneBoundary>
      </div>

      <Splitter
        onMove={dragLeft}
        onReset={() => setLeft(DEFAULT_LEFT_W)}
        onNudge={(d) => setLeft(effective.leftW + d)}
        title={translator('拖动改变文件夹栏宽度，双击复位')}
        ariaLabel={translator('文件夹栏宽度')}
        value={effective.leftW} min={LEFT_MIN} max={LEFT_MAX}
      />
    </>
  )
}
