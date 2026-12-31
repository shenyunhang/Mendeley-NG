import { ignoreFailure, FAILURE } from '../../shared/failures'

interface Destroyable {
  destroy(): Promise<void>
}

/** A damaged worker's `destroy()` need not settle. Both callers clear their
 *  20-second parse clock before `finally` awaits `release()`, and the timeout
 *  arm deliberately does not wait for its own release, so this is the last
 *  await in the index queue that had no clock. [推断] Same budget as one
 *  document's parse, and it only says "stop waiting", not "cancel". */
const RELEASE_TIMEOUT_MS = 20_000

async function destroyWithClock(owner: Destroyable): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      owner.destroy(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), RELEASE_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** One owner per indexed file. pdf.js's document and loading task release
 * the same worker. Transfer ownership on open; never wait for a timed-out
 * worker in the index queue, and never release it again from finally. */
export class PdfIndexTask {
  private owner: Destroyable | null = null
  private expired = false

  /** The one named cleanup arm for both the owned task and the late document.
   *  A hanging destroy is ignored by name instead of stalling the build loop. */
  private async dispose(owner: Destroyable, timedOut: boolean): Promise<void> {
    try {
      await destroyWithClock(owner)
    } catch (e) {
      if (timedOut) ignoreFailure(FAILURE.workerCleanupTimedOut, e)
      else ignoreFailure(FAILURE.workerCleanup, e)
    }
  }

  async open<T extends Destroyable>(task: Destroyable & { promise: Promise<T> }): Promise<T> {
    this.owner = task
    const doc = await task.promise
    if (this.expired) {
      // The timeout arm already released the loading task and cleared the
      // owner, so `finally` will never see this document. Destroying it has
      // to happen here, before the throw, or every PDF that times out during
      // open leaks one parsed document and its worker for the whole session.
      await this.dispose(doc, true)
      throw new Error('timed out')
    }
    this.owner = doc
    return doc
  }

  async release(timedOut = false): Promise<void> {
    if (timedOut) this.expired = true
    const owner = this.owner
    this.owner = null
    if (!owner) return
    await this.dispose(owner, timedOut)
  }
}
