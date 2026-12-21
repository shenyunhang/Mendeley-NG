/**
 * A push to the window is a notification, not part of the answer.
 *
 * `getWin()` keeps the BrowserWindow until `closed`, but Chromium destroys
 * its `webContents` earlier. A background run that is still publishing when
 * the window goes away gets "Object has been destroyed" out of
 * `webContents.send`. Where the sink sits inside the same `try` as the disk
 * write, that throw turns a batch that was already written into a reported
 * failure; in a worker's `finally` it poisons the run's accounting.
 *
 * Other channels already wrap their sends in a local try/catch with the same
 * reasoning. This is that rule in one pure place so a long-running refresh
 * can hand its sinks straight to it: the original failure stays in the
 * console when the caller wants it, and the caller's answer never changes.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
export function safeSend(send: () => void, onFailure?: (error: unknown) => void): void {
  try {
    send()
  } catch (error) {
    onFailure?.(error)
  }
}
