import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from './ipcTimeout'

/**
 * A cloud follow-up may report a failure, but it may not hold a local answer.
 *
 * Deleting a highlight is a local edit first: the local table has to lose the
 * row before anything asks the network. The old order awaited an unbounded
 * `ipcRenderer.invoke` to delete the cloud copy and only then wrote the local
 * table, so a lost channel left the mark on screen with no busy state, no
 * error line and the paper's write queue held for the rest of the session.
 * Swallowing the error did not help either: a timed-out delete and a cloud
 * record that was already gone looked the same to the reader.
 *
 * Both doors in this module are bounded by the same clock as the other
 * one-press cloud actions, and a failure goes to the caller's visible sink.
 * The injected clock lets the timeout branch be tested without waiting.
 */
export interface CloudFollowUpOptions {
  timeoutMs: number
  onFailure: (error: unknown) => void
  clock?: TimeoutClock
}

/** Run one bounded cloud call whose failure is only a warning to the reader. */
export async function boundedCloudFollowUp(
  work: () => Promise<unknown>,
  o: CloudFollowUpOptions
): Promise<void> {
  try {
    await raceWithTimeout(
      work(),
      o.timeoutMs,
      () => new IpcTimeoutError(o.timeoutMs),
      o.clock
    )
  } catch (error) {
    o.onFailure(error)
  }
}

/**
 * Await the local write, hand back its answer, and only then talk to the
 * cloud. A `null` follow-up means there is no remote copy to remove.
 */
export async function afterLocalWrite<T>(
  local: Promise<T>,
  followUp: (() => Promise<unknown>) | null,
  o: CloudFollowUpOptions
): Promise<T> {
  const answer = await local
  if (followUp) await boundedCloudFollowUp(followUp, o)
  return answer
}
