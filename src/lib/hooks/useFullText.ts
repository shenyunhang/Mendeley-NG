import { useCallback, useEffect, useRef, useState } from 'react'
import { FULL_TEXT_QUERY_DEBOUNCE_MS } from '../timing'
import { boundedIndexCommand } from '../indexCommand'
import { createCommandEpoch } from '../commandEpoch'
import type { FtHit, FtStatus } from '../../../shared/types'
import {
  answerFor,
  createLatestSearch,
  type LatestSearch,
  type SearchAnswer
} from '../latestSearch'
import { lookupWithTimeout } from '../localLookupTimeout'
import { sameFtStatus } from '../ftStatusShape'
import { createFtProgressPublisher } from '../ftProgressPush'
import { createFtStatusReadEpoch } from '../ftStatusRead'
import { FAILURE, ignoreFailure } from '../../../shared/failures'
import { createPressClaim } from '../pressClaim'

/**
 * Full-text search, as a state of its own.
 *
 * The word that was typed, the hits it came back with, what the index is up
 * to, and whether the panel being read is this one at all.  It hangs together
 * because every one of those is about the same question — what is in the
 * bodies of the papers — and none of them is about the catalogue, the
 * selection or the cloud.
 *
 * It also owns the one subscription the rest of the app has no opinion about:
 * index progress arrives whether or not anybody asked, and it is what decides
 * that a search already on screen has to be run again.
 *
 * Whether this panel is the one being read is *not* its business and is
 * passed in.  It used to own that flag too, and then the flag had to be kept
 * in step with the eight-way ternary that decided what the middle of the
 * window was; now the view says it, and there is one answer.
 */
/** No answer and an answer to an older word both hand out the same stable
 *  empty list. A new array on every render would defeat the `useMemo` that
 *  groups the hits in FullTextView on every unrelated App state change. */
const NO_HITS: FtHit[] = []

export function useFullText(active: boolean, onError: (error: unknown) => void) {
  const [ftQuery, setFtQuery] = useState('')
  /** The stop command has no deadline the button can see. Until it answers,
   *  a second press would only advance the command epoch and retire the
   *  first press's status publication; the references pane already disables
   *  and labels its own stop button for exactly this reason. */
  const [canceling, setCanceling] = useState(false)
  /** `canceling` is a React state, committed after the press: two presses in
   * the same frame share the `false` closure and each sends `ftCancel()` with
   * a new command epoch. The first answer is retired by the second before it
   * can publish the real index status. `pressClaim.ts` is the same rule the
   * four window-level stop channels use; this is the fifth. */
  const cancelClaim = useRef(createPressClaim())
  /** A lookup that rejected is not "no hits". Held as the raw error so the
   *  view can turn it into one actionable sentence in its own language. */
  const [ftError, setFtError] = useState<unknown>(null)
  /**
   * An answer is kept with the word that produced it. The old plain array
   * could not say that, and the view would render hits from a word the
   * reader had already replaced. See `latestSearch.ts`.
   */
  const [answer, setAnswer] = useState<SearchAnswer<string, FtHit[]> | null>(null)
  const [ftStat, setFtStat] = useState<FtStatus | null>(null)
  /** Every status source goes through one publisher, so a poll that repeats
   *  the answer already on screen cannot repaint App. The ref is the current
   *  value without being a render dependency of the subscription: it is
   *  written in the same place as the state, never read from a stale render. */
  const ftStatRef = useRef<FtStatus | null>(null)
  /** A plain `ftStatus()` read is started by four doors outside this hook and
   *  can answer long after a build's progress has spoken. Every real status
   *  publication outranks those reads; the hook owns the counter because it
   *  owns the subscription that is the authority. */
  const statusReadEpoch = useRef(createFtStatusReadEpoch())
  /** The build loop beats three times a second for minutes. Only a count the
   *  bar has not shown is worth an App-wide render; every other door that
   *  writes status becomes the publisher's new baseline, so a suppressed beat
   *  cannot shift the next boundary. */
  const ftProgress = useRef(createFtProgressPublisher())
  const publishFtStat = useCallback((s: FtStatus) => {
    if (sameFtStatus(ftStatRef.current, s)) return
    ftProgress.current.accept(s)
    statusReadEpoch.current.observe()
    ftStatRef.current = s
    setFtStat(s)
  }, [])

  /**
   * Bumped whenever the corpus finishes changing, so that a search which came
   * back empty gets asked again.
   *
   * A search is only run when the words change, so building the index after
   * searching leaves the old answer on the screen: "正文里没找到" stays there
   * over a library that has since been read in full, and the reader is left
   * to conclude that the word is not in their papers.  The words did not
   * change, so only the index finishing can be what prompts the second look.
   */
  const [ftEpoch, setFtEpoch] = useState(0)

  /**
   * The controller lives in a ref, as `useUndo`'s stack and
   * `useFlashMessage`'s timer do: it is built once, closes over React's stable
   * `setState`, and must outlive the effect that starts each lookup.
   */
  const search = useRef<LatestSearch<string> | null>(null)
  if (search.current === null) {
    search.current = createLatestSearch<string, FtHit[]>(
      // An IPC invoke has no deadline of its own. Without this ceiling a
      // channel that never answers leaves `matching === null` forever, which
      // the view renders as "正在查找…" with no failure line and no retry.
      (q) => lookupWithTimeout(window.api.ftSearch(q)),
      setAnswer,
      [],
      undefined,
      (error) => setFtError(error)
    )
  }
  /** The three index commands are fire-and-forget from the view's point of
   *  view. Their invokes cannot be cancelled, so a late answer from a pane
   *  that has since gone must not set status or blank a working search;
   *  `boundedIndexCommand` turns a channel that never answers into the same
   *  failure line a rejection would have produced.
   *  The writes themselves belong to the main process and keep running. */
  const alive = useRef(true)
  useEffect(() => {
    // React 18 StrictMode mounts, cleans up and mounts the same instance
    // again with its refs intact. A cleanup-only effect left `alive` false
    // for the second mount, so the three index commands really ran in the
    // main process while every renderer answer was silently dropped.
    alive.current = true
    ftProgress.current.reset()
    return () => {
      alive.current = false
      statusReadEpoch.current.invalidate()
      search.current?.cancel()
    }
  }, [])

  const wasBuilding = useRef(false)
  /** A command invoke can answer up to thirty seconds late, by which time
   *  progress has said something newer. Only the newest command answer is
   *  allowed to write status, bump the epoch or show its own failure line. */
  const commandEpoch = useRef(createCommandEpoch())
  useEffect(() => {
    // The edge, rather than every update: a build reports progress once per
    // paper, and a search is not wanted a thousand times over.
    return window.api.onFtProgress((s) => {
      // This is the fourth in-flight answer source in the hook. The three
      // command chains ask `alive.current`; a beat crossing the same edge
      // must not advance the epoch their `isCurrent(mine)` reads, nor bump
      // the search epoch on a view that has gone.
      if (!alive.current) return
      // Every beat owns the epoch and the building edge, including the beats
      // whose number is not worth a render. Only the state write has a gate.
      commandEpoch.current.observe()
      if (ftProgress.current.shouldPublish(s)) publishFtStat(s)
      if (wasBuilding.current && !s.building) setFtEpoch((e) => e + 1)
      wasBuilding.current = !!s.building
    })
  }, [])

  /**
   * Start a build, or a rebuild.
   *
   * The answer to `ftBuild` is the status the run *starts* with, not the one
   * it ends with, so the flag is set from here as well as from the progress
   * above: a run short enough never to report progress still has to end the
   * search's wait, or the answer "not found" stays up over a library that has
   * since been read in full.
   *
   * All three commands are named tails: `onError` composes a translated line
   * and writes it into App state, so the terminal `catch` arm can itself
   * reject. Nothing consumes the derived promise (these are button handlers),
   * and an unhandled rejection there would show the generic failure banner on
   * top of the specific index line.
   */
  const build = useCallback((rebuild: boolean) => {
    const mine = commandEpoch.current.send()
    boundedIndexCommand(window.api.ftBuild(rebuild)).then((s) => {
      if (!alive.current || !commandEpoch.current.isCurrent(mine)) return
      publishFtStat(s)
      wasBuilding.current = !!s.building
      // ftBuild answers with the status the run *starts* with.  When that
      // answer is already idle (a build that was refused, or one too short to
      // report progress) no edge will ever arrive, so end the search's wait
      // here instead of leaving "not found" over a library that has changed.
      if (!s.building) setFtEpoch((e) => e + 1)
    }).catch((e: unknown) => {
      if (!alive.current || !commandEpoch.current.isCurrent(mine)) return
      // The progress subscription owns the index state and will answer with
      // what the index is really doing. The reader still needs one line: a
      // refused build used to look exactly like a button that did nothing.
      onError(e)
    }).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
  }, [onError])

  const cancel = useCallback(() => {
    if (canceling) return
    if (!cancelClaim.current.claim()) return
    setCanceling(true)
    const mine = commandEpoch.current.send()
    boundedIndexCommand(window.api.ftCancel()).then((s) => {
      if (!alive.current || !commandEpoch.current.isCurrent(mine)) return
      publishFtStat(s)
      wasBuilding.current = false
      setFtEpoch((e) => e + 1)
    }).catch((e: unknown) => {
      if (!alive.current || !commandEpoch.current.isCurrent(mine)) return
      // As above: the next progress event is the authority on the index,
      // but a refused stop must not be silent.
      onError(e)
    }).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
      // Unconditional, so a StrictMode cleanup/remount cannot leave the stop
      // button disabled forever. The chain above already owns its named tail;
      // this last arm cannot reject on its own.
      .finally(() => {
        // A gate is not a state write: no epoch, no alive, no view identity.
        // Closing it inside the same unconditional arm as the busy state
        // keeps one exit for success, failure, timeout and a remount.
        cancelClaim.current.release()
        setCanceling(false)
      })
      // `finally` derives a new promise of its own; without this tail the
      // last arm of a fire-and-forget chain has no owner if React's state
      // setter ever throws (StrictMode remount, a torn-down renderer).
      .catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
  }, [onError, canceling])

  /** The index goes, and the hits go with it: they are hits into text that is
   *  no longer there, and leaving them up reads as a search that worked. */
  const clear = useCallback(() => {
    const mine = commandEpoch.current.send()
    boundedIndexCommand(window.api.ftClear()).then((s) => {
      if (!alive.current) return
      // Only the status is old news once progress has spoken; blanking the
      // hits is this command's own job and must still happen, or a clear
      // that reported progress would leave hits into a deleted index up.
      if (commandEpoch.current.isCurrent(mine)) publishFtStat(s)
      search.current?.cancel()
      setAnswer(null)
      // answer === null means "still searching" to the view; without a new
      // epoch the search effect would never re-ask and that phase would hang.
      setFtEpoch((e) => e + 1)
    }).catch((e: unknown) => {
      if (!alive.current || !commandEpoch.current.isCurrent(mine)) return
      // The hits stay up until a progress event proves the index changed;
      // a failed clear must not quietly blank a working search either.
      onError(e)
    }).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
  }, [onError])

  // The search runs in the main process against the whole corpus, so it is
  // debounced: typing a word should not start one scan per keystroke.
  // There is deliberately no cleanup on this effect. `ask` supersedes the
  // previous question itself, so a cleanup would only do the same thing
  // twice; the permanent unmount cleanup above is the one that matters.
  useEffect(() => {
    const q = ftQuery.trim()
    if (!active || q.length < 2) {
      search.current?.cancel()
      return
    }
    // A new question deserves a clean slate; a failure banner for a word the
    // reader has already replaced must not sit over the next lookup.
    setFtError(null)
    search.current?.ask(q, FULL_TEXT_QUERY_DEBOUNCE_MS)
  }, [active, ftQuery, ftEpoch])

  /** Retry the very word on screen. The epoch is what makes the search
   *  effect ask again when neither the word nor the active pane changed. */
  const retrySearch = useCallback(() => {
    setFtError(null)
    setFtEpoch((e) => e + 1)
  }, [])

  const current = ftQuery.trim()
  const matching = answerFor(answer, current)
  const ftHits = matching ?? NO_HITS
  /**
   * An answer tagged with an older word is not an answer to this one, and
   * neither is no answer at all. Both mean a lookup is still out, which is
   * the truth to put on screen instead of old rows or a premature "没找到".
   * Empty results are *not* `null`, so a real "not found" is still a "not
   * found" rather than a search that never ends.
   */
  const ftSearching = current.length >= 2 && matching === null

  return {
    ftQuery,
    setFtQuery,
    ftHits,
    ftSearching,
    ftError,
    retrySearch,
    ftStat,
    setFtStat: publishFtStat,
    statusReadEpoch: statusReadEpoch.current,
    build,
    canceling,
    cancel,
    clear
  }
}
