/**
 * Whether the painted text layer is worth measuring for this page.
 *
 * `pdfFindLayer.ts` walks every `.tx` span of a page, builds a character
 * index over the whole text and forces layout with `createRange()` for each
 * occurrence. The continuous column asks for marks on every mounted page,
 * but only the few pages with a hit have anything to draw. Asking on every
 * page made one status-line push, one keystroke in a note or one progress
 * beat cost O(mounted pages x page characters) of synchronous main-thread
 * work plus a handful of forced layouts.
 *
 * The page scan's own index is the answer, so the caller can decide before
 * it touches the DOM at all. Kept apart from `findLayerRects` so the rule
 * compiles in the node project, where DOM types are deliberately absent.
 */
export function shouldMeasureFindLayer(hitsOnPage: number, query: string): boolean {
  return Number.isFinite(hitsOnPage) && hitsOnPage > 0 && !!query
}
