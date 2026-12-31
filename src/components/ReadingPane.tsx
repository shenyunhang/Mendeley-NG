import { boundedSkipSampleName } from '../../shared/skipSample'
import TrashedDocPanel from './TrashedDocPanel'
import { DEFAULT_RIGHT_PCT, RIGHT_MAX, RIGHT_MIN } from '../lib/panes'
import DetailsPanel from './DetailsPanel'
import Splitter from './Splitter'
import { PaneBoundary } from './PaneBoundary'
import CopyValueButton from './CopyValueButton'
import { clampText } from '../lib/textClamp'
import type { useSelection } from '../lib/hooks/useSelection'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useLibrary } from '../lib/hooks/useLibrary'
import type { useCitationRefresh } from '../lib/hooks/useCitationRefresh'
import type { useLibraryNotes } from '../lib/hooks/useLibraryNotes'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { usePaperTabs } from '../lib/hooks/usePaperTabs'
import type { useDocumentActions } from '../lib/hooks/useDocumentActions'
import type { useLibraryTrash } from '../lib/hooks/useLibraryTrash'
import type { usePaneWidths } from '../lib/hooks/usePaneWidths'

type Props = {
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  citations: ReturnType<typeof useCitationRefresh>
  annotations: ReturnType<typeof useLibraryNotes>
  catalog: ReturnType<typeof useCatalog>
  papers: ReturnType<typeof usePaperTabs>
  details: ReturnType<typeof useDocumentActions>
  trash: ReturnType<typeof useLibraryTrash>
  layout: ReturnType<typeof usePaneWidths>
  reader: React.ReactNode
}

export function ReadingPane(props: Props) {
  const { selId } = props.selection
  const { translator, setErr } = props.session
  const { folders } = props.library
  const { citationCounts } = props.citations
  const { notes, reloadNotes } = props.annotations
  const { selected } = props.catalog
  const {
    showRightPane, openPapers, pinOpenPaper, activatePaper, closePaper, rightTab, setRightTab
  } = props.papers
  const { pinnedSelected, detailsSaved, detailsTrash, detailsToggleFolder } = props.details
  const { restoreTrashed, restoringId, purgeTrashed } = props.trash
  const { dragRight, setRight, effective } = props.layout
  const { reader } = props

  return (
    <>
      {showRightPane && (
        <>
          <Splitter
            onMove={dragRight}
            onReset={() => setRight(DEFAULT_RIGHT_PCT)}
            onNudge={(d) => setRight(effective.rightPct - d / 10)}
            title={translator('拖动改变阅读栏宽度，双击复位')}
            ariaLabel={translator('阅读栏宽度')}
            value={effective.rightPct} min={RIGHT_MIN} max={RIGHT_MAX}
          />

          <div className="pane pane-right" style={{ flexBasis: `${effective.rightPct}%` }}>
            {openPapers.length ? (
              <div className="paper-tabs">
                {openPapers.map((p) => (
                  <div
                    key={p.id}
                    data-id={p.id}
                    className={
                      'paper-tab' +
                      (selId === p.id ? ' active' : '') +
                      (p.preview ? ' preview' : '')
                    }
                    onDoubleClick={() => pinOpenPaper(p.id)}
                  >
                    <button
                      className="paper-tab-label"
                      title={boundedSkipSampleName(p.doc.title)}
                      aria-current={selId === p.id ? 'true' : undefined}
                      onClick={() => activatePaper(p)}
                    >
                      {p.doc.title || translator('(无标题)')}
                      {p.preview && (
                        <span className="sr-only">{translator('预览标签')}</span>
                      )}
                    </button>
                    {p.preview && (
                      <button
                        className="paper-tab-pin"
                        title={translator('固定这个标签')}
                        aria-label={translator('固定这个标签')}
                        onClick={() => pinOpenPaper(p.id)}
                      >
                        ●
                      </button>
                    )}
                    <button
                      className="paper-tab-close"
                      title={translator('关闭这篇文献')}
                      aria-label={translator('关闭这篇文献')}
                      onClick={(e) => closePaper(p.id, e.currentTarget)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="pane-head">
              <button
                className={(rightTab === 'details' ? 'primary ' : '') + 'mini-btn'}
                aria-pressed={rightTab === 'details'}
                onClick={() => setRightTab('details')}
              >
                {translator('详情')}
              </button>
              <button
                className={(rightTab === 'pdf' ? 'primary ' : '') + 'mini-btn'}
                aria-pressed={rightTab === 'pdf'}
                onClick={() => setRightTab('pdf')}
              >
                PDF
              </button>
              <span className="grow" />
              {selected?.citation_key && (
                <>
                  <span className="badge" title={boundedSkipSampleName(selected.citation_key)}>
                    {clampText(selected.citation_key, 60)}
                  </span>
                  <CopyValueButton
                    value={selected.citation_key}
                    failure="复制失败"
                    label="把引用键复制到剪贴板"
                    onErr={setErr}
                  />
                </>
              )}
            </div>
            <PaneBoundary scope={rightTab + ':' + (selected?.id ?? '')}>
              {!selected ? null : pinnedSelected && rightTab === 'details' ? (
                <TrashedDocPanel
                  doc={selected}
                  onRestore={() => void restoreTrashed(selected.id)}
                  restoring={restoringId === selected.id}
                  onPurge={() => void purgeTrashed(selected.id)}
                  onOpenPdf={() => setRightTab('pdf')}
                  onErr={setErr}
                />
              ) : rightTab === 'details' ? (
                <DetailsPanel
                  doc={selected}
                  citationCounts={citationCounts[selected.id]}
                  folders={folders}
                  onSaved={detailsSaved}
                  onTrash={detailsTrash}
                  notes={notes}
                  onLoadNotes={reloadNotes}
                  onToggleFolder={detailsToggleFolder}
                  onErr={setErr}
                />
              ) : (
                reader
              )}
            </PaneBoundary>
          </div>
        </>
      )}
    </>
  )
}
