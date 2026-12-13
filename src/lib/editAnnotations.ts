import type { AnnotationEdit, AnnotationEditAnswer } from '../../shared/annotationEdit'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from './timing'

/** The smallest surface of `window.api` one scoped annotation edit needs. */
export interface AnnotationEditApi {
  editAnnotations: (edit: AnnotationEdit) => Promise<AnnotationEditAnswer>
}

/** Resolved at call time, not import time, and spelled without the DOM
 *  `window` global so this pure module also compiles under the node config. */
function rendererApi(): AnnotationEditApi {
  return (globalThis as unknown as { api: AnnotationEditApi }).api
}

/**
 * The bounded door to `annotations:edit`.
 *
 * The channel answers only after the queued read-modify-write has landed, so
 * a lost invoke would otherwise leave the reader's write queue held forever:
 * every following highlight, recolour, note and manual sync queues behind it,
 * none of them reports a failure. The ceiling is the same local-write one as
 * `writeAnnotationTable()`, and `unresponsiveIpcError` carries no ASCII
 * `timeout` marker, so the classifier says "稍后重试" instead of blaming a
 * network that is not involved in a local JSON write.
 *
 * The api, ceiling and clock are injectable so the stall and its advice can be
 * tested without waiting thirty seconds.
 */
export function editAnnotations(
  edit: AnnotationEdit,
  api: AnnotationEditApi = rendererApi(),
  ms: number = IPC_LOCAL_WRITE_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<AnnotationEditAnswer> {
  return raceWithTimeout(api.editAnnotations(edit), ms, () => unresponsiveIpcError(ms), clock)
}
