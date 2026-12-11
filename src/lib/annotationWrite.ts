import type { Annotation } from '../../shared/types'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from './timing'

/** The smallest surface of `window.api` the annotation table needs. */
export interface AnnotationWriteApi {
  saveAnnotations: (list: Annotation[]) => Promise<{ ok: boolean }>
}

/** Resolved at call time, not import time, and spelled without the DOM
 *  `window` global so this pure module also compiles under the node config. */
function rendererApi(): AnnotationWriteApi {
  return (globalThis as unknown as { api: AnnotationWriteApi }).api
}

/**
 * One bounded write for every door to `annotations:save`.
 *
 * `annotationRead.ts` gave each of the five reads a ceiling; the write side
 * had none, although three doors hold a visible gate while they wait:
 * deleting a highlight from the notes view disables every delete button,
 * the reader's write queue stays held for the following recolour, note or
 * highlight, and the manual sync wraps the whole chain in a deadline that a
 * lost channel can outlive. A pending `invoke` therefore looked like a saved
 * edit while nothing reached disk, with no failure line and no way to retry.
 *
 * The ceiling is deliberately the neutral local one. `unresponsiveIpcError`
 * has no ASCII `timeout` marker, so the shared classifier says "稍后重试"
 * rather than telling somebody to check a network that is not involved in a
 * local file write. The api, ceiling and clock are injectable so the stall
 * can be tested without waiting thirty seconds.
 */
export function writeAnnotationTable(
  list: Annotation[],
  api: AnnotationWriteApi = rendererApi(),
  ms: number = IPC_LOCAL_WRITE_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<void> {
  return raceWithTimeout(
    api.saveAnnotations(list),
    ms,
    () => unresponsiveIpcError(ms),
    clock
  ).then(() => {})
}
