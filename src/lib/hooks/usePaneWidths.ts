import { useEffect, useMemo, useRef, useState } from 'react'
import { writeConfig } from '../configWrite'
import { PANE_WIDTH_PERSIST_DEBOUNCE_MS } from '../timing'
import { usePersistAfterMount } from './usePersistAfterMount'
import {
  LEFT_MAX,
  LEFT_MIN,
  MID_MIN,
  RIGHT_MAX,
  RIGHT_MIN,
  clampLeft,
  clampNum,
  clampRight,
  fitPaneWidths
} from '../panes'

/**
 * The two draggable pane edges, and the widths they are remembered by.
 *
 * Both drags are clamped against the same floor for the middle pane, so
 * neither can squeeze the document list out of existence, and the clamp is
 * recomputed from the live box because the window can be resized between two
 * drags.  The folder tree is a fixed width, because a tree does not get wider
 * when the window does; the reader is a share of the window, because that is
 * exactly what it should follow.  Both are remembered.
 *
 * The widths come from `useConfig` and are written back through it: this hook
 * owns only the dragging, not the persistence of the numbers it drags to.
 */
export function usePaneWidths({
  leftW,
  rightPct,
  setLeftW,
  setRightPct,
  configHydrated
}: {
  leftW: number
  rightPct: number
  setLeftW: (w: number) => void
  setRightPct: (p: number) => void
  configHydrated: boolean
}) {
  const bodyRef = useRef<HTMLDivElement>(null)

  /** The live width of the three-pane row. A remembered width is clamped at
   *  drag time, but the window itself can shrink afterwards; CSS then gives
   *  the list its floor by shrinking the two side panes, while config and the
   *  sliders still name the wide-window numbers. `fitPaneWidths` answers what
   *  is actually on screen without writing a new preference. */
  const [boxWidth, setBoxWidth] = useState(0)
  useEffect(() => {
    // Observe the root, not `.body`: the reading view replaces that element,
    // so an observer pinned to it would stop reporting after one switch away
    // from the library and back. The root is the window's width (no margins,
    // no padding) and outlives every view.
    const root = document.documentElement
    const measure = () => setBoxWidth((prev) => {
      const w = Math.round(root.getBoundingClientRect().width)
      return Math.abs(prev - w) < 0.5 ? prev : w
    })
    const ro = new ResizeObserver(measure)
    ro.observe(root)
    measure()
    return () => ro.disconnect()
  }, [])
  const effective = useMemo(
    () => boxWidth > 0
      ? fitPaneWidths(boxWidth, leftW, rightPct)
      : { leftW, rightPct },
    [boxWidth, leftW, rightPct]
  )

  /**
   * Dragging a pane edge.  Both are clamped against the same floor for the
   * middle pane, so neither drag can squeeze the document list out of
   * existence, and the clamp is recomputed from the live box because the
   * window can be resized between two drags. The neighbouring pane's
   * *visible* width is the one that limits a drag, not the remembered one.
   */
  const dragLeft = (x: number) => {
    const box = bodyRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0) return
    const rightPx = (box.width * effective.rightPct) / 100
    const hi = Math.max(LEFT_MIN, Math.min(LEFT_MAX, box.width - rightPx - MID_MIN))
    setLeftW(Math.round(clampNum(x - box.left, LEFT_MIN, hi)))
  }

  const dragRight = (x: number) => {
    const box = bodyRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0) return
    // the right pane is a share of the window, so the drag is converted to a
    // percentage: the width the user chose then survives a resize
    // `dragLeft` takes Math.max(LEFT_MIN, ...) so its upper bound can never
    // fall below the lower one; clampNum would otherwise answer `hi` itself
    // on a narrow window and persist a width the config door refuses.
    const hi = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, ((box.width - effective.leftW - MID_MIN) / box.width) * 100))
    const pct = ((box.right - x) / box.width) * 100
    setRightPct(Math.round(clampNum(pct, RIGHT_MIN, hi) * 10) / 10)
  }

  /**
   * Remember the widths, but only once the drag has stopped.
   *
   * Saving from the drag's own "mouse up" instead of here is the obvious
   * version and it is wrong: that handler closes over the state of the render
   * it was created in, so releasing inside the same frame as the last move
   * saves the width from before the move.  Waiting on the state settles the
   * question, and the debounce means one write per drag rather than one per
   * frame, which is a hundred writes to a file nobody asked to touch.
   */
  usePersistAfterMount(
    [leftW, rightPct],
    () => {
      void writeConfig({ paneLeft: leftW, paneRight: rightPct })
    },
    PANE_WIDTH_PERSIST_DEBOUNCE_MS,
    configHydrated
  )

  /** Reset and nudge change the same state a drag changes, so the debounced
   *  write above is the only writer. Writing here as well meant one gesture
   *  produced two `setConfig` round trips: an immediate one with just this
   *  edge, then the settled one with both edges 400 ms later. */
  const setLeft = (w: number) => setLeftW(clampLeft(w))
  const setRight = (p: number) => setRightPct(clampRight(p))

  return { bodyRef, effective, dragLeft, dragRight, setLeft, setRight }
}
