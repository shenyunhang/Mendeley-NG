import DocTable from './DocTable'
import SearchResults from './SearchResults'
import RefsView from './RefsView'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useSelection } from '../lib/hooks/useSelection'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useSearchControls } from '../lib/hooks/useSearchControls'
import type { useReferenceSearch } from '../lib/hooks/useReferenceSearch'
import type { useCitationRefresh } from '../lib/hooks/useCitationRefresh'
import type { useLibraryNotes } from '../lib/hooks/useLibraryNotes'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { useSavedPresets } from '../lib/hooks/useSavedPresets'
import type { useRowNavigation } from '../lib/hooks/useRowNavigation'
import type { useDocumentActions } from '../lib/hooks/useDocumentActions'
import type { useDocumentMenu } from '../lib/hooks/useDocumentMenu'
import type { usePaneActions } from '../lib/hooks/usePaneActions'

type Props = {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  searchControls: ReturnType<typeof useSearchControls>
  references: ReturnType<typeof useReferenceSearch>
  citations: ReturnType<typeof useCitationRefresh>
  annotations: ReturnType<typeof useLibraryNotes>
  catalog: ReturnType<typeof useCatalog>
  presets: ReturnType<typeof useSavedPresets>
  rows: ReturnType<typeof useRowNavigation>
  details: ReturnType<typeof useDocumentActions>
  rowMenu: ReturnType<typeof useDocumentMenu>
  paneActions: ReturnType<typeof usePaneActions>
}

export function CatalogResults(props: Props) {
  const { fontSize, cols, colWidths, sort } = props.config
  const { multi, selId } = props.selection
  const { setErr } = props.session
  const { scope, query, refsHits, toggleSettings } = props.searchControls
  const {
    refsBuilding, refsStopped, refsStopping, refsSearching, refsProgress, refsStatus,
    refsError, refsErrorDetail
  } = props.references
  const { citationCountValues } = props.citations
  const { noteMap } = props.annotations
  const { docsById, filtered, filteredIndex, deferredQuery, nearTerms, emptyState } = props.catalog
  const { setColWidth, moveCol, sortBy } = props.presets
  const { onRowSelect, clearSelection } = props.rows
  const { toggleStar } = props.details
  const { openRowMenu } = props.rowMenu
  const { panes } = props.paneActions

  return (
    <>
      {scope === 'references' ? (
        <RefsView
          query={query}
          hits={refsHits}
          docById={docsById}
          building={refsBuilding}
          stopped={refsStopped}
          stopping={refsStopping}
          searching={refsSearching}
          progress={refsProgress}
          status={refsStatus}
          error={refsError}
          errorDetail={refsErrorDetail}
          onRetry={panes.onRefsRetry}
          onCancel={panes.onRefsCancel}
          onBuild={panes.onRefsBuild}
          onClearSearch={panes.onRefsClearSearch}
          onClose={panes.onRefsClose}
          onOpenSettings={toggleSettings}
          onErr={setErr}
          onFocusSearch={panes.onFocusSearch}
          onOpen={panes.onOpen}
          onContextMenu={openRowMenu}
        />
      ) : query.trim() ? (
        <SearchResults
          docs={filtered}
          indexById={filteredIndex}
          query={deferredQuery}
          searching={deferredQuery !== query}
          nearTerms={nearTerms}
          noteMap={noteMap}
          fontSize={fontSize}
          multi={multi}
          selectedId={selId}
          empty={emptyState}
          onContextMenu={openRowMenu}
          onSelect={onRowSelect}
          onClearSelection={clearSelection}
        />
      ) : (
        <DocTable
          key={props.catalog.twoLines ? 'summary' : 'table'}
          twoLines={props.catalog.twoLines}
          docs={filtered}
          indexById={filteredIndex}
          fontSize={fontSize}
          cols={cols}
          citationCounts={citationCountValues}
          colWidths={colWidths}
          onColWidth={setColWidth}
          onColMove={moveCol}
          sort={sort}
          onSort={sortBy}
          multi={multi}
          selectedId={selId}
          empty={emptyState}
          onContextMenu={openRowMenu}
          onToggleStar={toggleStar}
          onSelect={onRowSelect}
          onClearSelection={clearSelection}
        />
      )}
    </>
  )
}
