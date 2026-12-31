import { AUTH_CANCELLED_MESSAGE, AUTH_TIMEOUT_MESSAGE } from '../../shared/types'
import TrashView from './TrashView'
import DupesView from './DupesView'
import ImportView from './ImportView'
import AddByIdView from './AddByIdView'
import FullTextView from './FullTextView'
import NotesView from './NotesView'
import SetupGuide from './SetupGuide'
import { PaneBoundary } from './PaneBoundary'
import { describeActionFailure, friendlyError } from '../lib/actionFailure'
import { userDialogAnswer } from '../lib/dialogAnswer'
import { authorizeDecision, authorizeShouldShowLine, authorizeShouldSync } from '../lib/authorizeAnswer'
import { tokenAnswerIntent } from '../lib/tokenAnswer'
import { LIBRARY } from '../lib/view'
import type { useConfig } from '../lib/hooks/useConfig'
import type { useSelection } from '../lib/hooks/useSelection'
import type { useWindowSession } from '../lib/hooks/useWindowSession'
import type { useLibrary } from '../lib/hooks/useLibrary'
import type { usePdfDownloads } from '../lib/hooks/usePdfDownloads'
import type { useSearchControls } from '../lib/hooks/useSearchControls'
import type { useLibraryNotes } from '../lib/hooks/useLibraryNotes'
import type { useCatalog } from '../lib/hooks/useCatalog'
import type { useLibraryTrash } from '../lib/hooks/useLibraryTrash'
import type { useDocumentMenu } from '../lib/hooks/useDocumentMenu'
import type { usePaneActions } from '../lib/hooks/usePaneActions'

type Props = {
  config: ReturnType<typeof useConfig>
  selection: ReturnType<typeof useSelection>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  downloads: ReturnType<typeof usePdfDownloads>
  searchControls: ReturnType<typeof useSearchControls>
  annotations: ReturnType<typeof useLibraryNotes>
  catalog: ReturnType<typeof useCatalog>
  trash: ReturnType<typeof useLibraryTrash>
  rowMenu: ReturnType<typeof useDocumentMenu>
  paneActions: ReturnType<typeof usePaneActions>
  children: React.ReactNode
}

export function WorkspaceRoute(props: Props) {
  const { sort, dupeIgnores } = props.config
  const { selId, pinned } = props.selection
  const { view, setErr, tokenScope, translator, setShowSetup, setView } = props.session
  const { busy } = props.library
  const { syncAfterAuthorization, syncAndFetchPdfs } = props.downloads
  const { ftQuery, ftHits, ftSearching, ftStat, ftError, ftStopping, leaveView } = props.searchControls
  const { deletingAnn } = props.annotations
  const { docs, docsById, setup } = props.catalog
  const { restoringId } = props.trash
  const { openRowMenu } = props.rowMenu
  const { panes } = props.paneActions

  return (
    <PaneBoundary scope={view.kind}>
      {view.kind === 'add' ? (
        <AddByIdView
          docs={docs}
          onClose={panes.onAddClose}
          onAdded={panes.onAddAdded}
        />
      ) : view.kind === 'import' ? (
        <ImportView
          entries={view.entries}
          docs={docs}
          onClose={panes.onImportClose}
          onImported={panes.onImportImported}
        />
      ) : view.kind === 'fulltext' ? (
        <FullTextView
          query={ftQuery}
          hits={ftHits}
          searching={ftSearching}
          docById={docsById}
          sort={sort}
          status={ftStat}
          error={ftError}
          onRetry={panes.onFtRetry}
          onRetryStatus={panes.onFtRetryStatus}
          onClose={panes.onFtClose}
          onBuild={panes.onFtBuild}
          onClear={panes.onFtClear}
          stopping={ftStopping}
          onCancel={panes.onFtCancel}
          onOpenSettings={panes.onFtOpenSettings}
          onErr={setErr}
          onFocusSearch={panes.onFocusSearch}
          onOpen={panes.onOpen}
          onContextMenu={openRowMenu}
        />
      ) : view.kind === 'annotations' ? (
        <NotesView
          anns={view.anns}
          docById={docsById}
          onClose={panes.onNotesClose}
          onOpen={panes.onNotesOpen}
          onDelete={panes.onNotesDelete}
          deleting={deletingAnn}
          onErr={setErr}
          onCopy={panes.onNotesCopy}
        />
      ) : view.kind === 'dupes' ? (
        <DupesView
          groups={view.groups}
          ignored={dupeIgnores}
          onIgnore={panes.onDupesIgnore}
          onRestore={panes.onDupesRestore}
          onClose={panes.onDupesClose}
          onOpen={panes.onDupesOpen}
          openId={selId}
          onMerge={panes.onDupesMerge}
          onErr={setErr}
        />
      ) : setup ? (
        <SetupGuide
          step={setup}
          busy={busy}
          onAuthorize={async (clientId, clientSecret) => {
            const from = tokenScope.current.read()
            let r: { ok: boolean; error?: string } | undefined
            let ceiling: unknown
            try {
              r = await userDialogAnswer(window.api.authorize(clientId, clientSecret))
            } catch (e) {
              ceiling = e
            }
            const decision = authorizeDecision(
              r, ceiling, AUTH_TIMEOUT_MESSAGE, AUTH_CANCELLED_MESSAGE
            )
            const mayReport = tokenScope.current.mayReport(from)
            if (authorizeShouldSync(decision, mayReport)) {
              await syncAfterAuthorization()
              return null
            }
            if (!authorizeShouldShowLine(decision, mayReport)) return null
            if (decision.intent === 'timeout') {
              return translator('授权等待超时，请再试一次。')
            }
            return describeActionFailure(decision.failure, translator)
          }}
          onImportToken={async () => {
            const from = tokenScope.current.read()
            const what = translator('导入授权文件失败')
            const answer = await userDialogAnswer(window.api.importToken())
              .then((r) => ({ intent: tokenAnswerIntent(r), failure: r?.error as unknown }))
              .catch((e: unknown) => ({ intent: 'report' as const, failure: e }))
            if (!tokenScope.current.mayReport(from)) return
            if (answer.intent === 'sync') {
              try {
                await syncAfterAuthorization()
              } catch (e) {
                setErr(friendlyError(e, what, translator))
              }
            } else if (answer.intent === 'report') {
              setErr(friendlyError(answer.failure, what, translator))
            }
          }}
          onSync={() => void syncAndFetchPdfs(false).catch((e) =>
            setErr(friendlyError(e, translator('同步失败'), translator))
          )}
          onDismiss={() => {
            setShowSetup(false)
            if (view.kind === 'reauthorize') setView(LIBRARY)
          }}
        />
      ) : view.kind === 'trash' ? (
        <TrashView
          docs={view.docs}
          onClose={leaveView}
          onOpen={panes.onTrashOpen}
          openId={pinned?.id ?? null}
          onRestore={panes.onTrashRestore}
          restoringId={restoringId}
          onPurge={panes.onTrashPurge}
          onPurgeAll={panes.onTrashPurgeAll}
        />
      ) : (
        props.children
      )}
    </PaneBoundary>
  )
}
