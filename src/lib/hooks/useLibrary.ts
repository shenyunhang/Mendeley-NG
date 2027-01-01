import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { ipcErrorText } from '../../../shared/errorAnswer'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Doc, Folder, Library, SyncStatus } from '../../../shared/types'
import { protectLocalAdditions, reconcileSyncWrite, reconcileTrashIds } from '../../../shared/libraryReconcile'
import { createLocalLibraryReader, type LocalLibraryRead, type ManualSyncError } from '../offline'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS, STARTUP_SYNC_TIMEOUT_MS, MANUAL_SYNC_TIMEOUT_MS } from '../timing'
import { localCacheAnswer } from '../actionAnswer'
import { boundedLocalRead } from '../boundedLocalRead'
import { createSyncStatusPublisher } from '../syncStatusPush'
import { summarizeAnnotationSkips } from '../annotationSyncSkips'
import { startupMarksAnswer } from '../startupMarksAnswer'
import { syncIdleDelayMs } from '../syncLine'
import { folderAnswerOrCurrent, libraryAnswerChanged, libraryAnswerOrCurrent } from '../../../shared/libraryAnswer'
import {
  createLibrarySnapshotReads,
  snapshotLibraryAnswer
} from '../librarySnapshot'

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
export function useLibrary(
  syncOnStart: boolean,
  onError: (failure: ManualSyncError | null) => void,
  onStartupPull?: (docs?: Doc[]) => void
) {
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
  /** The app's three "read the whole library back" chains used to end with
   *  `setLib(res)`. That answer is older than any local edit made while the
   *  invoke was in flight, so a star or a restored row could vanish on the
   *  screen that had just accepted it. `commitLib` records those writes for
   *  the controller, and keeps `libRef` in step with the state the app has
   *  actually committed rather than the last React render. */
  const snapshotReads = useRef(createLibrarySnapshotReads())
  /** A status pushed for every 100 documents is a render of the whole App.
   *  The publisher keeps the last status that reached React, so only the
   *  counts that change the sentence get that far. */
  const syncStatus = useRef(createSyncStatusPublisher())
  const commitLib = useCallback((next: Library | null | ((l: Library | null) => Library | null)) => {
    const value = typeof next === 'function' ? next(libRef.current) : next
    if (Object.is(value, libRef.current)) return
    snapshotReads.current.localWrite()
    libRef.current = value
    setLib(value)
  }, [])
  /** The start-up pull is a sync too, so it tells the app when it succeeded.
   *  A ref keeps the "latest" callback without making the one-shot effect
   *  depend on App's render-time functions, which change on every commit. */
  const startupPullCallback = useRef(onStartupPull)
  startupPullCallback.current = onStartupPull
  /** A finished sync has been read after a few seconds. Without this the
   *  summary of the start-up pull sat below the toolbar for the whole
   *  session, pushing the panes down for a line nobody was reading. */
  const syncIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Two pulls can overlap (start-up plus a manual click). A single boolean
   *  used to go false as soon as the first one finished, leaving the button
   *  showing "idle" while the second was still writing. */
  const busyCount = useRef(0)
  const [cachePhase, setCachePhase] = useState<LocalLibraryRead['phase']>('loading')
  /** The promise of the read currently in flight, so the start-up pull can
   *  take its `started` snapshot only after the local cache has settled. */
  const localRead = useRef<Promise<void>>(Promise.resolve())
  const localLibRef = useRef<Library | null>(null)
  const [localReader] = useState(() => createLocalLibraryReader(
    // An Electron invoke has no clock of its own. A lost channel here used to
    // leave cachePhase at 'loading' for the whole session: the start view
    // showed "正在读取本地文献库…" and deliberately offered no retry for a
    // loading phase, so the reader had no way out short of relaunching.
    // The ceiling turns that into the reader's normal failure phase, which
    // does come with a "重新读取本地库" button.
    () => raceWithTimeout(window.api.loadLibrary(), IPC_STATUS_TIMEOUT_MS),
    (result) => {
      if (libRef.current !== null) return
      setCachePhase(result.phase)
      if (result.phase === 'ready') {
        // React may not have committed this state when the read promise
        // settles; the start-up pull needs the snapshot either way.
        localLibRef.current = result.library
        commitLib(result.library)
        setFolders((fs) => folderAnswerOrCurrent(fs, result.library.folders))
      }
    }
  ))
  /** Every read is recorded, including a manual retry, and `cancel()` still
   *  belongs to the reader: a pull calls it so no late answer overwrites a
   *  sync result. */
  const readLocal = useCallback(() => {
    const pending = localReader.read()
    localRead.current = pending
    return pending
  }, [localReader])

  const applyPull = useCallback(
    (
      r: { docs: Doc[]; folders: Folder[]; trashedIds?: string[] },
      started: Doc[],
      startedFolders: Folder[]
    ) => {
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
      // `libRef.current` is the library actually on screen. The cache read is
      // cancelled above, so nothing else replaces it while this answer is
      // applied; the ref is updated too, so two answers in one React commit
      // reconcile in order.
      const l = libRef.current
      const currentDocs = l?.docs ?? null
      const trashedIds = protectLocalAdditions(
        reconcileTrashIds(r.docs, started, r.trashedIds),
        started,
        currentDocs
      )
      const docs = reconcileSyncWrite({
        started,
        proposed: r.docs,
        current: currentDocs,
        trashedIds
      })
      // The folder table is edited in place as well (create, rename, delete,
      // move). The main process reconciles it with the same three-way rule;
      // taking r.folders verbatim here dropped those in-flight local edits.
      const folders = reconcileSyncWrite({
        started: startedFolders,
        proposed: r.folders,
        current: l?.folders ?? null,
        trashedIds: new Set<string>()
      })
      // The pull's answer crossed structured clone, so every row is a new
      // object even when the cloud changed nothing. A value-identical pair of
      // tables must not become a new `Library`: that single identity is what
      // App's dozen derived memos (id map, haystacks, tree, sort, filtered
      // index, selection) key off. The three-way reconcile above stays in
      // front of the gate, so a local edit made during the pull still wins.
      // `setFolders` keeps its own answer: the folder list is edited in place
      // in App and can legitimately be one folder ahead of `lib.folders`. It
      // still asks the same value question, so an unchanged answer keeps the
      // very array React is holding instead of repainting the whole window.
      if (libraryAnswerChanged(l, { docs, folders })) {
        const next: Library = { docs, folders, syncedAt: new Date().toISOString() }
        libRef.current = next
        setLib(next)
      }
      setFolders((fs) => folderAnswerOrCurrent(fs, folders))
    },
    [localReader]
  )

  /** One answer for every full-library read. The common case, no local write
   *  in the window, takes the answered file as-is; a contested answer goes
   *  through the same three-way reconcile a pull uses, for both tables. */
  const refreshLibraryFromCache = useCallback(async () => {
    const claim = snapshotReads.current.claim()
    const started = libRef.current
    let proposed: Library
    try {
      // The rename and undo chains await this read. An invoke with no clock
      // used to hold their action guard open with no error line and no retry;
      // a local file read is not a network failure, so it gets the neutral
      // ceiling rather than the one that says "check your connection".
      const r = await localCacheAnswer(window.api.loadLibrary(), IPC_STATUS_TIMEOUT_MS)
      if (!r || 'error' in r || !r.docs) return false
      proposed = r
    } catch (e) {
      // A lost channel is not a reason to replace the table. Callers of the
      // rename and undo paths already report their own failure; the raw
      // reason stays out of the reader's way and in the console.
      console.warn('[mendeley-ng] library cache read did not finish:', e)
      return false
    }
    if (!snapshotReads.current.mayApply(claim)) return false
    const current = libRef.current
    const next = snapshotReads.current.needsReconcile(claim)
      ? snapshotLibraryAnswer(started, proposed, current)
      : proposed
    // A rename or an undo awaits this read. When the file on disk says the
    // same rows already on screen, the read has still answered (callers only
    // ask whether it did), but there is no reason to hand React a second
    // identity for the same 5.7k rows and re-run every derived memo.
    const shown = libraryAnswerOrCurrent(current, next)
    if (shown !== current) {
      libRef.current = shown
      setLib(shown)
    }
    setFolders((fs) => folderAnswerOrCurrent(fs, shown.folders))
    return true
  }, [])

  useEffect(() => {
    void readLocal()
    // StrictMode disposes and sets the same hook up again with the same refs.
    // Without a revive the second mount would refuse every cache read.
    snapshotReads.current.revive()
    return () => {
      localReader.cancel()
      snapshotReads.current.dispose()
    }
  }, [localReader, readLocal])

  useEffect(() => {
    // StrictMode mounts, cleans up and mounts the same hook instance again,
    // reusing its refs. The cleanup below lowers the one-shot start-up pull's
    // gate, so the second setup has to raise it again: otherwise the pull
    // that `startedSync` prevents from being restarted completes its IPC and
    // has its answer dropped at the gate after the await, with no progress
    // line, no annotation pass and no start-up PDF fetch.
    startupAlive.current = true
    let dead = false
    // The version is cosmetic, but a channel that never answers used to keep
    // this promise pending for the session with no named failure at all.
    // The same short local ceiling as `hasToken` turns "never" into the
    // existing ignore door and an empty version string.
    void boundedLocalRead(
      window.api.appVersion(), '',
      (e) => { if (!dead) ignoreFailure(FAILURE.appVersionCosmetic, e) }
    ).then((v) => { if (!dead) setVersion(v) })
      // The read's own rejection is already a fallback. This is the derived
      // answer: a state updater that throws has nobody left above it, and the
      // window's unhandledrejection door would turn one cosmetic start-up
      // read into "有个操作没能完成，文献库没有改动".
      .catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
    // `hasToken` gates the quiet start-up pull and the first-run entry. A
    // lost channel is not a rejection, so the existing `.catch(() => false)`
    // never ran and the gate stayed null for the session. The short local
    // ceiling is enough: the handler only reads a token file.
    void raceWithTimeout(
      window.api.hasToken(), IPC_STATUS_TIMEOUT_MS,
      () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
    ).catch(() => false).then((found) => {
      if (!dead) setHasToken((known) => known ?? found)
    }).catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
    // 手动失败有可操作的提示，启动失败保持安静，不在状态栏另留一条原始错误。
    syncStatus.current.reset()
    const offSync = window.api.onSyncStatus((s) => {
      if (!syncStatus.current.shouldPublish(s)) return
      if (syncIdleTimer.current !== null) {
        clearTimeout(syncIdleTimer.current)
        syncIdleTimer.current = null
      }
      setStatus(s.phase === 'error' ? null : s)
      const delay = syncIdleDelayMs(s.phase)
      if (delay !== null) {
        syncIdleTimer.current = setTimeout(() => {
          syncIdleTimer.current = null
          setStatus((shown) => (shown?.phase === 'done' ? null : shown))
        }, delay)
      }
    })
    return () => {
      dead = true
      startupAlive.current = false
      if (syncIdleTimer.current !== null) clearTimeout(syncIdleTimer.current)
      syncIdleTimer.current = null
      offSync()
    }
  }, [])

  /** `full` re-pulls the whole library.  Incremental is the default because a
   *  5.6k-document pull takes long enough to be annoying, but deletions are
   *  only visible to a full one, which is why that stays one click away. */
  const sync = useCallback(
    async (full = false) => {
      const startedLib = libRef.current
      const started = startedLib?.docs ?? []
      const startedFolders = startedLib?.folders ?? []
      busyCount.current++
      setBusy(true)
      onError(null)
      try {
        // A pressed sync owns `busy`, and the retry button on the failure
        // banner is disabled by that same flag. An invoke with no clock used
        // to keep both of them stuck for the rest of the session. The ceiling
        // cannot cancel the pull, but it hands the normal `{ error }` branch
        // the reason, releases the button and lets the reader ask again.
        const r = await raceWithTimeout(window.api.sync(full), MANUAL_SYNC_TIMEOUT_MS)
          .catch((e: unknown) => ({ error: ipcErrorText(e) }))
        // The one-shot start-up pull already checks this gate before its
        // `applyPull`. A manual sync that outlives the hook (HMR, a window
        // rebuilt around a new root) must not publish a whole library into
        // an unmounted hook or raise its parent's failure banner. The
        // answer is still returned and `finally` still releases `busy`.
        if (startupAlive.current) {
          if ('error' in r) {
            onError({ reason: r.error, full })
          } else {
            applyPull(r, started, startedFolders)
          }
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
  const [startupPullFinished, setStartupPullFinished] = useState(false)
  const startupAlive = useRef(true)
  useEffect(() => {
    if (!syncOnStart || hasToken !== true || startedSync.current) return
    startedSync.current = true
    // A one-shot effect can still outlive its owner (HMR, a window rebuilt
    // around a new root). Late answers must not publish a pull into a hook
    // that has gone, nor kick off the two background passes on its behalf.
    // The ref lives on the hook, not in this effect's cleanup: the deps can
    // change while the pull is in flight, and a re-run is not an unmount.
    // The local cache read is async. Capturing `started` before it settled
    // used to tell the three-way reconcile that the cached library was empty,
    // so an in-flight local edit looked like a local addition to an empty
    // snapshot. `cancel()` is untouched: a pull that won before the read
    // settled still stops it from publishing a stale answer.
    void localRead.current.then(async () => {
      const startedLib = libRef.current ?? localLibRef.current
      const started = startedLib?.docs ?? []
      const startedFolders = startedLib?.folders ?? []
      // An Electron invoke has no clock of its own. A lost channel here used
      // to hold this one-shot effect — and its "already started" gate — for
      // the rest of the session, with no visible line and no second attempt.
      const r = await raceWithTimeout(window.api.sync(false), STARTUP_SYNC_TIMEOUT_MS)
      if (!startupAlive.current) return
      if (r && !('error' in r)) {
        applyPull(r, started, startedFolders)
        // The papers are not the only thing with a cloud copy. A highlight
        // made on another machine, or one drawn here but not uploaded yet,
        // used to wait until somebody opened that PDF and pressed the button.
        // Same switch, same silence, and nothing here waits for the answer.
        // The main process bounds the whole pass, but the invoke itself has
        // no clock; `startupMarksAnswer` turns a lost channel into the same
        // named best-effort outcome a rejection would have produced.
        void startupMarksAnswer(() => window.api.syncAnnotationsAtStart())
          .then((r) => {
            const { count, subjects } = summarizeAnnotationSkips(
              r?.skipped ?? [], r?.skippedTotal
            )
            if (count) {
              console.warn(
                `[mendeley-ng] quiet start-up marks pass skipped ${count}: ${subjects.join(', ')}`
              )
            }
          })
          .catch((e) => ignoreFailure(FAILURE.startupAnnotationSync, e))
        // Same switch, same silence: the app decides how quietly to bring
        // down the files this pull just discovered. Nothing here waits for it.
        // Hand over the rows the pull already wrote so the app does not ask
        // `library:load` to clone the whole catalogue back across IPC.
        startupPullCallback.current?.(r.docs)
      }
    }).catch((e) => {
      /* Still quiet in the UI: an error banner on every offline launch is
         worse than a list a few hours behind. But a silent catch that could
         not be told apart from a mistake is not a decision either, so name
         the outcome in the console and keep the manual button as the loud
         way to retry. Count it too: a bare console line cannot be told apart
         from a *correct* quiet launch when auditing offline starts. */
      ignoreFailure(FAILURE.settledAnswerTail, e)
      console.warn(
        '[mendeley-ng] quiet start-up pull did not finish:',
        e instanceof Error ? e.message : String(e)
      )
    }).finally(() => {
      // Include new papers on success, or use the local library if the pull failed.
      if (startupAlive.current) setStartupPullFinished(true)
    })
  }, [syncOnStart, hasToken, applyPull])

  /** A token has just been imported.  The answer is asserted rather than
   *  asked again, because the guide is waiting on it and a round trip through
   *  the main process would leave the button doing nothing for a moment. */
  const markToken = useCallback(() => {
    // 接入成功后调用方会立即手动同步，不再为同一次接入排一次启动同步。
    startedSync.current = true
    setStartupPullFinished(true)
    setHasToken(true)
  }, [])

  const localPhase: LocalLibraryRead['phase'] = lib === null ? cachePhase : 'ready'
  // A disabled or unavailable cloud pull must not block work on local papers.
  const startupReady = lib !== null && (!syncOnStart || hasToken === false || startupPullFinished)
  return {
    lib, setLib: commitLib, folders, setFolders, status, busy, hasToken, version, sync, markToken, startupReady,
    cachePhase: localPhase, retryLocalRead: readLocal, refreshLibraryFromCache
  }
}
