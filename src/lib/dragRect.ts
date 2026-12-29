/**
 * The rubber band drawn while a highlight is being dragged out.
 *
 * The pointer starts and ends inside one page box, and every mark in the
 * reader is stored as a fraction of that box, so the answer is the same
 * normalised rectangle the text-layer selection code produces. Keeping the
 * arithmetic here means the high-frequency handler can just remember the
 * latest point and let one frame publish the answer, while the geometry stays
 * testable without a DOM.
 *
 * Pure: no React, no DOM, no clock.
 */

export interface Point {
  x: number
  y: number
}

export interface Box {
  width: number
  height: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A zero-sized box must not turn a pointer position into Infinity or NaN,
 *  and neither must a damaged pointer reading. This answer is the 0..1 rect
 *  that `rectToPos` turns into PDF points on disk, so it carries the same
 *  finite rule as the read-side conversions. [推断] */
export function dragRectFor(start: Point, end: Point, box: Box): Rect {
  const width = box.width || 1
  const height = box.height || 1
  const zero = { x: 0, y: 0, w: 0, h: 0 }
  const inputs = [start.x, start.y, end.x, end.y, width, height]
  if (!inputs.every(Number.isFinite) || width <= 0 || height <= 0) return zero
  const out = {
    x: Math.min(start.x, end.x) / width,
    y: Math.min(start.y, end.y) / height,
    w: Math.abs(end.x - start.x) / width,
    h: Math.abs(end.y - start.y) / height
  }
  // Two finite extremes can still subtract to Infinity.
  return Object.values(out).every(Number.isFinite) ? out : zero
}
