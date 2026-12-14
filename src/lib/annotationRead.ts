import type { Annotation } from '../../shared/types'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from './timing'

/** The smallest surface of `window.api` the annotation table needs. */
export interface AnnotationReadApi {
  loadAnnotations: () => Promise<Annotation[]>
}

/** The smallest surface of `window.api` one paper's highlights need. */
export interface AnnotationRowsForApi {
  annotationRowsFor: (docId: string) => Promise<Annotation[]>
}

/** Resolved at call time, not import time, and spelled without the DOM
 *  `window` global so this pure module also compiles under the node config. */
function rendererApi(): AnnotationReadApi & AnnotationRowsForApi {
  return (globalThis as unknown as { api: AnnotationReadApi & AnnotationRowsForApi }).api
}

/**
 * One bounded read for every door to `annotations:load`.
 *
 * The channel is a local file read, but a busy main process or a lost channel
 * can still leave its promise pending forever. Five call sites awaited it
 * directly: opening the cross-document notes view, deleting a highlight, the
 * re-read after that confirmation, the mount read for the export menu and the
 * debounced read after a write burst. Only the first one had a ceiling, so a
 * stalled delete showed neither busy nor error, a reader could press it again
 * with no effect, and the export menu kept answering from an old snapshot.
 *
 * The ceiling is deliberately the neutral local one: `unresponsiveIpcError`
 * has no ASCII `timeout` marker, so the shared classifier says "稍后重试"
 * rather than telling somebody to check a network that is not involved. The
 * api and the clock are injectable so the stall and its advice can be tested
 * without waiting eight seconds.
 */
export function readAnnotationTable(
  api: AnnotationReadApi = rendererApi(),
  ms: number = IPC_STATUS_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<Annotation[]> {
  return raceWithTimeout(
    api.loadAnnotations(),
    ms,
    () => unresponsiveIpcError(ms),
    clock
  )
}

/**
 * The bounded door for one paper's highlights.
 *
 * Opening a PDF, switching papers and the retry line after a failed read all
 * used to ask `annotations:load` for the entire table and keep only a handful
 * of rows in the renderer. That is a multi-megabyte structured clone on every
 * paper switch, growing with every highlight ever drawn in the library. The
 * scoped channel answers from the main process's by-document index, so the
 * payload is the size of this paper's marks.
 *
 * The ceiling, the neutral local error and the injectable clock are the same
 * ones `readAnnotationTable` uses: a lost channel must still raise the retry
 * line for this paper instead of showing 「这篇还没有标注」 for ever.
 */
export function readAnnotationRowsFor(
  docId: string,
  api: AnnotationRowsForApi = rendererApi(),
  ms: number = IPC_STATUS_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<Annotation[]> {
  return raceWithTimeout(
    api.annotationRowsFor(docId),
    ms,
    () => unresponsiveIpcError(ms),
    clock
  )
}
