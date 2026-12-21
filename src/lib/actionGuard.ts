/**
 * The one door for the small asynchronous actions a click starts.
 *
 * A folder rename, a PDF directory pick, a name-template change and a full
 * resync each used to be written as an `async` prop with no `catch`. When the
 * IPC call rejected, React reported an unhandled rejection and the window did
 * nothing at all: the name stayed as it was, no banner appeared, and the
 * reader could not tell a failed action from one that had not been started.
 * A second press on the same button while the first call was still out did
 * the same work twice, which for `renamePdfs` means moving real files twice.
 *
 * Two rules fix both. An action names itself so its failure can be reported
 * as one actionable sentence rather than as `ENOENT` or `fetch failed`, and
 * the raw detail goes to the console instead. A gated action cannot be
 * started twice; the second press is answered with a line saying so, not with
 * silence. `attempt` is the same reporting without a gate, for independent
 * one-shot commands that must not block each other.
 *
 * Nothing here knows about React, Electron or what an action does with its
 * result; the caller's closure owns that. The clock, the reporter and the
 * wording are injected so the gate can be tested without a window.
 */

export interface ActionGuardOptions<W> {
  /** Where the one visible line goes. */
  report: (message: string) => void
  /** Turn a failure plus the action's name into an actionable sentence. */
  describe: (error: unknown, what: W) => string
  /** What a second, refused press is told. */
  busy: (what: W) => string
  /** The technical detail, for the console only. */
  log?: (what: W, error: unknown) => void
}

export interface ActionGuard<W> {
  isBusy: () => boolean
  /** Run a gated action. Resolves true only when the whole action finished. */
  run: (what: W, action: () => Promise<void>) => Promise<boolean>
  /** Report failures without excluding other, independent commands. */
  attempt: (what: W, action: () => Promise<void>) => Promise<boolean>
}

export function createActionGuard<W>(o: ActionGuardOptions<W>): ActionGuard<W> {
  /** The name is kept with the boolean so a refused press can be told what
   *  is actually running. Reporting the name of the press that was just
   *  refused used to say 「新建文件夹」还在进行中 while a full sync was the
   *  one holding the gate: an untrue state line about the reader's own
   *  action, with no hint about which command to wait for. A boxed value
   *  keeps `null` a reliable "nothing running" even when W includes null. */
  let running: { what: W } | null = null

  const attempt: ActionGuard<W>['attempt'] = async (what, action) => {
    try {
      await action()
      return true
    } catch (error) {
      o.log?.(what, error)
      o.report(o.describe(error, what))
      return false
    }
  }

  return {
    isBusy: () => running !== null,
    attempt,
    async run(what, action) {
      if (running) {
        o.report(o.busy(running.what))
        return false
      }
      running = { what }
      try {
        return await attempt(what, action)
      } finally {
        // The gate is released even when reporting itself throws, so one bad
        // message cannot lock every later action out of the window.
        running = null
      }
    }
  }
}
