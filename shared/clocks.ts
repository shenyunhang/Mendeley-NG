/**
 * One shape for every rule whose timers are injected in tests.
 *
 * `raceWithTimeout`, `createFlashMessage` and `createProgressWatch` each
 * declared their own two-function clock interface and each built the same
 * `setTimeout` / `clearTimeout` adapter at module load. Three copies meant
 * three places to change when the timer type or the cast has to move, and a
 * fourth caller would have been a fourth copy. A shared interface also lets
 * one manual clock stand in for all three rules in one test.
 *
 * The clock is a pair of functions rather than `window` or `globalThis`, so
 * nothing here knows about React, Electron, Node or the DOM: the caller
 * injects a fake one and never waits. `set` returns an opaque handle; only
 * the matching `clear` ever sees it again.
 */
export interface TimeoutClock {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

/**
 * The real clock used when no fake is injected.
 *
 * The cast is the only platform-dependent line: under the web project's DOM
 * types `setTimeout` answers a number, under the node project's types a
 * `NodeJS.Timeout`. Both are opaque to the rules, and both are accepted by
 * the matching `clearTimeout`.
 */
export const realTimeoutClock: TimeoutClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}
