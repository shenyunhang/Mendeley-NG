import { boundedSkipSampleName } from '../../shared/skipSample'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { CommandIcon } from './CommandIcon'
import MenuButton from './MenuButton'
import CopyValueButton from './CopyValueButton'
import { friendlyError } from '../lib/actionFailure'
import { EXPORT_BUSY_TITLE } from '../lib/exportFormatTitles'
import { clampTail } from '../lib/textClamp'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useSelection } from '../lib/hooks/useSelection'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { usePdfDownloads } from '../lib/hooks/usePdfDownloads'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { useRowNavigation } from '../lib/hooks/useRowNavigation'
import type { useFolderActions } from '../lib/hooks/useFolderActions'
import type { useLibraryTrash } from '../lib/hooks/useLibraryTrash'
import type { useBatchEditing } from '../lib/hooks/useBatchEditing'
import type { useLibraryPreferences } from '../lib/hooks/useLibraryPreferences'
import type { usePdfRename } from '../lib/hooks/usePdfRename'
import type { useLibraryExport } from '../lib/hooks/useLibraryExport'
import type { useToolbarActions } from '../lib/hooks/useToolbarActions'

type Props = {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  downloads: ReturnType<typeof usePdfDownloads>
  catalog: ReturnType<typeof useCatalog>
  rows: ReturnType<typeof useRowNavigation>
  folderActions: ReturnType<typeof useFolderActions>
  trash: ReturnType<typeof useLibraryTrash>
  editing: ReturnType<typeof useBatchEditing>
  preferences: ReturnType<typeof useLibraryPreferences>
  rename: ReturnType<typeof usePdfRename>
  exportActions: ReturnType<typeof useLibraryExport>
  toolbarActions: ReturnType<typeof useToolbarActions>
  children: React.ReactNode
}

export function LibraryList(props: Props) {
  const { pdfDir } = props.config
  const { multi, setMulti } = props.selection
  const { translator, setErr } = props.session
  const { dlRun, batchDownload } = props.downloads
  const { folderOptions } = props.catalog
  const { selectedDocs, needPdfCount } = props.rows
  const { batchFolder, currentFolder, batchUnfolder } = props.folderActions
  const { batchTrash } = props.trash
  const { setBatchEdit } = props.editing
  const { pickDir } = props.preferences
  const { askNameTemplate } = props.rename
  const { saving, copyCitation } = props.exportActions
  const { batchExportItems } = props.toolbarActions

  return (
    <div className="pane pane-mid">
      <div className="pane-head library-heading">
        <span>{translator('文献')}</span>
        {props.catalog.showListSwitch && (
          <button type="button" className="pane-head-btn list-switch"
            aria-label={translator('双行列表')}
            aria-pressed={props.catalog.twoLines}
            title={translator(props.catalog.twoLines ? '切换到表格，恢复自定义列' : '切换到双行列表，突出标题和作者')}
            onClick={() => props.catalog.setTwoLines(value => !value)}>
            <CommandIcon name={props.catalog.twoLines ? 'table' : 'list'} />
          </button>
        )}
        <span className="grow" />
        <span className="pane-head-stat" role="status" title={pdfDir || undefined}>
          {pdfDir
            ? translator('PDF：{dir}', { dir: clampTail(pdfDir, 42) })
            : translator('未设置 PDF 目录')}
        </span>
        {pdfDir && (
          <CopyValueButton
            value={pdfDir}
            failure="复制失败"
            label="把当前 PDF 目录的完整路径复制到剪贴板"
            onErr={setErr}
          />
        )}
        <button
          className="pane-head-btn"
          onClick={() => void pickDir()}
        >
          {translator('改目录')}
        </button>
        <button
          className="pane-head-btn"
          title={translator('设置下载与重命名 PDF 用的文件名模板')}
          onClick={askNameTemplate}
        >
          {translator('命名')}
        </button>
      </div>
      {!pdfDir && (
        <div className="setup-hint" role="status">
          <span>
            {translator('还没设 PDF 目录。下载的 PDF 没有地方放，全文检索也只能读磁盘上的文件——这两件事都还不能用。')}
          </span>
          <button onClick={() => void pickDir()}>{translator('选择目录')}</button>
        </div>
      )}
      {multi.length > 1 && (
        <div className="batch-bar">
          <span role="status">{translator('已选 {n} 条', { n: multi.length })}</span>
          <select
            value=""
            onChange={(e) => {
              const fid = e.target.value
              e.currentTarget.value = ''
              if (fid) batchFolder(fid)
            }}
            title={translator('把选中的文献加入文件夹')}
            aria-label={translator('把选中的文献加入文件夹')}
          >
            <option value="">{translator('＋ 加入文件夹…')}</option>
            {folderOptions}
          </select>
          {currentFolder && (
            <button
              onClick={batchUnfolder}
              title={translator('把选中的文献从「{name}」里去掉，文献本身保留', {
                name: boundedSkipSampleName(currentFolder.name)
              })}
            >
              {translator('移出「{name}」', { name: currentFolder.name })}
            </button>
          )}
          <button
            className="danger"
            onClick={batchTrash}
            title={translator('移入回收站后仍可在回收站里恢复，会先问一下')}
          >
            {translator('移入回收站')}
          </button>
          <MenuButton
            label={saving ? translator('导出中…') : translator('导出')}
            title={saving
              ? translator(EXPORT_BUSY_TITLE)
              : translator('把选中的这些写成 BibTeX / RIS / EndNote XML')}
            busy={saving}
            items={batchExportItems}
          />
          <button
            onClick={() => void copyCitation(selectedDocs).catch((e) =>
              setErr(friendlyError(e, translator('复制失败'), translator))
            )}
            title={translator('把选中条目的格式化引文复制到剪贴板  (Ctrl+Shift+C)')}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}
          >
            {translator('复制引文')}
          </button>
          <button
            disabled={!needPdfCount || !!dlRun}
            aria-busy={!!dlRun || undefined}
            onClick={() => void batchDownload(selectedDocs).catch((e) =>
              setErr(friendlyError(e, translator('下载 PDF'), translator))
            )}
            title={
              dlRun
                ? translator('正在从云端下载…')
                : needPdfCount
                  ? translator('把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来', { n: needPdfCount })
                  : translator('选中的这些本地都已经有 PDF 了')
            }
          >
            {translator('下载 PDF')}{needPdfCount ? translator('（{n}）', { n: needPdfCount }) : ''}
          </button>
          <button
            onClick={() => setBatchEdit(true)}
            title={translator('给选中的每一条统一加标签、改类型、设星标或已读')}
          >
            {translator('改字段…')}
          </button>
          <span className="grow" />
          <button onClick={() => setMulti([])}>{translator('取消选择')}</button>
        </div>
      )}
      {props.children}
    </div>
  )
}
