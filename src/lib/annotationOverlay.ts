import { highlightWash, type Rect } from './pdfgeom'

/**
 * One highlight rectangle, shared by the single page and the continuous
 * column.
 *
 * The reader builds these from two different shapes: local marks carry a
 * `rects` array whose objects survive a zoom, cloud marks carry absolute
 * PDF points that `rectsFor` converts into *new* objects on every render.
 * A plain `memo` therefore protects the first kind and not the second,
 * which is the one a synced library actually shows. This module owns the
 * value comparison so both kinds get the same boundary: numbers, not object
 * identity, decide whether a mark needs to be drawn again.
 *
 * It also owns the two answers a mark gives twice over. `title` and
 * `aria-label` used to each run `a.note || t('高亮')`, and both map sites
 * built the same key and the same four percentage strings by hand. Nothing
 * here touches React, Electron or the DOM.
 */

/** The primitives one overlay row needs. `onSelect` is a stable delegate. */
export interface OverlayHitFacts {
  id: string
  rect: Rect
  note?: string
  color: string
  selected: boolean
  highlightLabel: string
  onSelect: (id: string) => void
}

export interface OverlayBounds {
  left: string
  top: string
  width: string
  height: string
}

/** One sentence for both the tooltip and the accessibility tree. */
export function overlayHitLabel(note: string | undefined, highlightLabel: string): string {
  return note || highlightLabel
}

/** 0..1 coordinates, from the top left, as CSS percentages. */
export function overlayHitBounds(rect: Rect): OverlayBounds {
  // `rect` can come from a legacy `rects` row that never went through
  // `posToRect`. One NaN is a `NaN%` inline style, which the layout drops
  // and the accessibility tree still announces as a hit box.
  const r = Number.isFinite(rect.x) && Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) && Number.isFinite(rect.h)
    ? rect
    : { x: 0, y: 0, w: 0, h: 0 }
  // A finite input is not enough: `1e308 * 100` is Infinity, and a
  // `1e302%` box still explodes layout while the row stays in the
  // accessibility tree. Normalised page coordinates are a narrow domain;
  // 10_000% keeps legacy rects well outside 0..1 intact and refuses the
  // products that no PDF page can produce. [推断]
  const pct = (v: number) => {
    const scaled = v * 100
    return `${Number.isFinite(scaled) && Math.abs(scaled) <= 10_000 ? scaled : 0}%`
  }
  return {
    left: pct(r.x),
    top: pct(r.y),
    width: pct(r.w),
    height: pct(r.h)
  }
}

/** The selected ring is a token, not a colour, so it follows the theme. It
 *  is drawn on pdf.js's white paper, where `--accent` is only 1.85:1 and
 *  every other paper-facing state already uses `--paper-ring` (6.63:1);
 *  WCAG 1.4.11 asks 3:1 for a state indicator. */
export function overlayHitStyle(rect: Rect, color: string, selected: boolean) {
  return {
    position: 'absolute' as const,
    ...overlayHitBounds(rect),
    background: highlightWash(color),
    cursor: 'pointer' as const,
    mixBlendMode: 'multiply' as const,
    boxShadow: selected ? '0 0 0 1px var(--paper-ring)' : undefined
  }
}

/** Both page renderers list the rectangles of one annotation in order. */
export function overlayHitKey(id: string, index: number): string {
  return `${id}-${index}`
}

function sameRect(a: Rect, b: Rect): boolean {
  const same = (x: number, y: number) => x === y || (Number.isNaN(x) && Number.isNaN(y))
  return same(a.x, b.x) && same(a.y, b.y) && same(a.w, b.w) && same(a.h, b.h)
}

/** `memo` comparator: the delegate is stable, the rect is compared by value. */
export function sameOverlayHit(a: OverlayHitFacts, b: OverlayHitFacts): boolean {
  return a === b || (
    a.id === b.id &&
    a.selected === b.selected &&
    a.note === b.note &&
    a.color === b.color &&
    a.highlightLabel === b.highlightLabel &&
    a.onSelect === b.onSelect &&
    sameRect(a.rect, b.rect)
  )
}
