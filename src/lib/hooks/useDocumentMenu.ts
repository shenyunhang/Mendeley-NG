import { useCallback, useMemo, useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { rowMenuFacts } from '../rowMenuFacts'
import { rowMenuDisabledHint } from '../rowMenuHints'
import { type RowMenuItem } from '../../components/RowMenu'
import { runBoundAcknowledgedAction } from '../localAckAnswer'
import { formatFileNames } from '../importPdfBatch'
import type { RowMenuAnchor } from '../contextMenuKey'
import { documentDoi } from '../documentSourceLinks'
import { clampText } from '../textClamp'
import { copyReceiptAfter } from '../copyReceipt'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useBatchFeedback } from './useBatchFeedback'
import type { useCatalog } from './useCatalog'
import type { useRowNavigation } from './useRowNavigation'
import type { useFolderActions } from './useFolderActions'
import type { useLibraryTrash } from './useLibraryTrash'
import type { useBatchEditing } from './useBatchEditing'
import type { useLibraryExport } from './useLibraryExport'

export function useDocumentMenu(input: {
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  feedback: ReturnType<typeof useBatchFeedback>
  catalog: ReturnType<typeof useCatalog>
  rows: ReturnType<typeof useRowNavigation>
  folderActions: ReturnType<typeof useFolderActions>
  trash: ReturnType<typeof useLibraryTrash>
  editing: ReturnType<typeof useBatchEditing>
  exportActions: ReturnType<typeof useLibraryExport>
}) {
  const { multi } = input.selection
  const { translator, setErr } = input.session
  const { flashCopyReceipt } = input.feedback
  const { docsById } = input.catalog
  const { multiSet, selectedDocs } = input.rows
  const { currentFolder, folderBatch } = input.folderActions
  const { trashDocs } = input.trash
  const { setFlagsFor } = input.editing
  const { copyCitation } = input.exportActions

  /** The open row menu, positioned where the right click landed. */
  const [menu, setMenu] = useState<{ x: number; y: number; docId: string } | null>(null)

  const openRowMenu = useCallback((d: Doc, e: RowMenuAnchor) => {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, docId: d.id })
  }, [])

  const menuTargets = (id: string): Doc[] => {
    if (multi.length > 1 && multiSet.has(id)) {
      return selectedDocs
    }
    const d = docsById.get(id)
    return d ? [d] : []
  }

  const menuList = useMemo(
    () => (menu ? menuTargets(menu.docId) : []),
    [menu, multi.length, multiSet, docsById, selectedDocs]
  )
  const menuFacts = useMemo(
    () => rowMenuFacts(menuList, currentFolder?.id, documentDoi),
    [menuList, currentFolder?.id]
  )

  const rowMenuLive = useRef({
    copyCitation, setFlagsFor, folderBatch, trashDocs, translator, setErr
  })
  const rowMenuItems = useMemo<RowMenuItem[]>(() => {
    const list = menuList
    const { starred, unread, dois, inFolder, localPdf, localPdfs } = menuFacts
    const many = list.length > 1
    const label = (base: string) =>
      many
        ? translator(base + '（{n} 条）', { n: list.length })
        : translator(base)
    return [
      {
        label: label('复制引文'),
        title: translator('按工具条上选的样式'),
        run: () => void rowMenuLive.current.copyCitation(list)
      },
      {
        label: translator('复制 BibTeX 条目'),
        run: () => void rowMenuLive.current.copyCitation(list, 'bibtex')
      },
      {
        label: translator('复制标题'),
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(list.map((d) => d.title ?? '').join('\n')),
            '复制失败', translator, setErr
          ),
          'titles', list.length, translator,
          flashCopyReceipt
        )
      },
      {
        label: translator('复制 DOI'),
        disabled: !dois.length,
        title: dois.length
          ? formatFileNames(dois.map((x) => x.id))
          : rowMenuDisabledHint(translator, 'doi', many, dois.length, false),
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(dois.map((x) => x.id).join('\n')),
            '复制 DOI 失败', translator, setErr
          ),
          'dois', dois.length, translator,
          flashCopyReceipt
        )
      },
      {
        label: localPdfs.length > 1
          ? translator('复制文件路径（{n} 条）', { n: localPdfs.length })
          : translator('复制文件路径'),
        disabled: !localPdfs.length,
        title: localPdfs.length ? formatFileNames(localPdfs) : translator('这些没有本地 PDF'),
        run: () => void copyReceiptAfter(
          runBoundAcknowledgedAction(
            () => window.api.copyText(localPdfs.join('\n')),
            '复制文件路径失败', translator, setErr
          ),
          // The count is the number of files that will land on the clipboard,
          // not the size of the selection; see the label above.
          'paths', localPdfs.length, translator,
          flashCopyReceipt
        )
      },
      {
        label: translator('打开原文 ↗'),
        disabled: dois.length !== 1,
        title: dois.length === 1
          ? dois[0]!.url
          : rowMenuDisabledHint(translator, 'doi', many, dois.length, false),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.openExternal(dois[0]!.url),
          '打开原文失败', translator, setErr
        )
      },
      { sep: true },
      {
        label: label(starred ? '取消星标' : '加星标'),
        run: () => void rowMenuLive.current.setFlagsFor(
          list, { starred: !starred }, starred ? '取消星标' : '加星标'
        )
      },
      {
        label: label(unread ? '标为已读' : '标为未读'),
        run: () =>
          void rowMenuLive.current.setFlagsFor(
            list, { read: unread ? true : false }, unread ? '标为已读' : '标为未读'
          )
      },
      { sep: true },
      {
        label: translator('在文件夹中显示'),
        disabled: list.length !== 1 || !localPdf,
        title: localPdf ?? rowMenuDisabledHint(translator, 'pdf', many, localPdfs.length, true),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.revealPdf(localPdf!),
          '显示文件失败', translator, setErr
        )
      },
      {
        label: translator('用系统程序打开'),
        disabled: list.length !== 1 || !localPdf,
        title: localPdf ?? rowMenuDisabledHint(translator, 'pdf', many, localPdfs.length, true),
        run: () => void runBoundAcknowledgedAction(
          () => window.api.openPdfExternally(localPdf!),
          '打开文件失败', translator, setErr
        )
      },
      ...(currentFolder
        ? [
            { sep: true },
            {
              label: many
                ? translator('移出「{name}」（{n} 条）', {
                    name: currentFolder.name,
                    n: list.length
                  })
                : translator('移出「{name}」', { name: currentFolder.name }),
              disabled: !inFolder,
              title: translator('从这个文件夹里去掉，文献本身保留'),
              run: () => void rowMenuLive.current.folderBatch(list, currentFolder.id, 'remove')
            }
          ]
        : []),
      { sep: true },
      {
        label: label('移入回收站'),
        danger: true,
        run: () => void rowMenuLive.current.trashDocs(list)
      }
    ]
  }, [menuList, menuFacts, currentFolder, translator])
  // The menu's items are memoised above, so their actions read the newest
  // functions through this handle rather than holding one render's copies.
  rowMenuLive.current = {
    copyCitation, setFlagsFor, folderBatch, trashDocs, translator, setErr
  }

  const menuHead = (() => {
    if (!menu) return ''
    const targets = menuList
    return targets.length > 1
      ? translator('{n} 条选中', { n: targets.length })
      : docsById.get(menu.docId)?.title ?? ''
  })()
  const headLabel = menu ? clampText(docsById.get(menu.docId)?.title ?? '', 40) : ''

  return { menu, setMenu, openRowMenu, menuList, rowMenuItems, menuHead, headLabel }
}
