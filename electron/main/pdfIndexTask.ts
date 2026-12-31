import { ignoreFailure, FAILURE } from '../../shared/failures'

interface Destroyable {
  destroy(): Promise<void>
}

/** One owner per indexed file. pdf.js's document and loading task release
 * the same worker. Transfer ownership on open; never wait for a timed-out
 * worker in the index queue, and never release it again from finally. */
export class PdfIndexTask {
  private owner: Destroyable | null = null
  private expired = false

  async open<T extends Destroyable>(task: Destroyable & { promise: Promise<T> }): Promise<T> {
    this.owner = task
    const doc = await task.promise
    if (this.expired) throw new Error('timed out')
    this.owner = doc
    return doc
  }

  async release(timedOut = false): Promise<void> {
    if (timedOut) this.expired = true
    const owner = this.owner
    this.owner = null
    if (!owner) return
    try {
      await owner.destroy()
    } catch (e) {
      if (timedOut) ignoreFailure(FAILURE.workerCleanupTimedOut, e)
      else ignoreFailure(FAILURE.workerCleanup, e)
    }
  }
}
