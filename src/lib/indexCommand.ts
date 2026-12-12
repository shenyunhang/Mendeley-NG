import { IPC_INDEX_COMMAND_TIMEOUT_MS } from './timing'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'

/**
 * A ceiling on the three commands that change the full-text index.
 *
 * Build, stop and clear are fire-and-forget from the pane's point of view: the
 * invoke answers with the status the run starts with, and progress owns the
 * index state from then on. That made them easy to leave unbounded. When the
 * channel never answers, `.catch` does not run either: no failure line, no
 * epoch bump, and a button that looks as though nothing happened.
 *
 * A local channel is not a network failure, so the timeout uses the neutral
 * error and the reader gets "try again later" instead of an invitation to fix
 * a connection that is fine. The clock is injectable for the same reason as
 * every other ceiling here: both branches are checkable without waiting.
 */
export function boundedIndexCommand<T>(work: Promise<T>, clock?: TimeoutClock): Promise<T> {
  return raceWithTimeout(
    work,
    IPC_INDEX_COMMAND_TIMEOUT_MS,
    () => unresponsiveIpcError(IPC_INDEX_COMMAND_TIMEOUT_MS),
    clock
  )
}
