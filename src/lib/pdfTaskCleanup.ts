import { ignoreFailure, FAILURE } from '../../shared/failures'

/** Anything with pdf.js's loading-task lifetime. */
interface DestroyableTask {
  destroy: () => Promise<void>
}

/**
 * Releasing a superseded PDF load.
 *
 * Clicking through rows starts a `getDocument()` for every click. Leaving the
 * earlier tasks alone lets each parse run to completion on the renderer's main
 * thread. Destroying the task stops the in-flight parse and releases the
 * document the previous row had opened. `destroy()` rejects when pdf.js has
 * already torn the worker down, which has no consequence for the reader, so
 * the decision goes through a named door rather than an empty catch.
 */
export function destroyLoadingTask(task: DestroyableTask): Promise<void> {
  // `pdfMetaIds` calls this from a `finally` arm. A `destroy()` that throws
  // synchronously (or hands back a non-promise) would turn that arm into a
  // throw of its own and fail an import that had already answered. The named
  // door has to cover both shapes, not only a rejected promise.
  try {
    return task.destroy().catch((e) => {
      ignoreFailure(FAILURE.workerCleanup, e)
    })
  } catch (e) {
    ignoreFailure(FAILURE.workerCleanup, e)
    return Promise.resolve()
  }
}
