/**
 * One stable ref callback per key, for a list whose elements come and go.
 *
 * The continuous column keeps a wrapper for every page and mounts a canvas
 * and a text layer only for the window around the reader. Both inner ref
 * callbacks used to be inline arrows inside the `Array.from` render, so every
 * render of `PdfViewer` handed React two brand-new functions per mounted
 * page: React detached every old callback with `null` and then attached the
 * new one with the same element. The two `Map`s behind them were therefore
 * deleted from and written back to on every scroll page, zoom tick or note
 * draft keystroke, for no change in the DOM. A paint effect reading those
 * maps in the same commit could also see them mid-churn.
 *
 * React only calls a ref callback again when its identity changes, so one
 * cached closure per key is the whole fix: the map is touched exactly when
 * an element mounts or unmounts. The store is owned by the caller (a `useRef`
 * in the continuous hook) so the hook's cleanup rules stay where they are.
 *
 * Pure: no React, no DOM types at runtime, no Electron.
 */
export interface RefRegistry<K, V> {
  callbackFor(key: K): (el: V | null) => void
  /** Drop the cached closures. The store itself belongs to the caller. */
  forget(): void
  /** Diagnostics and tests. */
  size(): number
}

export function createRefRegistry<K, V>(store: Map<K, V>): RefRegistry<K, V> {
  const callbacks = new Map<K, (el: V | null) => void>()
  return {
    callbackFor(key) {
      const had = callbacks.get(key)
      if (had) return had
      const cb = (el: V | null): void => {
        if (el) {
          store.set(key, el)
        } else {
          // React only calls a stable ref with `null` when its element leaves
          // the tree. Drop the closure with it, so scrolling a very long
          // paper holds one callback per *mounted* page rather than one per
          // page ever visited. The next mount gets a fresh, equally stable
          // callback for its own lifetime.
          store.delete(key)
          callbacks.delete(key)
        }
      }
      callbacks.set(key, cb)
      return cb
    },
    forget() {
      callbacks.clear()
    },
    size: () => callbacks.size
  }
}
