import type { AnnotationSyncAnswer, AnnotationSyncIntent } from '../../shared/annotationSyncIntent'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from './timing'

/** The smallest surface of `window.api` one scoped sync needs. */
export interface AnnotationSyncApi {
  syncAnnotations: (intent: AnnotationSyncIntent) => Promise<AnnotationSyncAnswer>
}

/** Resolved at call time, not import time, and spelled without the DOM
 *  `window` global so this pure module also compiles under the node config. */
function rendererApi(): AnnotationSyncApi {
  return (globalThis as unknown as { api: AnnotationSyncApi }).api
}

/**
 * The bounded door to `annotations:sync`.
 *
 * The channel answers only after the queued read-modify-write has landed.
 * A lost invoke would otherwise leave the reader's write queue held for
 * the rest of the cloud deadline: every later highlight, note and sync
 * queues behind it with no failure line. The ceiling is the same local
 * write one as `annotations:edit`; the sync's own deadline bounds the
 * cloud calls before this door is reached.
 *
 * `unresponsiveIpcError` carries no ASCII `timeout` marker, so the
 * classifier offers "try again later" instead of blaming the network for
 * a local JSON write that never answered.
 */
export function syncAnnotations(
  intent: AnnotationSyncIntent,
  api: AnnotationSyncApi = rendererApi(),
  ms: number = IPC_LOCAL_WRITE_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<AnnotationSyncAnswer> {
  return raceWithTimeout(api.syncAnnotations(intent), ms, () => unresponsiveIpcError(ms), clock)
}
