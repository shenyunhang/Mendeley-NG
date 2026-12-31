import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useRef, type Dispatch, type SetStateAction } from 'react'
import type { Annotation, Doc, Library } from '../../../shared/types'
import { annotationPages } from '../annotationPages'
import { withoutIgnoredGroup } from '../ignoredGroups'
import { localAckAnswer } from '../localAckAnswer'
import type { DupeGroup } from '../dupes'
import { writeConfig } from '../configWrite'
import { LIBRARY } from '../view'
import type { useConfig } from './useConfig'
import type { useOverlayStack } from './useOverlayStack'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useSearchControls } from './useSearchControls'
import type { useReferenceSearch } from './useReferenceSearch'
import type { useLibraryNotes } from './useLibraryNotes'
import type { usePaperTabs } from './usePaperTabs'
import type { useLibraryTrash } from './useLibraryTrash'
import type { useDuplicateMerge } from './useDuplicateMerge'

function appendCreated(
  created: Doc[],
  setLib: Dispatch<SetStateAction<Library | null>>
): void {
  if (created.length) setLib((l) => (l ? { ...l, docs: [...l.docs, ...created] } : l))
}

// 中栏与结果面板共用稳定的事件入口，点击时才读取最新操作。
export function usePaneActions(input: {
  config: ReturnType<typeof useConfig>
  overlays: ReturnType<typeof useOverlayStack>
  session: ReturnType<typeof useWindowSession>
  library: ReturnType<typeof useLibrary>
  searchControls: ReturnType<typeof useSearchControls>
  references: ReturnType<typeof useReferenceSearch>
  annotations: ReturnType<typeof useLibraryNotes>
  papers: ReturnType<typeof usePaperTabs>
  trash: ReturnType<typeof useLibraryTrash>
  duplicates: ReturnType<typeof useDuplicateMerge>
}) {
  const { dupeIgnores, setDupeIgnores } = input.config
  const { setSetSec, setSettings } = input.overlays
  const { askConfirm, setView, searchRef } = input.session
  const { setLib } = input.library
  const {
    retrySearch, readFtStatus, setFtStat, buildIndex, clearIndex, cancelIndex, leaveView,
    onScope, clearSearch
  } = input.searchControls
  const { retryRefs, cancelRefsBuild, buildRefs } = input.references
  const { deleteAnnotation } = input.annotations
  const { openPaper } = input.papers
  const { restoreTrashed, purgeTrashed, purgeAllTrashed } = input.trash
  const { mergeDupesLive } = input.duplicates

  const paneLive = useRef({
    retrySearch, readFtStatus, setFtStat, askConfirm, buildIndex, clearIndex,
    cancelIndex, leaveView, openPaper, setView, onScope, setSetSec, setSettings,
    retryRefs, cancelRefsBuild, buildRefs, deleteAnnotation, clearSearch,
    setLib, restoreTrashed, purgeTrashed, purgeAllTrashed,
    dupeIgnores, setDupeIgnores, writeConfig
  })
  paneLive.current = {
    retrySearch, readFtStatus, setFtStat, askConfirm, buildIndex, clearIndex,
    cancelIndex, leaveView, openPaper, setView, onScope, setSetSec, setSettings,
    retryRefs, cancelRefsBuild, buildRefs, deleteAnnotation, clearSearch,
    setLib, restoreTrashed, purgeTrashed, purgeAllTrashed,
    dupeIgnores, setDupeIgnores, writeConfig
  }
  const paneDelegates = useRef<{
    onFtRetry: () => void
    onFtRetryStatus: () => void
    onFtClose: () => void
    onFtBuild: (rebuild: boolean) => void
    onFtClear: () => void
    onFtCancel: () => void
    onFtOpenSettings: () => void
    onRefsRetry: () => void
    onRefsCancel: () => void
    onRefsBuild: () => void
    onRefsClearSearch: () => void
    /** The two search panes' first screen points at the toolbar box. */
    onFocusSearch: () => void
    onRefsClose: () => void
    onOpen: (d: Doc, page: number) => void
    onNotesClose: () => void
    onNotesOpen: (d: Doc, page: number) => void
    onNotesDelete: (a: Annotation) => void
    onNotesCopy: (a: Annotation, d: Doc | undefined) => Promise<boolean>
    onAddClose: () => void
    onAddAdded: (docs: Doc[]) => void
    onImportClose: () => void
    onImportImported: (docs: Doc[]) => void
    onTrashOpen: (d: Doc) => void
    onTrashRestore: (id: string) => void
    onTrashPurge: (id: string) => void
    onTrashPurgeAll: () => void
    onDupesIgnore: (ids: string[]) => void
    onDupesRestore: (ids: string[]) => void
    onDupesClose: () => void
    onDupesOpen: (d: Doc) => void
    onDupesMerge: (g: DupeGroup, keeper: Doc) => Promise<void>
  } | null>(null)
  const panes = paneDelegates.current ??= {
    onFtRetry: () => paneLive.current.retrySearch(),
    onFtRetryStatus: () => {
      void paneLive.current.readFtStatus().then((s) => {
        if (s) paneLive.current.setFtStat(s)
      }).catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtClose: () => paneLive.current.leaveView(),
    onFtBuild: (rebuild: boolean) => {
      void (async () => {
        const live = paneLive.current
        if (rebuild) {
          const go = await live.askConfirm({
            title: '清空全文索引并从头重建？',
            body: '会重新读取全部本地 PDF，几千篇要几分钟。中途可以停，已经读进去的会留着。',
            ok: '重建'
          })
          if (!go) return
        }
        live.buildIndex(rebuild)
      })().catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtClear: () => {
      void (async () => {
        const live = paneLive.current
        const go = await live.askConfirm({
          title: '删除全文索引？',
          body: '搜索正文前需要重建一次。文献本身不受影响。',
          ok: '删除索引'
        })
        if (!go) return
        live.clearIndex()
      })().catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))
    },
    onFtCancel: () => paneLive.current.cancelIndex(),
    onFtOpenSettings: () => {
      paneLive.current.setSetSec('全文检索')
      paneLive.current.setSettings(true)
    },
    onRefsRetry: () => paneLive.current.retryRefs(),
    onRefsCancel: () => void paneLive.current.cancelRefsBuild(),
    onRefsBuild: () => void paneLive.current.buildRefs(),
    onRefsClearSearch: () => {
      paneLive.current.clearSearch()
      paneLive.current.onScope('all')
    },
    onFocusSearch: () => {
      searchRef.current?.focus()
      searchRef.current?.select()
    },
    onRefsClose: () => {
      paneLive.current.setView(LIBRARY)
      paneLive.current.onScope('all')
    },
    onOpen: (d: Doc, page: number) => paneLive.current.openPaper(d, page),
    onNotesClose: () => paneLive.current.setView(LIBRARY),
    onNotesOpen: (d: Doc, page: number) => {
      paneLive.current.setView(LIBRARY)
      paneLive.current.openPaper(d, page)
    },
    onNotesDelete: (a: Annotation) => void paneLive.current.deleteAnnotation(a),
    onNotesCopy: (a: Annotation, d: Doc | undefined) =>
      localAckAnswer(window.api.copyText(
        [a.note || a.text || '', d ? `${d.title ?? ''} · p${annotationPages(a)[0] ?? 1}` : '']
          .filter(Boolean)
          .join('\n')
      )),
    onAddClose: () => paneLive.current.setView(LIBRARY),
    onAddAdded: (created: Doc[]) => appendCreated(created, paneLive.current.setLib),
    onImportClose: () => paneLive.current.setView(LIBRARY),
    onImportImported: (created: Doc[]) => appendCreated(created, paneLive.current.setLib),
    // a trashed record is not in `docs`; openPaper holds the record
    // on its tab so the right pane has something to show later.
    onTrashOpen: (d: Doc) => paneLive.current.openPaper(d, null),
    onTrashRestore: (id: string) => void paneLive.current.restoreTrashed(id),
    onTrashPurge: (id: string) => void paneLive.current.purgeTrashed(id),
    onTrashPurgeAll: () => void paneLive.current.purgeAllTrashed(),
    onDupesIgnore: (ids) => {
      const live = paneLive.current
      const next = [...live.dupeIgnores, ids]
      live.setDupeIgnores(next)
      void live.writeConfig({ dupeIgnores: next })
    },
    onDupesRestore: (ids) => {
      // The pane names a decision by its sorted-id key. Restoring
      // uses the same key so the two answers cannot drift apart.
      const live = paneLive.current
      const next = withoutIgnoredGroup(live.dupeIgnores, ids)
      live.setDupeIgnores(next)
      void live.writeConfig({ dupeIgnores: next })
    },
    onDupesClose: () => paneLive.current.setView(LIBRARY),
    onDupesOpen: (d) => paneLive.current.openPaper(d, null),
    onDupesMerge: (g, keeper) => mergeDupesLive.current(g, keeper)
  }

  return { panes }
}
