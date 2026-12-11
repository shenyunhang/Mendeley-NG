/**
 * Start a piece of work alongside a longer await without leaving a
 * rejection behind when the longer await finishes early.
 *
 * A bare `const ready = fsp.mkdir(dir)` next to `await client.fileMeta()`
 * looks like the right overlap, but every early return from the handler
 * abandons `ready`: if the directory cannot be created, Node reports an
 * unhandled rejection and the app looks fine while its console fills with
 * noise. Turning the answer into a value keeps the overlap and makes the
 * failure wait at the one place that can actually act on it.
 */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

export function settledWork<T>(work: Promise<T>): Promise<Settled<T>> {
  return work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  )
}

/** The only door that turns the held answer back into a value or a throw. */
export function takeSettled<T>(answer: Settled<T>): T {
  if (!answer.ok) throw answer.error
  return answer.value
}
