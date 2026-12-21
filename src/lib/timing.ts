/**
 * 产品行为使用的具名时长，不包含测试等待时间。
 *
 * Every one of these used to be a bare literal at its call site. They are
 * gathered here so that a change to one is a change to a named decision, and
 * so that the two 400ms persistence debounces stay separate: columns and
 * panes happen to wait the same amount of time today, but either may need to
 * change on its own.
 *
 * 主进程更新调度器使用启动检查延时，其余时长用于渲染进程的界面交互。
 *
 * Short-message durations joined in 168: they used to be bare arguments to
 * `flashBatch` / `flashImport`, so the same number was written out at a dozen
 * call sites without saying which message it belonged to. Equal values keep
 * separate keys on purpose -- four 2500s, two 3000s and three 6000s are not
 * one decision, and two decisions that happen to agree today may need to
 * change on their own tomorrow.
 */

/** How long the "copied" hint stays on the setup guide. */
export const COPIED_FEEDBACK_VISIBLE_MS = 1400

/** How long a highlight made from a text selection can be taken back. */
export const HIGHLIGHT_UNDO_WINDOW_MS = 8000

/** Typing pause before walking the pages of the open PDF for a term. */
export const FIND_QUERY_DEBOUNCE_MS = 250

/** Typing pause before asking the full-text index for a term. */
export const FULL_TEXT_QUERY_DEBOUNCE_MS = 250

/** Drag has stopped before column widths are written to disk. */
export const COLUMN_WIDTH_PERSIST_DEBOUNCE_MS = 400

/** Tab changes have settled before the open papers are written to disk, so
 *  clicking through a result list does not rewrite config.json on every row. */
export const OPEN_PAPERS_PERSIST_DEBOUNCE_MS = 400

/** Drag has stopped before pane widths are written to disk. */
export const PANE_WIDTH_PERSIST_DEBOUNCE_MS = 400

/** Reading position has settled before it is written to disk. */
export const READING_POSITION_PERSIST_DEBOUNCE_MS = 600

/** Quiet pause after launch before an unasked-for update check. */
export const STARTUP_UPDATE_CHECK_DELAY_MS = 4000

/** "已是最新版本" answers a press of the button; it should not sit in the
 *  status row for the rest of the session after being read. */
export const UPDATE_NOT_AVAILABLE_VISIBLE_MS = 6000

/** The invoke behind a pressed update check. Main already races
 *  `autoUpdater.checkForUpdates()` with its own 30 s ceiling and answers with
 *  `{ error }`, but the renderer's invoke has no clock at all: a lost channel
 *  used to hold `actionGuard.attempt` and the settings button forever with no
 *  failure line. Ten seconds of margin lets the main-process timeout be the
 *  one that names the cause. */
export const UPDATE_CHECK_ANSWER_MS = 40000

/** The invoke behind a pressed download is longer than the main process's
 *  five-minute transfer ceiling, so a real timeout there is reported by the
 *  updater's own line rather than by a premature local one. */
export const UPDATE_DOWNLOAD_ANSWER_MS = 320000


/** The summary of a finished sync has the same problem: it answers a pull
 *  and then occupies the row for the rest of the session. Longer than the
 *  updater answer because it carries more numbers, and long enough for the
 *  real-window smoke run to poll the row before it retires. */
export const SYNC_DONE_VISIBLE_MS = 12000

/** A clean batch result: long enough to read, short enough not to nag. */
export const BATCH_CLEAN_MESSAGE_VISIBLE_MS = 2500

/** A batch that lost something: the banner stays, so the note should too. */
export const BATCH_FAILED_MESSAGE_VISIBLE_MS = 5000

/** Bulk PDF rename finished. */
export const RENAME_RESULT_MESSAGE_VISIBLE_MS = 3000

/** A folder add or remove that had nothing to do. */
export const FOLDER_NOOP_MESSAGE_VISIBLE_MS = 2500

/** Every selected paper already has a local PDF. */
export const ALL_HAVE_PDF_MESSAGE_VISIBLE_MS = 2500

/** A stopped download still has to say how many landed. */
export const DOWNLOAD_STOPPED_MESSAGE_VISIBLE_MS = 3000

/** The generic "N items changed" note after a batch action. */
export const BATCH_ACTION_MESSAGE_VISIBLE_MS = 2200

/** A copied citation: the reader needs to see that it really copied. */
export const CITATION_COPIED_MESSAGE_VISIBLE_MS = 2400

/** Import finished; this line has its own flash controller. */
export const IMPORT_FINISHED_MESSAGE_VISIBLE_MS = 2500

/** Bibliography formats exported to a chosen path. */
export const EXPORT_BIBLIOGRAPHY_MESSAGE_VISIBLE_MS = 6000

/** Notes exported to a chosen path. */
export const EXPORT_NOTES_MESSAGE_VISIBLE_MS = 6000

/** Annotations exported to a chosen path. */
export const EXPORT_ANNOTATIONS_MESSAGE_VISIBLE_MS = 6000

/** "Take the whole library": the longest note, because the list is longest. */
export const EXPORT_LIBRARY_MESSAGE_VISIBLE_MS = 12000

/** The stop button on that run asks the main process to raise a flag. No
 * answer ever left 「正在停止…」 on the button forever, so the ask gets the
 * same ceiling as any other status call and a `finally` that resets it. */
export const EXPORT_LEAVE_CANCEL_TIMEOUT_MS = 8000

/** Quiet window before a references lookup goes over IPC. Not a message
 *  duration, but the bare-duration smoke gate also owns setTimeout literals. */
export const REFERENCE_SEARCH_DEBOUNCE_MS = 250

/** Writes can arrive in bursts: one page of highlights, or the whole
 *  start-up cloud pass. Coalescing them into one fresh read keeps the export
 *  menu honest without one IPC round trip per mark. */
export const ANNOTATION_REFRESH_DEBOUNCE_MS = 250

/** A cloud call that has not answered by now is a failure the reader can act
 *  on, not a sync button that stays busy for the rest of the session. Applies
 *  to JSON, token and metadata requests; the bytes of a PDF have their own,
 *  longer life below. */
export const CLOUD_REQUEST_TIMEOUT_MS = 30000

/** A signed download can carry a large PDF over a slow link, so it gets more
 *  room than a catalogue call without being allowed to hang forever. */
export const CLOUD_DOWNLOAD_TIMEOUT_MS = 300000

/** The button that starts one PDF download owns `busy` in the reader. The
 *  main process already gives the signed request and the byte stream the
 *  ceiling above, but an Electron invoke has no clock of its own: a lost
 *  channel left `下载中…` on the button with no failure line and no retry.
 *  One catalogue-call of margin keeps the renderer from calling a download
 *  failed just as the main process is answering it. */
export const IPC_PDF_DOWNLOAD_TIMEOUT_MS =
  CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS

/** An IPC status read that never answers leaves a pane at "正在读取…" with
 *  no retry button at all. Short enough to be felt as a hiccup, long enough
 *  that a cold index-file read under a busy disk is not called a failure. */
export const IPC_STATUS_TIMEOUT_MS = 8000

/** Quitting to run the installer is a local channel that answers at once.
 *  Borrow the status-read ceiling; a lost answer there must not leave the
 *  toolbar's menu press without its usual actionable line. */
export const UPDATE_INSTALL_ANSWER_MS = IPC_STATUS_TIMEOUT_MS

/** A native picker the reader is *inside*, not a request the app is waiting
 *  through. Browsing a network share, waiting on a credentials prompt or
 *  finding the right folder legitimately takes minutes, so this cannot be a
 *  status read's eight seconds. It still needs a ceiling: the folder picker
 *  and the token-file picker hold a busy button or the shared action guard,
 *  and an invoke that never answers used to hold them for the whole session
 *  with no failure line. Matches the authorization window's own ceiling. */
export const USER_DIALOG_TIMEOUT_MS = 600000

/** Two pages of text are the whole identifier scan of one imported PDF. It
 *  runs on one of three import lanes: a worker that never came up or a PDF
 *  whose text layer hangs used to keep that lane, 「正在导入 PDF」 and the stop
 *  button alive forever. Longer than a status read because a big scanned
 *  first page is real work; short enough that one bad file cannot take a
 *  third of the import pool out of a batch. */
export const PDF_META_SCAN_TIMEOUT_MS = 15000

/** One page read from the pdf.js worker in the reader. `getPage`, the text
 *  layer, annotations and destination lookups are all worker round trips; a
 *  stalled one used to keep its page in `createLazyPages`' busy set and its
 *  batch claimed by `createPageWalk` for the whole session, so links and
 *  citation markers never appeared and closing the paper did not retry them.
 *  Same length as the two-page identifier scan for the same reason — a big
 *  scanned page is real work, but a broken text layer is not an endless one —
 *  and one ceiling for the whole bounded chain of reads behind one page. */
export const PDF_PAGE_READ_TIMEOUT_MS = 15000

/** The whole backwards walk for a paper's reference list. Each *page* has
 *  the ceiling above and each batch is a bounded pool, but the chain of up
 *  to sixty pages had no ceiling of its own: two batches are read ahead at
 *  once, so a worker that answers slowly rather than never could keep the
 *  walk alive for a quarter of an hour with `lastPage` still at zero, no
 *  `[n]` markers and nothing on screen saying why. Four page ceilings are
 *  enough for a real appendix, and the reader's named ignored failure line
 *  makes the stall countable instead of silent. */
export const REF_LIST_WALK_TIMEOUT_MS = 60000

/** A phrase scan over the whole corpus is real work and gets more room than a
 *  status read, but it is still bounded: a lost channel on either local index
 *  used to leave its pane at "正在查找…" with no retry button at all. */
export const IPC_LOOKUP_TIMEOUT_MS = 20000

/** The quiet start-up pull is still a cloud call. Without a ceiling a lost
 *  channel leaves the one-shot effect pending for the whole session with its
 *  "already started" gate held, so the pull never gets another chance and
 *  nothing on screen says why the list is stale. Long enough for a cold
 *  incremental sync on a slow link, short enough to be a session, not forever. */
export const STARTUP_SYNC_TIMEOUT_MS = 120000

/** A sync the reader pressed is allowed to be much longer than the quiet
 *  start-up pull: a full re-pull walks every page of the catalogue. It still
 *  needs a ceiling, because the button owns `busy` and the retry button in
 *  the failure banner is disabled by the same flag. A lost channel there
 *  left the toolbar at 同步中… for the rest of the session with no way to
 *  ask again. */
export const MANUAL_SYNC_TIMEOUT_MS = 180000

/** One cloud action behind one press: open the bin, look up metadata, patch a
 *  record, resolve an identifier, or create a document. The main process
 *  gives each individual request its own 30 s `AbortSignal.timeout`, but the
 *  channel itself has no clock, and a catalogue lookup can chain requests.
 *  Twice that leaves room for the real work without ever leaving a button at
 *  查询中… or 保存中… forever. */
export const IPC_CLOUD_ACTION_TIMEOUT_MS = 60000

/** One item in a bounded batch is one cloud call behind `runBatch`. The pool
 *  has no clock of its own: a worker stuck in a lost `invoke` kept every
 *  `Promise.allSettled(workers)` pending, so a progress bar, the result line
 *  and the undo registration all stayed on screen for the rest of the
 *  session. Twice the main process's own request ceiling leaves room for a
 *  chained call without letting one item freeze the other two lanes. */
export const BATCH_ITEM_TIMEOUT_MS = IPC_CLOUD_ACTION_TIMEOUT_MS

/** A queued write of a local JSON table. Reads get the short status ceiling,
 *  but stringifying and writing a twelve-megabyte library or a large
 *  annotation table on a busy disk legitimately takes longer; failing at
 *  eight seconds would turn a slow disk into a false "try again later".
 *  A lost channel is still bounded, so notes, highlights and the undo of a
 *  merge cannot keep their busy flags forever. */
export const IPC_LOCAL_WRITE_TIMEOUT_MS = 30000

/** The bytes of one dropped PDF are read once, at its turn in the three-lane
 *  import pool. `File.arrayBuffer()` has no clock of its own, and a stalled
 *  network share used to keep that lane, the progress row and the stop button
 *  alive forever with no failure or retry list. A size-capped PDF on a slow
 *  disk gets the same room as a queued local write; a lost read does not. */
export const IMPORT_READ_BYTES_TIMEOUT_MS = IPC_LOCAL_WRITE_TIMEOUT_MS

/** A command that starts, stops or clears the full-text index answers with a
 *  status, but first warms a cold meta table off disk. Give it the same room
 *  as a queued local write: a busy disk is not a lost channel, while a channel
 *  that never answers still has to release the button and show a retry. */
export const IPC_INDEX_COMMAND_TIMEOUT_MS = IPC_LOCAL_WRITE_TIMEOUT_MS

/** The quiet start-up marks pass is bounded in the main process by
 *  STARTUP_MARKS_DEADLINE_MS (one full manual pull), but the renderer's
 *  invoke has no clock and nothing on screen waits for it: a lost channel
 *  used to leave the best-effort pass neither done nor failed, with its
 *  skipped-paper diagnostic never reaching the console. Thirty seconds of
 *  margin lets the main process's own deadline name the cause first. */
export const STARTUP_MARKS_ANSWER_MS = MANUAL_SYNC_TIMEOUT_MS + 30000

/** One ceiling for a whole manual annotation sync. The run holds the paper's
 *  write queue while it pulls the cloud copy, asks for a file hash and pushes
 *  every local-only highlight on three lanes. Each request has its own
 *  `AbortSignal.timeout`, but a lost channel used to hold the queue, the
 *  reader's busy flag and the retry path for as long as it liked. Matches the
 *  ceiling of a full manual library pull: a healthy link finishes far below
 *  it, and a stalled one cannot freeze edits of this paper any longer. */
export const ANNOTATION_SYNC_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS

/** A batch edit sends one cloud call per selected paper on three lanes. The
 *  dialog owns `aria-busy` and blocks Esc, Cancel and Retry while it waits, so
 *  a tail that never answers traps the reader in a modal that cannot be
 *  dismissed. Same clock as the annotation sync: both are pressed, bounded
 *  cloud runs over many rows. */
export const BATCH_APPLY_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS

/** A step of undo pops itself off the stack before it starts, so a channel
 *  that never answers silently loses that step with no failure line. The
 *  whole inverse batch gets the same clock as a full manual pull; its own
 *  `runBatch` items have the shorter per-item ceiling above. */
export const UNDO_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS

/** "Take the whole library" copies PDFs in waves of four. Each wave gets one
 *  status-read's worth of room; a full manual sync is the floor and half an
 *  hour is the cap, so a lost channel cannot hold `leaveBusy` forever while a
 *  real export of thousands of files still has room to finish. The renderer's
 *  budget and the main process's batch size share one rule in
 *  `src/lib/exportBudget.ts`. Declared last because it derives from two
 *  constants above. */
export const EXPORT_LEAVE_WAVE_TIMEOUT_MS = IPC_STATUS_TIMEOUT_MS
export const EXPORT_LEAVE_MIN_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS
export const EXPORT_LEAVE_MAX_TIMEOUT_MS = 1800000

/** One whole citation-count refresh answers through a single invoke. Its
 *  three-lane pool asks at most `CITATION_REFRESH_MAX_DOCUMENTS` papers, each
 *  with `BATCH_ITEM_TIMEOUT_MS` of room, so the renderer's ceiling is derived
 *  from the library size in `src/lib/citationRefreshBudget.ts`. A full manual
 *  pull is the floor; an hour is the cap, which leaves a real pass over the
 *  largest plan room to finish while still giving a lost channel an end. */
export const CITATION_REFRESH_MIN_TIMEOUT_MS = MANUAL_SYNC_TIMEOUT_MS
export const CITATION_REFRESH_MAX_TIMEOUT_MS = 3600000

/** A column fit withholds shrinking answers while page heights still arrive
 *  sixteen at a time. If a batch never arrives, a damaged page or a reader
 *  left open would keep tall pages cropped forever; one recompute after this
 *  grace commits the last known answer. Declared last because it is a
 *  reader-only duration, not a request ceiling. */
export const COLUMN_FIT_GRACE_MS = 1500
