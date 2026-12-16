/**
 * Which answers the continuous column is still waiting for.
 *
 * The column used to keep one `gen` number for two different questions:
 * "is this bitmap still the one we want" and "is this jump still for the
 * paper on screen". `forgetPaints()` bumped it on every scale change, and
 * `tryJump()` compared the same number, so opening the column at a remembered
 * page and turning the zoom wheel in the same moment threw the destination
 * away. The reader saw the page box name a page the column never moved to,
 * and the next wheel event quietly changed the box back.
 *
 * A zoom invalidates bitmaps, not destinations: page heights are stored in
 * PDF points, so `tryJump()` asks for the offset again at the new scale.
 * A different pdf.js proxy invalidates both. Keeping the two counters in one
 * controller lets every await boundary ask the same question, and lets the
 * interleaving be tested without React, pdf.js or a clock.
 */
export interface PendingContinuousJump {
  n: number
  document: number
}

export interface ContinuousGenerations {
  /** Bitmaps, text layers and in-flight paints of the current layout are
   *  stale (a zoom, a document change, or leaving the reader). */
  invalidatePaint(): void
  /** A new pdf.js proxy arrived; a jump from the paper being left must not
   *  move the new one. Paint invalidation is the caller's separate job. */
  openDocument(): void
  /** Remember a jump until the heights it needs have arrived. */
  claimJump(n: number): PendingContinuousJump
  /** Whether the remembered jump still belongs to the paper on screen. */
  jumpIsWanted(jump: PendingContinuousJump | null): boolean
  /** The paint generation a batch of draws started from. */
  paintAtStart(): number
  /** Whether those draws can still write to the canvases on screen. */
  paintIsWanted(at: number): boolean
}

export function createContinuousGenerations(): ContinuousGenerations {
  let paint = 0
  let document = 0
  return {
    invalidatePaint() {
      paint++
    },
    openDocument() {
      document++
    },
    claimJump(n) {
      return { n, document }
    },
    jumpIsWanted(jump) {
      return jump !== null && jump.document === document
    },
    paintAtStart() {
      return paint
    },
    paintIsWanted(at) {
      return at === paint
    }
  }
}
