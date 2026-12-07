import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Doc, Folder, Library, SyncStatus } from '../../../shared/types'
import { reconcileSyncWrite, reconcileTrashIds } from '../../../shared/libraryReconcile'
import { createLocalLibraryReader, type LocalLibraryRead, type ManualSyncError } from '../offline'

/**
 * The library, and the two ways it arrives.
 *
 * Everything here is about one question: what does this machine currently
 * know about the reader's papers.  The cache on disk, the pull from the
 * cloud, whether there is a token to pull with, and how far the pull has got.
 * The app's other concerns — which folder is open, what is selected, what the
 * columns are — are none of this hook's business, which is the whole reason it
 * can be read on its own.
 *
 * `setLib` is handed out rather than kept private because the catalogue is
 * edited in place all over the app: a paper trashed, a folder membership
 * added, a PDF matched, all change the cached library directly so the list
 * does not have to wait for the cloud to be asked again.
 */
export function useLibrary(syncOnStart: boolean, onError: (failure: ManualSyncError | null) => void) {
  const [lib, setLib] = useState<Library | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  /** `null` means the question has not been answered yet, which is not the
   *  same as "no": a first-run guide shown because a token check was assumed
   *  rather than read is a guide shown to somebody who is already signed in. */
  const [hasToken, setHasToken] = useState<boolean | null>(null)
  const [version, setVersion] = useState('')
  /** Read synchronously, so an effect or a pull starting in this commit sees
   *  the library that is actually on screen rather than a closure from mount. */
  const libRef = useRef<Library | null>(null)
  libRef.current = lib
  /** Two pulls can overlap (start-up plus a manual click). A single boolean
   *  used to go false as soon as the first one finished, leaving the button
   *  showing "idle" while the second was still writing. */
  const busyCount = useRef(0)
  const [cachePhase, setCachePhase] = useState<LocalLibraryRead['phase']>('loading')
  const [localReader] = useState(() => createLocalLibraryReader(
    () => window.api.loadLibrary(),
    (result) => {
      if (libRef.current !== null) return
      setCachePhase(result.phase)
      if (result.phase === 'ready') {
        setLib(result.library)
        setFolders(result.library.folders)
      }
    }
  ))

  const applyPull = useCallback(
    (r: { docs: Doc[]; folders: Folder[]; trashedIds?: string[] }, started: Doc[]) => {
      // The answer from a pull is the cloud's view of the disk. Anything the
      // reader did in this window while it ran — a star, a restored paper, a
      // downloaded PDF — is only in React state, so replacing the state with
      // r.docs threw it away. The same three-way rule the main process uses
      // protects those local edits here too.
      //
      // That rule needs the same deletion inputs, not an empty trash set: the
      // main process answers with the GET /trash id set its own reconcile
      // used, and an id that was in our starting snapshot but is absent from
      // its answer was dropped there too (a deletion on either side). Without
      // them reconcileSyncWrite appends the stale in-memory row as a "local
      // addition" and the screen disagrees with library.json forever.
      // 同步结果优先，即使磁盘读取在同一次 React 提交之前才返回。
      localReader.cancel()
      const trashedIds = reconcileTrashIds(r.docs, started, r.trashedIds)
      setLib((l) => ({
        docs: reconcileSyncWrite({
          started,
          proposed: r.docs,
          current: l?.docs ?? null,
          trashedIds
        }),
        folders: r.folders,
        syncedAt: new Date().toISOString()
      }))
      setFolders(r.folders)
    },
    [localReader]
  )

  useEffect(() => {
    void localReader.read()
    return localReader.cancel
  }, [localReader])

  useEffect(() => {
    window.api.appVersion().then(setVersion).catch((e) => ignoreFailure(FAILURE.appVersionCosmetic, e))
    window.api.hasToken().catch(() => false).then((found) => setHasToken((known) => known ?? found))
    // 手动失败有可操作的提示，启动失败保持安静，不在状态栏另留一条原始错误。
    return window.api.onSyncStatus((s) => setStatus(s.phase === 'error' ? null : s))
  }, [])

  /** `full` re-pulls the whole library.  Incremental is the default because a
   *  5.6k-document pull takes long enough to be annoying, but deletions are
   *  only visible to a full one, which is why that stays one click away. */
  const sync = useCallback(
    async (full = false) => {
      const started = libRef.current?.docs ?? []
      busyCount.current++
      setBusy(true)
      onError(null)
      try {
        const r = await window.api.sync(full).catch((e: unknown) => ({ error: String(e) }))
        if ('error' in r) {
          onError({ reason: r.error, full })
        } else {
          applyPull(r, started)
        }
        // handed back so a caller that wants to do something *after* a
        // successful pull (bring down missing PDFs) can tell success from a
        // failure without asking the API twice
        return r
      } finally {
        busyCount.current--
        setBusy(busyCount.current > 0)
      }
    },
    [onError, applyPull]
  )

  /**
   * One quiet pull at start-up.
   *
   * The library on disk is a cache of the cloud, and a cache refreshed only
   * when somebody remembers to press 同步 is stale by exactly the work done
   * on the other machine.  Incremental, because a full pull of five thousand
   * papers is long enough to be noticed and nothing here needs it.
   *
   * Silent, and that is the whole design: an error banner on every launch that
   * happened to be offline is worse than a list that is a few hours behind,
   * and the reader never asked to be told.  Whoever wants to know can press
   * the button, which is loud on purpose.
   *
   * It waits for the token question to be answered rather than assuming it —
   * `sync` throws `NO_TOKEN` otherwise, and an error at start-up is the one
   * kind of error that gets read.
   */
  const startedSync = useRef(false)
  useEffect(() => {
    if (!syncOnStart || hasToken !== true || startedSync.current) return
    startedSync.current = true
    const started = libRef.current?.docs ?? []
    window.api
      .sync(false)
      .then((r) => {
        if (r && !('error' in r)) {
          applyPull(r, started)
          // The papers are not the only thing with a cloud copy. A highlight
          // made on another machine, or one drawn here but not uploaded yet,
          // used to wait until somebody opened that PDF and pressed the button.
          // Same switch, same silence, and nothing here waits for the answer.
          void window.api
            .syncAnnotationsAtStart()
            .catch((e) => ignoreFailure(FAILURE.startupAnnotationSync, e))
        }
      })
      .catch(() => {
        /* a start-up pull that failed is not news: the cached library is
           still on screen, and the button says when it last worked */
      })
  }, [syncOnStart, hasToken, applyPull])

  /** A token has just been imported.  The answer is asserted rather than
   *  asked again, because the guide is waiting on it and a round trip through
   *  the main process would leave the button doing nothing for a moment. */
  const markToken = useCallback(() => {
    // 接入成功后调用方会立即手动同步，不再为同一次接入排一次启动同步。
    startedSync.current = true
    setHasToken(true)
  }, [])

  const localPhase: LocalLibraryRead['phase'] = lib === null ? cachePhase : 'ready'
  return {
    lib, setLib, folders, setFolders, status, busy, hasToken, version, sync, markToken,
    cachePhase: localPhase, retryLocalRead: localReader.read
  }
}
