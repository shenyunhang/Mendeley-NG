import { useDeferredValue, useMemo, useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { createSavedCountCounter } from '../savedCounts'
import { createFolderCountCounter } from '../folderCounts'
import { createDocumentIndexCache } from '../documentIndexes'
import { createLibrarySearchAnswerCache } from '../librarySearchAnswer'
import { isMetadataScope } from '../searchScope'
import { createHayCache } from '../haystacks'
import { createLibraryOrderCache } from '../libraryOrder'
import { FILTER_LABEL, FILTER_TEST, type ListFilter } from '../filters'
import { buildTree, byName } from '../tree'
import { libraryStartView } from '../offline'
import { resolveSelected } from '../selectedDoc'
import type { useConfig } from './useConfig'
import type { useSelection } from './useSelection'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useSearchControls } from './useSearchControls'
import type { useCitationRefresh } from './useCitationRefresh'
import type { useLibraryNotes } from './useLibraryNotes'
import type { useLibraryImport } from './useLibraryImport'

const EMPTY_LIBRARY_DOCS: Doc[] = []

// 按文献、语料和排序分别缓存，输入或进度变化不触发无关的全库计算。
export function useCatalog(input: {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  searchControls: ReturnType<typeof useSearchControls>
  citations: ReturnType<typeof useCitationRefresh>
  annotations: ReturnType<typeof useLibraryNotes>
  imports: ReturnType<typeof useLibraryImport>
}) {
  const { sort, saved } = input.config
  const { multi, selId, pinned } = input.selection
  const { view, showSetup, translator, setView, setShowSetup } = input.session
  const { lib, cachePhase, hasToken, folders, retryLocalRead } = input.library
  const {
    query, ftQuery, scope, folderId, filters, ftStat, searchInFullText, setFilters,
    clearFilters
  } = input.searchControls
  const { citationCountValues } = input.citations
  const { noteMap } = input.annotations
  const { openImportFiles } = input.imports

  const docs = lib?.docs ?? EMPTY_LIBRARY_DOCS

  const documentIndexes = useMemo(() => createDocumentIndexCache(), [])
  const docsById = useMemo(() => documentIndexes.docsById(docs), [docs, documentIndexes])

  const docsByIdRef = useRef(docsById)
  docsByIdRef.current = docsById

  const deferredQuery = useDeferredValue(query)

  const deferredHitQuery = useDeferredValue(view.kind === 'fulltext' ? ftQuery : query)

  const hayCache = useMemo(() => createHayCache(), [])
  const { haystack, foldedHay, compactFoldedHay, corpusWords, corpusVersion } = useMemo(
    () => hayCache.build(docs, scope, (id) => noteMap[id]),
    [docs, noteMap, scope, hayCache]
  )
  const startView = libraryStartView(cachePhase, docs.length, hasToken, showSetup)
  const setup: 'token' | 'sync' | null = view.kind === 'reauthorize' ? 'token'
    : view.kind === 'library' && (startView === 'token' || startView === 'sync') ? startView : null
  const tree = useMemo(() => buildTree(folders), [folders])

  const folderIds = useMemo(
    () => (folderId ? new Set(tree.subtree.get(folderId) ?? [folderId]) : null),
    [folderId, tree]
  )

  const sortedFolders = useMemo(() => [...folders].sort(byName), [folders])

  const folderOptions = useMemo(
    () => sortedFolders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>),
    [sortedFolders]
  )

  const folderCounter = useMemo(() => createFolderCountCounter(), [])
  const folderCount = useMemo(
    () => folderCounter.counts({ docs, folders, subtree: tree.subtree }),
    [docs, folders, tree, folderCounter]
  )

  const searchAnswer = useMemo(() => createLibrarySearchAnswerCache(), [])
  const search = useMemo(
    () =>
      searchAnswer.compute({
        docs,
        query: deferredQuery,
        filters,
        folderIds,
        haystack,
        foldedHay,
        compactFoldedHay,
        corpusWords,
        metadataScope: isMetadataScope(scope)
      }),
    [
      docs,
      folderIds,
      deferredQuery,
      filters,
      haystack,
      foldedHay,
      compactFoldedHay,
      corpusWords,
      scope,
      searchAnswer
    ]
  )

  const libraryOrder = useMemo(() => createLibraryOrderCache(), [])
  const sortedAll = useMemo(
    () => libraryOrder.sorted(docs, sort, citationCountValues),
    [docs, sort, citationCountValues, libraryOrder]
  )
  const filtered = useMemo(
    () => libraryOrder.filtered(sortedAll, search.matched),
    [sortedAll, search.matched, libraryOrder]
  )

  const filteredIndex = useMemo(
    () => documentIndexes.rowNumbers(filtered),
    [filtered, documentIndexes]
  )
  /** For a near match, the words that really occur in the paper. The card
   *  marks these instead of the query, which may differ by one character. */
  const nearTerms = search.nearTerms

  const filterCounts = search.counts

  const filteredRef = useRef<Doc[]>([])
  filteredRef.current = filtered
  const multiRef = useRef<string[]>([])
  multiRef.current = multi

  const selected = useMemo(
    () => resolveSelected(selId, docsById, pinned),
    [selId, docsById, pinned]
  )

  const savedCounter = useMemo(() => createSavedCountCounter(), [])
  const savedCounts = useMemo(
    () => savedCounter.counts({
      docs,
      saved,
      subtree: tree.subtree,
      testFor: (k) => FILTER_TEST[k as ListFilter],
      haystack,
      foldedHay,
      corpusWords,
      compactFoldedHay,
      corpusVersion,
      versionFor: (d) => hayCache.formsFor(d, scope, noteMap[d.id]).version
    }),
    [saved, docs, tree, haystack, foldedHay, corpusWords, compactFoldedHay,
      corpusVersion, noteMap, scope, hayCache, savedCounter]
  )

  const emptyFolderName = useMemo(
    () => (folderId ? folders.find((x) => x.id === folderId)?.name ?? null : null),
    [folderId, folders]
  )

  const ftIndexEmpty = !!ftStat && ftStat.indexed === 0
  const emptyState = useMemo(() => {
    if (!docs.length) {
      if (startView === 'loading') {
        return <div className="empty" role="status"><span className="busy-dot" />{translator('正在读取本地文献库…')}</div>
      }
      const canRetry = startView === 'failed' || startView === 'unavailable'
      return (
        <div className="empty">
          {canRetry ? (
            <>
              <p role="status">{startView === 'failed'
                ? translator('本地文献库读取失败。') : translator('未读到本地文献库。')}</p>
              <p className="sub">{startView === 'failed'
                ? translator('请检查文献库文件的读取权限或从备份恢复后重试。重新读取不会覆盖文件。')
                : translator('如果这台设备上已有文献，可以重新读取。这个操作不需要账号，也不会同步云端。')}</p>
              <button onClick={retryLocalRead}>{translator('重新读取本地库')}</button>
            </>
          ) : (
            <>
              <p>{translator('本地库还没有文献。')}</p>
              <p className="sub">{translator('拖入 PDF 或点下面的按钮导入，都不需要账号；只有同步云端需要。')}</p>
              <p className="sub">{translator('没有 PDF 也能先建阅读清单：贴一个 DOI 或 arXiv id 就行。')}</p>
            </>
          )}
          {startView !== 'failed' && (
            <button onClick={() => void openImportFiles()}>
              {translator('导入 PDF…')}
            </button>
          )}
          {startView !== 'failed' && (
            <button className="primary" onClick={() => setView({ kind: 'add' })}>
              {translator('按标识符添加…')}
            </button>
          )}
          {startView !== 'failed' && hasToken !== null && (
            <button onClick={() => setShowSetup(true)}>
              {hasToken ? translator('查看同步选项') : translator('接入 Mendeley 账号…')}
            </button>
          )}
        </div>
      )
    }
    const bits: string[] = []
    if (deferredQuery.trim()) {
      bits.push(translator('「{query}」', { query: deferredQuery.trim() }))
    }
    if (emptyFolderName) {
      bits.push(translator('文件夹「{name}」', { name: emptyFolderName }))
    }
    for (const k of filters) bits.push(translator(FILTER_LABEL[k]))
    return (
      <div className="empty" role="status">
        <p>{bits.length
          ? translator('{bits} 之下没有文献', { bits: bits.join(' · ') })
          : translator('没有匹配的文献')}</p>
        {deferredQuery.trim() && view.kind !== 'fulltext' && isMetadataScope(scope) ? (
          <>
            <p className="sub">
              {translator('搜的是书目字段：标题、作者、期刊、摘要、标签和你写的笔记。PDF 正文里的内容要用「全文」搜索{hint}。', {
                hint: ftIndexEmpty ? translator('（要先建一次索引）') : ''
              })}
            </p>
            <button className="ft-empty-action" onClick={() => searchInFullText(deferredQuery.trim())}>
              {translator('用这个词搜 PDF 正文')}
            </button>
          </>
        ) : null}
        {filters.length ? (
          <button className="ft-empty-action" onClick={() => setFilters([])}>
            {translator('只清空筛选')}
          </button>
        ) : null}
        {bits.length ? (
          <button className="ft-empty-action" onClick={clearFilters}>
            {translator('清空这些条件')}
          </button>
        ) : null}
      </div>
    )
  }, [docs.length, startView, retryLocalRead, hasToken, translator, deferredQuery, folderId,
    emptyFolderName, filters, view.kind, ftIndexEmpty, clearFilters, scope])

  // The compact projection belongs to this window, never to the persisted column layout.
  const [twoLines, setTwoLines] = useState(false)
  const showListSwitch = scope !== 'references' && !query.trim()
  return {
    twoLines, setTwoLines, showListSwitch,
    docs, docsById, docsByIdRef, deferredQuery, deferredHitQuery, setup, tree, folderOptions,
    folderCount, filtered, filteredIndex, nearTerms, filterCounts, filteredRef, multiRef,
    selected, savedCounts, emptyState
  }
}
