/** Which draw of the single-page canvas is still the one on screen.
 *
 *  A page turn, a zoom change and a resize each start a new `render()`. The
 *  old one is not cancelled by React: its `getPage`, its in-flight bitmap and
 *  its text-layer read all keep running. Only the last pdf.js render task was
 *  guarded by a generation number, so a cached turn that arrived late could
 *  still write the previous page's canvas and the previous page's selectable
 *  text over the page now in front of the reader.
 *
 *  Keeping the answer in one small controller makes every await boundary ask
 *  the same question, and lets the effect's cleanup retire every in-flight
 *  draw when the reader leaves the paper.
 */
export interface RenderGeneration {
  /** Claim the draw that starts now; every earlier claim becomes stale. */
  begin: () => number
  /** Whether `id` is still the draw the reader is waiting for. */
  isCurrent: (id: number) => boolean
  /** Retire the current draw without starting a new one (unmount / leave). */
  invalidate: () => void
  /** How many times the owning effect has been retired. A rejection that
   *  arrives after a cleanup belongs to an effect that no longer exists,
   *  even if a newer draw has already claimed the generation. */
  retireEpoch: () => number
}

export function createRenderGeneration(): RenderGeneration {
  let current = 0
  let retired = 0
  return {
    begin: () => ++current,
    isCurrent: (id: number) => current === id,
    invalidate: () => {
      current++
      retired++
    },
    retireEpoch: () => retired
  }
}

/** A stable predicate for one claim, handed to helpers that await on their
 *  own (the text layer, for instance) so they can check after their await. */
export function stillRender(generation: RenderGeneration, id: number): () => boolean {
  return () => generation.isCurrent(id)
}
