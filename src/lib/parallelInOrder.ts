/**
 * A bounded pool that keeps the answer in the order it was asked for.
 *
 * `annotations:push` used to await one `createAnnotation` per highlight in a
 * loop: twenty highlights on one page were twenty round trips end to end, and
 * the reader waited for all of them before the next thing could happen. A bare
 * `Promise.all` would be just as wrong — it fires the whole batch at once and
 * hands results back in completion order, so a rate limit and a scrambled
 * id-to-highlight mapping both arrive together.
 *
 * The pool has as many workers as there is room for, each pulling the next
 * index and writing into a pre-sized output slot. Order is preserved, one
 * rejection ends the batch, and no more than `concurrency` calls are in
 * flight. Nothing here imports Electron, a clock or a network client.
 */
export async function parallelInOrder<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  if (!items.length) return out
  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency) || 1))
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      out[index] = await work(items[index]!, index)
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()))
  return out
}
