import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from './ipcTimeout'
import { UNDO_TIMEOUT_MS } from './timing'

/**
 * The one bounded wait behind a popped undo step.
 *
 * `useUndo` takes the step off the stack before awaiting its `run`, so a
 * stalled cloud channel loses that step silently: no busy flag, no retry,
 * no error line, and Ctrl+Z now answers for the next older step instead.
 * Most undo steps are `runBatch` calls whose items are individually bounded,
 * but a merge rollback is a chain of bare awaits and deadlocks in the app's
 * write chain would not be caught by a per-item ceiling either.
 *
 * The clock is injectable so a step that never answers can be tested without
 * waiting three minutes. The ASCII `timeout` marker in `IpcTimeoutError`
 * reaches the shared classifier's connection line; the raw detail stays in
 * the console through the app's existing `onError`.
 */
export function raceUndoStep(
  run: () => Promise<void>,
  clock?: TimeoutClock
): Promise<void> {
  return raceWithTimeout(
    run(),
    UNDO_TIMEOUT_MS,
    () => new IpcTimeoutError(UNDO_TIMEOUT_MS),
    clock
  )
}

/**
 * One undo step at a time.
 *
 * A batch rollback can hold cloud calls for as long as `UNDO_TIMEOUT_MS`.
 * Ctrl+Z twice inside that window used to pop two different steps and run
 * their cloud calls against each other, while the menu kept naming the next
 * undo as if nothing were in flight. The gate is claimed synchronously before
 * the first `await` — React state would arrive a render too late for a pair
 * of keypresses in the same tick — and released in `finally`, so a rejection
 * or a timeout cannot leave the stack permanently locked.
 */
export interface UndoGate {
  claim(): boolean
  release(): void
  busy(): boolean
}

export function createUndoGate(): UndoGate {
  let held = false
  return {
    claim: () => {
      if (held) return false
      held = true
      return true
    },
    release: () => {
      held = false
    },
    busy: () => held
  }
}
