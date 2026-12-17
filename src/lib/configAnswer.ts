import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from './timing'

/**
 * The ceiling on the one shared preference-write channel.
 *
 * `config:set` is a local `loadConfig()` + `saveConfig()` pair on a small
 * JSON file. It is called from twenty-odd places, and `修改全文检索页数`
 * awaits it inside `actionGuard.run`, whose `running` flag is only lowered
 * in `finally`. A channel that never answered therefore locked all fifteen
 * gated actions for the rest of the session, and the reporter never fired
 * because a pending promise is not a rejection.
 *
 * `getConfig` reads the same file with the eight-second status ceiling, so
 * the write gets the same one; the neutral local error keeps
 * `classifyActionFailure` from sending the reader to check a connection
 * that is fine. Keeping the rule here, rather than in `configWrite.ts`,
 * leaves `window` out of the Node-only typecheck project and lets the
 * deadline share the injected clock of every other bounded answer.
 */
export function configAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    IPC_STATUS_TIMEOUT_MS,
    () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS),
    clock
  )
}
