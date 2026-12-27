/**
 * One confirmation box, many callers, none of them left waiting forever.
 *
 * The whole app shares a themed dialog served through a promise, so a caller
 * reads like the `confirm()` it replaced. A single `setState` slot could only
 * hold one request: a second destructive action arriving while the first box
 * was open overwrote it, dropped the first `resolve`, and left that caller's
 * `await` pending for the rest of the session. The reader saw a box change
 * its question mid-action, and the earlier action simply never continued.
 *
 * The queue keeps the same single box. Requests wait their turn, and settling
 * one publishes the next. Nothing outside this module has to know that more
 * than one request can exist; the shape is pure so it can be tested without
 * React.
 */

import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../../shared/workQueueCeiling'

export interface ConfirmRequest {
  /** A whole dictionary sentence, with `{name}` placeholders where a paper
   *  or folder name belongs. Interpolating before the call would produce a
   *  string that is not a key, so an English interface would fall back to
   *  Chinese on exactly the question that must be understood. */
  title: string
  body?: string
  /** Values for the placeholders in title and body. Reader data goes in
   *  here, never into the key itself. */
  vars?: Record<string, string | number>
  ok?: string
  cancel?: string
}

export interface Queued<R extends ConfirmRequest> {
  /** A fresh identity for every question. The box is one React node in one
   *  position: without a key, publishing the next request reuses the same
   *  `ConfirmDialog` instance, so its mount-only focus effect never moves the
   *  caret back to 取消 and a stray Enter can answer a question the reader
   *  has not read yet. */
  id: number
  req: R
  resolve: (v: boolean) => void
}

export interface ConfirmQueue<R extends ConfirmRequest> {
  ask: (req: R) => Promise<boolean>
  settle: (answer: boolean) => void
  /** Called when the window goes away: refuse everything still outstanding. */
  clear: () => void
  current: () => Queued<R> | null
  size: () => number
}

export function createConfirmQueue<R extends ConfirmRequest>(
  publish: (current: Queued<R> | null) => void
): ConfirmQueue<R> {
  let showing: Queued<R> | null = null
  const waiting: Queued<R>[] = []
  let sequence = 0

  const next = () => {
    showing = waiting.shift() ?? null
    publish(showing)
  }

  return {
    ask(req) {
      // Every other waiting FIFO in the app has a ceiling. A box that is not
      // settled (a hung destructive chain, a hidden window) used to collect
      // an unbounded number of promises that never resolved. A refusal is the
      // same answer as 取消, so the thirteen callers need no new catch.
      if (queueAtCeiling(waiting.length, DEFAULT_WORK_QUEUE_LIMIT)) {
        return Promise.resolve(false)
      }
      return new Promise<boolean>((resolve) => {
        waiting.push({ id: ++sequence, req, resolve })
        if (!showing) next()
      })
    },
    settle(answer) {
      if (!showing) return
      const done = showing
      showing = null
      done.resolve(answer)
      next()
    },
    clear() {
      const outstanding = showing ? [showing, ...waiting] : [...waiting]
      showing = null
      waiting.length = 0
      publish(null)
      for (const q of outstanding) q.resolve(false)
    },
    current: () => showing,
    size: () => waiting.length
  }
}
