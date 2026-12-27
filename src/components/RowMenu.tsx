import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isCaptureEscapePress } from '../lib/compositionKey'
import {
  MENU_ACCESSIBLE_KEYS,
  menuCloseReturnsFocus,
  menuKeyAction,
  nextMenuIndex,
  type MenuCloseReason
} from '../lib/menuNav'
import {
  clampMenuSpot,
  ROW_MENU_ESTIMATED_HEIGHT,
  ROW_MENU_WIDTH,
  sameMenuSpot
} from '../lib/rowMenuSpot'
import { popoverPressCloses } from '../lib/popoverDismiss'
import { useI18n } from '../lib/i18nContext'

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
   *  rendered text: it can be a paper title, which is the reader's data.
   *  Kept whole for the tooltip and the touch tooltip. */
  head?: string
  /** The clipped version for the 208px card. Without it the tooltip used to
   *  repeat the ellipsis, so a long title was unreadable on every surface. */
  headLabel?: string
  /** Labels and tooltips are translated by the caller. A paper title or a
   *  file path must never pass through the translator: a title that happens
   *  to equal a dictionary key would come back rewritten. */
  items: RowMenuItem[]
  onClose: () => void
}

const W = ROW_MENU_WIDTH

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
export default function RowMenu({ x, y, head, headLabel, items, onClose }: Props) {
  const t = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const opener = useRef<HTMLElement | null>(null)
  /** The first commit already carries a clamped spot, computed from the same
   *  pure rule the layout effect refines with the measured card. A menu that
   *  landed at the raw pointer coordinates for one frame used to flash half
   *  outside the window (and make the box read right after it appeared wrong).
   *  Keeping a position in state also means the card is focusable on that
   *  first commit, so arrow-key navigation still starts where it always did. */
  const [pos, setPos] = useState(() =>
    clampMenuSpot(x, y, W, ROW_MENU_ESTIMATED_HEIGHT, {
      width: window.innerWidth,
      height: window.innerHeight
    })
  )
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
    // Measured width and height replace the estimate used for the first
    // commit: a tall scrollable menu has to fit after `max-height` has been
    // applied, not only in the abstract. One state write per opening keeps
    // the parent's ordinary renders from forcing a layout.
    const next = clampMenuSpot(x, y, el.offsetWidth || W, el.offsetHeight, {
      width: window.innerWidth,
      height: window.innerHeight
    })
    setPos((prev) => (sameMenuSpot(prev, next) ? prev : next))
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
    const onDown = (e: PointerEvent) => {
      // A press on another control owns the focus from here on; this is the
      // one close that must not hand it back to the row. `pointerdown` is the
      // shape of the question, not `mousedown`: a long press that opens the
      // context menu, a pen tap and a finger tap outside the card all have to
      // dismiss it. Chromium only synthesizes compatibility mouse events for
      // the taps it finishes, so a card left open by a scroll-cancelled touch
      // used to hang over the table with no way out. The three toolbar cards
      // and the toolbar dropdown answer the same pure rule.
      const t = e.target as Node | null
      if (popoverPressCloses(!!t && !!ref.current?.contains(t), false)) close('outside')
    }
    const onKey = (e: KeyboardEvent) => {
      if (!isCaptureEscapePress(e)) return
      e.preventDefault()
      e.stopPropagation()
      close('escape')
    }
    const onScroll = (e: Event) => {
      // The card has `max-height` and `overflow-y: auto`, so a long menu
      // scrolls inside itself. A capture-phase window listener sees that
      // scroll too: dismissing on it made the last items unreachable by wheel.
      const t = e.target as Node | null
      if (t && ref.current?.contains(t)) return
      close('scroll')
    }
    const onResize = () => close('resize')
    // capture, so a menu dismissed by a click on a row does not also let that
    // click through and open another one
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    // a scroll moves the rows out from under the menu, and a menu left behind
    // is worse than one dismissed
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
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
    // A shortcut or an IME composition is not one of the menu's keys.
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
    // These keys are ours: the window-level shortcuts must not also move the
    // library list, open a paper or close the sheet under the menu.
    e.preventDefault()
    e.stopPropagation()
    if (action === 'close') return close()
    if (action === 'activate') {
      // A held Enter/Space must not activate the same choice again.
      if (e.repeat) return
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
      // A menu without a name announces only "menu", so a reader cannot tell
      // that the choices belong to the rows just selected. The heading is
      // reader data and stays out of the accessibility name.
      aria-label={t('行操作菜单')}
      // The same key set `onMenuKey` owns, so a menu opened with Shift+F10
      // tells a keyboard reader what it answers before the first arrow press.
      aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}
      style={{ left: pos.left, top: pos.top, width: W }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onMenuKey}
    >
      {/* A menu owns menuitems and separators; the title steps out of the
          owned-children contract, same as the toolbar dropdown's note. */}
      {head && <div className="row-menu-head" title={head} role="presentation">{headLabel ?? head}</div>}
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
            {/* A disabled button is not a focus stop, so its `title` alone
                reaches neither the keyboard nor a screen reader. App already
                puts a whole reason sentence there; give it to the accessible
                name as the toolbar dropdown does. */}
            {it.disabled && it.title && it.title !== it.label && (
              <span className="sr-only"> · {it.title}</span>
            )}
          </button>
        )
      )}
    </div>
  )
}
