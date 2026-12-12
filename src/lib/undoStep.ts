import { BATCH_LANES } from './budgets'
import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from './ipcTimeout'
import { BATCH_ITEM_TIMEOUT_MS, UNDO_TIMEOUT_MS } from './timing'

/**
 * The ceiling of one undo step, measured against the work the step has to do.
 *
 * `UNDO_TIMEOUT_MS` bounds the whole popped step, but the inverse of a bulk
 * action is another `runBatch`: `BATCH_LANES` workers, each with its own
 * `BATCH_ITEM_TIMEOUT_MS`. Ten papers on three lanes can legitimately need
 * four waves, 240 seconds, while the outer ceiling said 180. The outer race
 * then won first: the hook released the gate and showed 「撤销失败」 while
 * `restoreDocs` was still restoring papers, and its later success summary
 * overwrote that failure line. A reader could also press Ctrl+Z again and
 * run another cloud rollback against the one still in flight.
 *
 * One extra wave leaves room for the status read or the field reverts that
 * surround the pool; `serialItems` covers a chain of single-lane calls such
 * as `revertFields`, each with the same per-call ceiling. The result is still
 * bounded and still falls back to the named floor for an ordinary one-step
 * undo, so a lost channel can never hold the gate forever.
 *
 * Pure arithmetic: no React, no Electron, and every input injectable so the
 * three-lane shape can be compared with a serial reference in a Node test.
 */
export function undoStepBudget(
  poolItems = 0,
  serialItems = 0,
  lanes = BATCH_LANES,
  itemMs = BATCH_ITEM_TIMEOUT_MS,
  floorMs = UNDO_TIMEOUT_MS
): number {
  const safeLanes = Math.max(1, Math.floor(lanes) || 1)
  const waves = Math.ceil(Math.max(0, poolItems) / safeLanes)
  const poolMs = waves ? (waves + 1) * itemMs : 0
  const serialMs = Math.max(0, serialItems) * itemMs
  return Math.max(floorMs, poolMs + serialMs)
}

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
 * The second argument is either a budget in milliseconds or the injected
 * clock the tests have always passed here; keeping both shapes lets the
 * existing fake-clock cases stay untouched. The ASCII `timeout` marker in
 * `IpcTimeoutError` reaches the shared classifier's connection line; the raw
 * detail stays in the console through the app's existing `onError`.
 */
export function raceUndoStep(
  run: () => Promise<void>,
  budgetOrClock?: number | TimeoutClock,
  clock?: TimeoutClock
): Promise<void> {
  const budget = typeof budgetOrClock === 'number' ? budgetOrClock : UNDO_TIMEOUT_MS
  const injected = typeof budgetOrClock === 'number' ? clock : budgetOrClock
  const ms = Number.isFinite(budget) ? Math.max(1, budget) : UNDO_TIMEOUT_MS
  return raceWithTimeout(
    run(),
    ms,
    () => new IpcTimeoutError(ms),
    injected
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
