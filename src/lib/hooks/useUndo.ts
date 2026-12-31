import { useCallback, useEffect, useRef, useState } from 'react'
import { createUndoGate, raceUndoStep, undoStepBudget } from '../undoStep'
import { FAILURE, ignoreFailure } from '../../../shared/failures'

/**
 * One step of undo.  `run` is a closure rather than a description of the
 * change, because the operations being undone are all cloud calls whose
 * inverse is another cloud call; there is no shared state to diff against.
 * `budgetMs` says how long that inverse batch is allowed to take; see
 * `undoStepBudget` for why a whole batch cannot share one step's clock.
 */
export interface UndoEntry {
  id: string
  label: string
  run: () => Promise<void>
  budgetMs: number
}

/**
 * The undo stack.
 *
 * Kept here rather than in the component because the keydown listener is
 * installed once and has to reach the stack through a ref: a closure captured
 * at mount would still be looking at the first render's empty list, and Ctrl+Z
 * would undo nothing.  What the stack holds belongs to no one view — every
 * panel in the app can put a step on it.
 *
 * The ref is the authority, not the state.  React batches state updates, so
 * two Ctrl+Z presses inside one render used to read the same `undo` array,
 * claim the same top entry twice and pop the stack twice.  Popping the ref
 * synchronously before the first `await` makes the second press see the new
 * top, which is what "undo twice" is supposed to mean.
 */
export function useUndo(onError: (error: unknown) => void) {
  const [undo, setUndo] = useState<UndoEntry[]>([])
  const [undoing, setUndoing] = useState(false)
  const stackRef = useRef<UndoEntry[]>([])
  const gate = useRef(createUndoGate())
  /** The keydown listener is installed once for the whole window, so an
   *  inverse cloud batch can still be in flight when this hook unmounts.
   *  React 18 StrictMode reuses refs after its first cleanup, hence revive. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  /** Most recent last, capped: an undo stack that grows without bound is a
   *  memory leak dressed up as a feature. `poolItems` is the size of the
   *  inverse `runBatch`, `serialItems` the count of one-at-a-time cloud calls
   *  around it: both are workloads, not timings, so a caller cannot invent
   *  its own ceiling. */
  const pushUndo = useCallback((
    label: string,
    run: () => Promise<void>,
    poolItems = 0,
    serialItems = 0
  ) => {
    stackRef.current = [
      ...stackRef.current,
      {
        id: 'u' + Date.now().toString(36),
        label,
        run,
        budgetMs: undoStepBudget(poolItems, serialItems)
      }
    ].slice(-20)
    setUndo(stackRef.current)
  }, [])

  const doUndo = useCallback(async () => {
    const top = stackRef.current[stackRef.current.length - 1]
    // The gate is a ref, not state: two Ctrl+Z presses in one tick would both
    // read `undoing === false` and start two overlapping cloud rollbacks.
    if (!top || !gate.current.claim()) return
    setUndoing(true)
    // pop first, so a failure cannot leave the same step to be retried
    // forever against a cloud that has already moved on
    stackRef.current = stackRef.current.slice(0, -1)
    setUndo(stackRef.current)
    try {
      // The step is already off the stack. A bounded wait turns a lost
      // channel into the same named 「撤销失败」 line that a rejection gets,
      // instead of losing the action without saying anything. The ceiling
      // covers the whole inverse batch, so the gate cannot be released while
      // its cloud pool is still working.
      await raceUndoStep(top.run, top.budgetMs)
    } catch (e) {
      // The app names this action in the reader's language. A Node error code
      // is neither a sentence nor something to do next.
      if (alive.current) onError(e)
    } finally {
      // The gate always has to come back: it is a ref, not a state, so no
      // unmount will release it for us.
      gate.current.release()
      if (alive.current) setUndoing(false)
    }
  }, [onError])

  // read by the keydown listener, which is installed once and outlives every
  // render: it has to be handed the current stack, not the one at mount
  const undoRef = useRef<() => void>(() => {})
  undoRef.current = () => {
    // The listener has no caller to hand a rejection to. The try/catch/
    // finally above owns the step itself, but its own arms can still throw;
    // name that tail instead of letting it reach the window's banner.
    void doUndo().catch((e) => ignoreFailure(FAILURE.undoTail, e))
  }

  return { undo, undoing, pushUndo, doUndo, undoRef }
}
