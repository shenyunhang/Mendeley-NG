import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  menuCloseReturnsFocus,
  menuKeyAction,
  nextMenuIndex,
  type MenuCloseReason
} from '../lib/menuNav'

export interface RowMenuItem {
  /** Absent for a separator, which has no label because it is not a choice. */
  label?: string
  title?: string
  /** A rule rather than an action. */
  sep?: boolean
  danger?: boolean
  disabled?: boolean
  run?: () => void
}

interface Props {
  x: number
  y: number
  /** The heading, e.g. how many rows the actions will apply to. Already
   *  rendered text: it can be a paper title, which is the reader's data. */
  head?: string
  /** Labels and tooltips are translated by the caller. A paper title or a
   *  file path must never pass through the translator: a title that happens
   *  to equal a dictionary key would come back rewritten. */
  items: RowMenuItem[]
  onClose: () => void
}

const W = 208
const MARGIN = 8

/**
 * The menu a row answers a right click with.  Everything in it is an action
 * that otherwise costs a trip to the toolbar or a drag across the window.
 *
 * It is a plain absolutely positioned card rather than a native menu: the
 * actions are the renderer's own, and a native menu would mean another round
 * of IPC for every item.
 *
 * `role="menu"` promises arrow keys. It used to keep only an Escape handler,
 * so opening it left the focus on the row underneath: ArrowDown moved the
 * library selection instead of the menu, and Enter opened the paper. The
 * same pure rules as the toolbar dropdown now drive it, and Escape gives the
 * focus back to the row that was right-clicked.
 */
export default function RowMenu({ x, y, head, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const opener = useRef<HTMLElement | null>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [active, setActive] = useState(-1)

  // App passes an inline `() => setMenu(null)`. Making `close` depend on it
  // recreated the four window listeners on every parent render while the
  // menu was open, including the capture-phase mousedown that keeps a
  // dismissing click from opening another menu on the same press. A ref
  // keeps the handler stable without widening any dependency array.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const close = useCallback((reason: MenuCloseReason = 'escape') => {
    onCloseRef.current()
    // A scroll, a resize, Tab or a chosen item all unmount the focused
    // menuitem with the card. Only a press on another control has already
    // put focus somewhere that belongs to that control.
    if (menuCloseReturnsFocus(reason)) opener.current?.focus()
  }, [])

  // Opened downwards and rightwards by default, then pulled back in when that
  // would put part of the card outside the window: a menu that opens
  // half-offscreen is the classic sign of one that does not measure.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const h = el.offsetHeight || 240
    const left =
      x + W + MARGIN > window.innerWidth ? Math.max(MARGIN, x - W) : x
    const top =
      y + h + MARGIN > window.innerHeight ? Math.max(MARGIN, y - h) : y
    setPos({ left, top })
  }, [x, y, items.length])

  useLayoutEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    const first = nextMenuIndex(items, -1, 'first')
    setActive(first)
    itemRefs.current[first]?.focus()
    return () => {
      opener.current = null
    }
  // One mount, one opening: re-running this on every parent render would
  // steal the focus back to the first item while the reader walked the list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      // A press on another control owns the focus from here on; this is the
      // one close that must not hand it back to the row.
      if (!ref.current?.contains(e.target as Node)) close('outside')
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close('escape')
    }
    const onScroll = () => close('scroll')
    const onResize = () => close('resize')
    // capture, so a menu dismissed by a click on a row does not also let that
    // click through and open another one
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    // a scroll moves the rows out from under the menu, and a menu left behind
    // is worse than one dismissed
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [close])

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Tab moves on to the next control; a menu left floating behind that
    // focus is a menu that answers the wrong click.
    if (e.key === 'Tab') {
      close('tab')
      return
    }
    const action = menuKeyAction(e.key)
    if (!action) return
    // These keys are ours: the window-level shortcuts must not also move the
    // library list, open a paper or close the sheet under the menu.
    e.preventDefault()
    e.stopPropagation()
    if (action === 'close') return close()
    if (action === 'activate') {
      itemRefs.current[active]?.click()
      return
    }
    const next = nextMenuIndex(items, active, action)
    if (next < 0) return
    setActive(next)
    itemRefs.current[next]?.focus()
  }

  return (
    <div
      ref={ref}
      className="row-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top, width: W }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onMenuKey}
    >
      {head && <div className="row-menu-head" title={head}>{head}</div>}
      {items.map((it, i) =>
        it.sep ? (
          <div key={'s' + i} className="row-menu-sep" role="separator" />
        ) : (
          <button
            key={it.label}
            ref={(el) => { itemRefs.current[i] = el }}
            className={'row-menu-item' + (it.danger ? ' danger' : '')}
            role="menuitem"
            disabled={it.disabled}
            title={it.title}
            onFocus={() => setActive(i)}
            onClick={() => {
              close('choice')
              it.run?.()
            }}
          >
            {it.label}
          </button>
        )
      )}
    </div>
  )
}
