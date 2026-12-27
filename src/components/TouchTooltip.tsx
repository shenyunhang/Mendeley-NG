/**
 * The one visible surface of `lib/tooltipPress.ts`.
 *
 * A delegated capture listener is used instead of a `title` prop on every
 * button: there are hundreds of them, and a long-press handler on each would
 * mean hundreds of closures per commit. The listener only observes. It never
 * prevents the default, never stops propagation and never arms a timer for a
 * mouse, so the pointer-owned drags, the citation tap controller and the
 * modal veils keep their event order unchanged.
 *
 * The bubble itself is `pointer-events: none` and `role="tooltip"`: it
 * cannot intercept the finger that is still down, and the sentence a mouse
 * would have got on hover is read as the focused control's description
 * rather than queued as a second announcement.
 *
 * A `focusin` listener shares the same bubble with keyboard focus. Chromium
 * never shows a native `title` for a Tab, so a reader navigating the dense
 * toolbars by keyboard had no way to read those sentences either. The
 * `:focus-visible` check is what keeps a mouse press from getting both the
 * native hover bubble and ours, and all the exits below clear both kinds of
 * tip through the same `tipRef`.
 */
import { memo, useEffect, useRef, useState } from 'react'
import { realTimeoutClock } from '../../shared/clocks'
import { createFrameSchedule } from '../lib/frameSchedule'
import {
  createTooltipPress,
  tooltipBox,
  tooltipFocusTarget,
  type TooltipTarget
} from '../lib/tooltipPress'

/** Nearest `title` up the tree, with a small bound so a press on the paper
 *  does not walk to the root looking for one. */
function titleNear(node: EventTarget | null): string | null {
  let el = node instanceof Element ? node : null
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    const text = el.getAttribute('title')
    if (text && text.trim()) return text
  }
  return null
}

function TouchTooltip() {
  const [tip, setTip] = useState<TooltipTarget | null>(null)
  // The state is only for one paint; the controller owns the lifetime. A ref
  // keeps repeated hide answers from committing the same null again.
  const tipRef = useRef<TooltipTarget | null>(null)

  useEffect(() => {
    const press = createTooltipPress(
      realTimeoutClock,
      (target) => {
        tipRef.current = target
        setTip(target)
      },
      () => {
        if (!tipRef.current) return
        tipRef.current = null
        setTip(null)
      }
    )
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return
      const title = titleNear(e.target)
      if (!title) return
      press.down({
        id: e.pointerId,
        type: e.pointerType || 'touch',
        title,
        x: e.clientX,
        y: e.clientY
      })
    }
    const onMove = (e: PointerEvent) =>
      press.move({ id: e.pointerId, x: e.clientX, y: e.clientY })
    const onUp = (e: PointerEvent) => press.up(e.pointerId)
    const onCancel = (e: PointerEvent) => press.cancel(e.pointerId)
    const clearTip = () => {
      if (!tipRef.current) return
      tipRef.current = null
      setTip(null)
    }
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target
      if (!(el instanceof Element) || !el.matches(':focus-visible')) return
      const title = titleNear(el)
      if (!title) return
      const target = tooltipFocusTarget(title, el.getBoundingClientRect())
      if (!target) return
      tipRef.current = target
      setTip(target)
    }
    const invalidate = () => {
      press.invalidate()
      // A scroll, resize or keydown moves the anchor even when no press tip
      // is showing; the keyboard tip has no controller to notice it.
      clearTip()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointermove', onMove, true)
    document.addEventListener('pointerup', onUp, true)
    document.addEventListener('pointercancel', onCancel, true)
    // A capture-phase scroll listener sees scrolling inside a pane too;
    // `window`'s own scroll event does not bubble from an element. Inertial
    // scrolling delivers many of them per frame, and `press.invalidate()`
    // clears two clocks and hides the bubble unconditionally, so coalesce
    // just this arm to one frame. Keydown, focusout and resize stay immediate.
    const scrollInvalidate = createFrameSchedule(
      requestAnimationFrame,
      cancelAnimationFrame,
      invalidate
    )
    document.addEventListener('scroll', scrollInvalidate.schedule, true)
    document.addEventListener('keydown', invalidate, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', clearTip, true)
    window.addEventListener('resize', invalidate)
    return () => {
      press.dispose()
      scrollInvalidate.dispose()
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointermove', onMove, true)
      document.removeEventListener('pointerup', onUp, true)
      document.removeEventListener('pointercancel', onCancel, true)
      document.removeEventListener('scroll', scrollInvalidate.schedule, true)
      document.removeEventListener('keydown', invalidate, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', clearTip, true)
      window.removeEventListener('resize', invalidate)
    }
  }, [])

  if (!tip) return null
  const box = tooltipBox(tip.x, tip.y, window.innerWidth, window.innerHeight)
  // tip.title is read from the control's native `title`, which a screen
  // reader already speaks as the accessible description on focusin. A polite
  // live region on this bubble announced the same sentence a second time.
  return (
    <div
      className="touch-tooltip"
      role="tooltip"
      style={{ left: box.left, top: box.top }}
    >
      {tip.title}
    </div>
  )
}

export default memo(TouchTooltip)
