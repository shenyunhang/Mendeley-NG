/**
 * The page numbers of a continuous PDF, as one stable array.
 *
 * `PdfViewer` mounts one wrapper per page so their heights add up to the
 * scroll range; an observer watches those wrappers and only a window around
 * the reader mounts a canvas. The wrapper list is O(pages) DOM nodes by
 * design, but the *array of numbers that produces it* used to be rebuilt by
 * `Array.from({ length: numPages })` on every render, including the render
 * the continuous-scroll rAF issues for every page crossed. Memoising this
 * pure answer on `[numPages]` keeps the DOM structure and the page-count
 * assertions intact while removing that allocation from the scroll path.
 *
 * Pure: no Electron, no filesystem, no clock, no React.
 */

export function pageNumbers(count: number): number[] {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return Array.from({ length: n }, (_, i) => i + 1)
}
