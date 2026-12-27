import {
  ftAdd,
  ftBuild,
  ftCancel,
  ftClear,
  ftCommandEpoch,
  ftStatusAsync,
  ftVoid,
  initFullText,
  localPdfTotal,
  setFullTextPages,
  warmFullTextMeta
} from './fulltext'
import { dataDir, loadConfig, loadLibrarySnapshot, loadLibrarySnapshotAsync } from './store'
import { getWin } from './window'
import { FULL_TEXT_ALL_PAGES, type Doc, type FtStatus } from '../../shared/types'
import { restoredPageBudget } from '../../shared/fullTextPages'
import { safeSend } from '../../shared/safeSend'
import { createProgressSender } from '../../shared/progressSender'
import { ftProgressShouldPublish } from '../../src/lib/ftProgressPush'
import { ftDocsPlan } from '../../shared/ftDocsPlan'
import { ftAddedAnswer } from '../../shared/ftAddedAnswer'
import { createIdentityAnswerFlights } from '../../shared/pdfGuardFlights'

/**
 * The full-text index, driven.
 *
 * `fulltext.ts` knows how to read a PDF and how to answer a query; this is the
 * layer that knows which papers those questions are being asked about, when a
 * fresh one has to be folded in, and who is told how a build is going.  It is
 * separate because the index itself has no business reading the library or
 * holding a window, and because three callers want the same three answers —
 * the IPC handlers, the smoke run, and the import path that adds a paper.
 */

/** Where the index lives, and how many pages of each paper it may read.
 *  Called once, before anything asks for a status: a status read with the
 *  wrong budget reports an index that was built for a different question. */
export function initFt() {
  // MENDELEY_FT_DIR puts the index somewhere other than alongside the library,
  // which is also how the smoke run keeps a throwaway index of its own.
  // MENDELEY_FT_LIMIT caps how many documents one run will read; it exists so
  // the smoke run can exercise indexing without reading every PDF.
  initFullText(process.env.MENDELEY_FT_DIR || dataDir())
  // `setFullTextPages` clamps through the shared rule itself (161), so a
  // hand-edited config cannot push the index past its bounds. Do not add a
  // second clamp here: shared/fullTextPages.ts is the one rule, and the
  // renderer's restore path now calls it too (163).
  //
  // Zero is a real choice now, not a missing value: it is the all-pages
  // budget. Read it through the same restore rule the renderer uses, so a
  // hand-edited config cannot make the index cover a different set of pages
  // than the settings sheet claims.
  const p = restoredPageBudget(loadConfig().ftPages)
  if (Number.isFinite(p) && p >= FULL_TEXT_ALL_PAGES) setFullTextPages(p)
}

/** One normalised read of the diagnostic env cap. `Number('abc')` is NaN,
 *  and `ftDocsPlan` treats a limit that is not <= 0 as a real slice bound,
 *  so a mistyped env var used to make the index silently cover no papers at
 *  all. An unusable value means "no cap", which is the default for the run. */
function ftEnvLimit(): number {
  const n = Number(process.env.MENDELEY_FT_LIMIT || 0)
  return Number.isFinite(n) ? n : 0
}

/** The papers the index is about: every one that has a file on this disk,
 *  capped by `MENDELEY_FT_LIMIT` when a run only wants to exercise indexing. */
export function ftDocs(): Doc[] {
  // Index and status consumers only read descriptors; don't deep-copy every
  // author, identifier and tag just to count the PDFs on a status request.
  const all = loadLibrarySnapshot()?.docs ?? []
  return ftDocsPlan(all, ftEnvLimit())
}

/** The same answer for a status that is itself already async. `ft:status`
 *  warms the offset table on libuv; doing that while the synchronous door
 *  still parsed twelve megabytes on the main thread kept the cold-start win
 *  from reaching this channel. The synchronous door stays for the smoke
 *  run's polling and for the few synchronous entry points in tests. */
export async function ftDocsAsync(): Promise<Doc[]> {
  const all = (await loadLibrarySnapshotAsync())?.docs ?? []
  return ftDocsPlan(all, ftEnvLimit())
}

/** One status answer for the exact snapshot a caller just read.
 *
 *  `loadLibrarySnapshotAsync()` already coalesces the cold parse, but several
 *  callers can wake on that same array on the same tick: `ft:status`,
 *  `ft:cancel`, `ft:clear`, a build's first answer and a failed build's
 *  terminal answer. Each used to warm the offset table and build a status
 *  object of its own. The identity flight shares that answer for the life of
 *  the array without caching it: a later write produces a new array, and a
 *  failed flight is released so the next press is a real retry. */
const ftStatusFlights = createIdentityAnswerFlights<FtStatus>()

function statusAnswerAsync(docs: Doc[]): Promise<FtStatus> {
  return ftStatusFlights.answer(docs, () => ftStatusAsync(docs))
}

/** The one async answer every full-text command returns. */
export async function ftStatusAnswerAsync(): Promise<FtStatus> {
  return statusAnswerAsync(await ftDocsAsync())
}

/** The renderer's publisher caps state writes to a twenty-step bar, but a
 *  build pings three times a second for minutes. The same predicate here
 *  keeps the process boundary from paying for beats that publisher would
 *  discard anyway; `building` edges, changed answers and the final idle
 *  status are all allowed by that rule. */
const ftProgressSender = createProgressSender(ftProgressShouldPublish)

/** One sink for a background build's beats and for its last answer. A
 *  destroyed webContents must not turn a finished index into a failure, and
 *  `fulltext.ts` still wraps every beat so its run cannot be abandoned. */
function sendFtProgress(s: FtStatus) {
  if (!ftProgressSender.shouldSend(s)) return
  safeSend(() => getWin()?.webContents.send('ft:progress', s), (e) => {
    console.warn('[ft] build progress had no receiver:', String(e))
  })
}

/** Start a build and answer with the status the panel shows while it goes.
 *  A build cannot be awaited by whoever asked: it reads every local PDF,
 *  which takes minutes on a large library. But the *answer* it returns can be
 *  read on libuv, so pressing the button no longer parses the whole library
 *  on the main thread before starting the run. */
export async function startBuildAsync(rebuild = false): Promise<FtStatus> {
  const docs = await ftDocsAsync()
  const answer = await statusAnswerAsync(docs)
  ftProgressSender.reset()
  // A background build has no caller to report to; at least name the failure
  // in the main-process log instead of dropping a rejected promise silently.
  void ftBuild(docs, sendFtProgress, rebuild).catch(async (e) => {
    console.error('[ft] build failed', String(e))
    // A rejected run clears `building` in `fulltext.ts`'s `finally` but
    // throws before the terminal `publish`, so the bar stayed up for the
    // rest of the session and an empty search was never asked again. An
    // idle answer always passes the sender's rule, and the read is async
    // so the failure cannot stall the main thread either.
    sendFtProgress(await ftStatusAnswerAsync())
  }).catch((e) => {
    // The catch above is itself async. If the one status read it awaits
    // rejects, the derived promise has no owner: name it in the log rather
    // than letting the main process report an unhandled rejection.
    console.error('[ft] build-terminal status failed', String(e))
  })
  return answer
}

/**
 * Index a paper that has just been given a local PDF.
 *
 * It is not awaited: the import has already answered, and the point of it is
 * that nothing is asked of the reader.  One PDF is a fraction of a second,
 * where indexing the library takes minutes — which is why a newly imported
 * paper used to stay invisible to full-text search until the whole thing was
 * rebuilt, and usually was not.
 *
 * And when there is no index to add it to, adding it is not enough.  One
 * paper in an otherwise empty index makes search look like it works and
 * answer with the paper that was just imported, which is the one paper
 * nobody needs to search for.  So the library is built as well, in the
 * background, with the same progress and the same cancel as pressing the
 * button.
 */
export async function indexAddedMany(docs: Doc[]) {
  if (!docs.length) return
  // The chain below is fire-and-forget and outlives the IPC handler that
  // started it. Capture the command generation before the first await so a
  // clear, a stop or a new build that lands while `ftAdd` is appending can
  // retire its stale "the index was empty" answer.
  const epoch = ftCommandEpoch()
  let wasVoid: boolean
  // `ftVoid` reaches `loadMeta()` through the synchronous door. On a cold
  // start that is a multi-megabyte `readFileSync` + JSON.parse inside the
  // import / rename / download IPC handler, before the add even starts.
  // Warm the same table through the shared in-flight libuv read first; the
  // synchronous call below then just answers from the cache.
  // Both steps run *before* the ftAdd chain installs its named catch, and
  // both callers fire this async function and forget it. A failed warm or a
  // thrown synchronous door therefore used to become an unhandled rejection
  // in the main process, with no terminal status either. Own them here so
  // the exported async function can never reject; no call site has to know.
  try {
    await warmFullTextMeta()
    // The epoch check at the end of the ftAdd chain is too late to protect
    // the add itself: a clear or a stop that lands while the offset table is
    // warming would still let this chain append to the index the reader just
    // emptied. Owning the terminal status here is all that is still owed.
    if (ftCommandEpoch() !== epoch) {
      sendFtProgress(await ftStatusAnswerAsync())
      return
    }
    // Read before the add: once the paper is in, the index is no longer
    // empty and the question cannot be asked any more.
    wasVoid = ftVoid()
  } catch (e) {
    // No ftAdd run was started, so the progress sender has no baseline to
    // repair; the failure is named in the log and the detached chain ends.
    console.error('[ft] index-added chain failed', String(e))
    return
  }
  // One ftAdd for the whole batch. A template rename used to call indexAdded
  // once per moved PDF, and each call reopened the index file, rewrote the
  // whole metadata table and re-parsed that PDF with pdf.js.
  void ftAdd(docs, docs.map((d) => d.id))
    .then(async (n) => {
      if (n <= 0) return
      // One read of the snapshot for every answer, now through the libuv
      // door: this chain wakes in the tick right after an import or a
      // template rename, which is exactly when a synchronous twelve-megabyte
      // parse would stall the reader's next press. `ftStatus` and
      // `localPdfTotal` share a cache keyed by this very array, so the count
      // is not a second whole-library walk either.
      const current = await ftDocsAsync()
      const answer = ftAddedAnswer(await statusAnswerAsync(current), localPdfTotal(current), wasVoid)
      // A clear or a stop is applied by `ftAdd`'s own `finally`, but `wasVoid`
      // was read before the add: the chain would answer `shouldBuild` for an
      // index the reader has just emptied, rewrite both index files and set
      // the progress sender's baseline to a status from a retired run. Only
      // the terminal status is still owed, through the same async door the
      // catch uses; the retired chain never starts a build.
      if (ftCommandEpoch() !== epoch) {
        sendFtProgress(await ftStatusAnswerAsync())
        return
      }
      // A destroyed webContents used to jump into the .catch below, log
      // "index-added failed" for a successful add and skip the build.
      safeSend(() => getWin()?.webContents.send('ft:progress', answer.publish))
      // A status through this door is the sender's new baseline, exactly as
      // the renderer's publisher accepts answers from outside its channel.
      // `accept` used to compute a second status answer here, so the
      // baseline was a different object from the one the window received.
      ftProgressSender.accept(answer.publish)
      if (answer.shouldBuild) await startBuildAsync()
    })
    .catch(async (e) => {
      console.error('[ft] index-added failed', String(e))
      // A failed add leaves no terminal beat of its own: `ftBuild` answers
      // through its own catch with an idle status, but nothing told the
      // window this run had ended. An idle answer always passes the sender's
      // rule, and the same send updates its baseline so the next build is
      // not compared against a status from a run that never finished. The
      // one async answer door is also shared with the other commands.
      sendFtProgress(await ftStatusAnswerAsync())
    })
    .catch((e) => {
      // Same terminal arm as startBuildAsync's fire-and-forget chain: the
      // last status read is the only awaited step with no owner left.
      console.error('[ft] index-added terminal status failed', String(e))
    })
}

export function indexAdded(doc: Doc) {
  // Indexing is deliberately fire-and-forget: the import has already
  // answered, and the reader is not asked to wait for it.
  void indexAddedMany([doc])
}

export { ftCancel, ftClear }
