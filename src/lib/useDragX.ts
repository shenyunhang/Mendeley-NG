import { useEffect, useRef, useState } from 'react'
import { dragEndOwns, dragPointerOwns, dragStartAllowed } from './dragPointer'

/**
 * Follow a horizontal drag from a pointer press until it is released.
 *
 * The pointer is tracked on `window` rather than on the strip that started the
 * drag: a handle seven pixels wide is outrun by a finger or cursor within a
 * few frames of any real movement, and a drag tracked on the handle itself
 * would stop dead at that moment. That is the whole reason this exists as a
 * hook rather than as two copies of the same six lines.
 *
 * Pointer events, not compatibility mouse events: the handles declare
 * `touch-action: none` and preventing the default on a touch pointerdown
 * removes the synthetic mousemove stream the old listener depended on. One
 * pointer id owns the drag from press to release, so a second finger cannot
 * steer it or cut it short. Capture keeps the events coming when the pointer
 * runs over a pane, and every listener is removed with the same named handler.
 *
 * Moves are coalesced into one per frame. A pointer event can arrive more
 * often than the screen refreshes, and every move here relayouts a list or a
 * PDF, so handing each one through is work nobody can see.
 */
export function useDragX(onMove: (clientX: number) => void) {
  const [on, setOn] = useState(false)
  // the drag outlives the render it started in, so the callback is reached
  // through a ref instead of a closure that would go stale mid-drag
  const moveRef = useRef(onMove)
  moveRef.current = onMove
  const activeId = useRef<number | null>(null)

  useEffect(() => {
    if (!on) return
    let queued = 0
    let lastX = 0
    const flush = () => {
      queued = 0
      moveRef.current(lastX)
    }
    const move = (e: PointerEvent) => {
      if (!dragPointerOwns(activeId.current, e.pointerId)) return
      if (e.pointerType === 'mouse') {
        // The button can come up outside the window (or over an Electron
        // native dialog), in which case no pointerup reaches us. The next
        // move with no button held is the only signal that the drag is over.
        if (!(e.buttons & 1)) {
          up(e)
          return
        }
      }
      // without this the browser starts a text selection in the pane behind
      // and the drag turns into a highlighted paragraph
      e.preventDefault()
      lastX = e.clientX
      if (!queued) queued = requestAnimationFrame(flush)
    }
    const up = (e: Event) => {
      const id = 'pointerId' in e && typeof e.pointerId === 'number' ? e.pointerId : undefined
      if (!dragEndOwns(activeId.current, id)) return
      // the last move may still be waiting for its frame; dropping it would
      // mean a quick flick — down, move, up inside one frame — moved nothing.
      // Idempotent: blur, pointercancel, lostpointercapture and pointerup can
      // all report one end.
      if (queued) {
        cancelAnimationFrame(queued)
        flush()
      }
      activeId.current = null
      setOn(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    // Alt+Tab, a system prompt or a native file dialog takes the release
    // away from this window. Without these the global `body.resizing`
    // cursor and the pointermove listener stayed for the rest of the session,
    // and moving the pointer with no finger down kept changing column widths.
    window.addEventListener('blur', up)
    window.addEventListener('pointercancel', up)
    // A captured element can leave the DOM without a pointercancel; the
    // capture loss is the only notice the drag gets.
    window.addEventListener('lostpointercapture', up)
    // the cursor has to stay a resize cursor even once the pointer has run
    // past the strip and is over a pane or a row
    document.body.classList.add('resizing')
    return () => {
      if (queued) cancelAnimationFrame(queued)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('blur', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('lostpointercapture', up)
      document.body.classList.remove('resizing')
    }
  }, [on])

  const start = (e: React.PointerEvent) => {
    if (!dragStartAllowed(e.pointerType, e.button, activeId.current)) return
    e.preventDefault()
    activeId.current = e.pointerId
    // A synthetic pointer in a smoke run has no real capture to take; a
    // handle that was removed between the press and this line is the same.
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // window listeners still own the drag, so capture is only an extra
    }
    setOn(true)
  }
  return { on, start }
}
