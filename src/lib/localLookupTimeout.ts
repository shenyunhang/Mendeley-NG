/**
 * A ceiling on the two lookups that read an index on this machine.
 *
 * Full-text hits and reference hits both come from files in `<userData>`, not
 * from the cloud. Both are driven across event-loop turns in the main process,
 * so a slow disk is a slow answer, not a lost one; but a channel whose promise
 * never settles is worse than a slow answer. `useFullText` renders "正在查找…"
 * until an answer arrives, and the references pane holds `refsSearching` the
 * same way: neither had a failure banner or a retry button on that path.
 *
 * The shared `IpcTimeoutError` says "timeout" on purpose so a cloud request
 * that never answered gets the "check your connection" advice. That advice is
 * wrong here — the corpus and the offset table are on this disk — so a hung
 * local lookup gets its own sentence about retrying and, only then, rebuilding
 * the index. `raceWithTimeout` keeps the clock out of the way and attaches a
 * handler to the losing branch, so a late answer cannot become an unhandled
 * rejection; `latestSearch`'s generation guard still ignores it.
 */
import { friendlyError } from './actionFailure'
import type { Translator } from './i18n'
import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from './ipcTimeout'
import { IPC_LOOKUP_TIMEOUT_MS } from './timing'

export class LocalLookupTimeoutError extends Error {
  constructor(public readonly ms: number) {
    // Deliberately no ASCII "timeout" marker: the shared classifier matches
    // English causes, and this one must not be mistaken for a network fault.
    super(`本地索引查询未在 ${ms} ms 内答复`)
    this.name = 'LocalLookupTimeoutError'
  }
}

/** Run one local lookup with a ceiling that the caller's failure path can see.
 *  The clock is injectable so the ceiling itself can be checked without
 *  waiting, as `raceWithTimeout` does. */
export function lookupWithTimeout<T>(work: Promise<T>, clock?: TimeoutClock): Promise<T> {
  return raceWithTimeout(
    work,
    IPC_LOOKUP_TIMEOUT_MS,
    () => new LocalLookupTimeoutError(IPC_LOOKUP_TIMEOUT_MS),
    clock
  )
}

/**
 * The visible line for a failed lookup. `what` is the already translated
 * name of the action, as `friendlyError` expects; both panels pass a
 * dictionary key through their translator first.
 */
export function describeLookupFailure(error: unknown, what: string, t: Translator): string {
  // The status poll uses the shorter generic ceiling; it reads the same local
  // files, so it must not be answered with "check your connection" either.
  if (error instanceof LocalLookupTimeoutError || error instanceof IpcTimeoutError) {
    return t('本地索引查询没能完成，请重试一次；仍然没有答复再重建索引。')
  }
  return friendlyError(error, what, t)
}
