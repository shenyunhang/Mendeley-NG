/**
 * Which OS-appearance answer is still allowed to land.
 *
 * `useConfig` asks for the appearance twice: one `getSystemTheme()` read and a
 * subscription to `onSystemTheme`, plus a `prefers-color-scheme` listener for
 * hosts without a preload bridge. The comment in that effect already promised
 * that a late one-shot read must not overwrite a newer appearance, but the
 * only guard was `dead`, which covers unmount and nothing else. The read is an
 * IPC round trip while the push and matchMedia can answer in the same frame:
 * a dark-mode switch (or a new accent colour) landed first, and the older
 * read then put the whole `SystemTheme` back, including the accent, so the
 * window visibly recoloured itself a moment after the OS changed.
 *
 * The distinction is between a *live* answer and a *one-shot* answer. A live
 * answer supersedes the read permanently; a one-shot answer is only accepted
 * while no live answer has arrived. Nothing here knows about React, Electron,
 * colour or the clock, so both orderings can be checked without a window.
 */
export interface ThemeAnswer<T> {
  /** A subscription or media query answered. From now on the read is stale. */
  observe(): void
  /** The one-shot read arrived. `null` means it must not be rendered. */
  read(value: T): T | null
  /** The effect went away; no answer may land after it. */
  dispose(): void
  /** Diagnostics and tests. */
  observed(): boolean
}

export function createThemeAnswer<T>(): ThemeAnswer<T> {
  let superseded = false
  return {
    observe() {
      superseded = true
    },
    read(value) {
      return superseded ? null : value
    },
    dispose() {
      superseded = true
    },
    observed: () => superseded
  }
}
