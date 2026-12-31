import { memo, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { CommandIcon, type CommandName } from './CommandIcon'
import { isCaptureEscapePress } from '../lib/compositionKey'
import { usePopSpot } from '../lib/popspot'
import { MENU_ACCESSIBLE_KEYS, menuKeyAction, nextMenuIndex } from '../lib/menuNav'
import { popoverPressCloses } from '../lib/popoverDismiss'
import { menuItemTitle } from '../lib/menuDisabledHint'

export interface MenuItem {
  /** Absent for a separator, which has no label because it is not a choice. */
  label?: string
  title?: string
  /** Why this entry is off, as a whole sentence in the current language.
   *  Shown instead of `title` while disabled and said out loud from inside
   *  the button; an enabled item ignores it. */
  disabledHint?: string
  disabled?: boolean
  /** The hardware key the window answers with the same command, in
   *  `aria-keyshortcuts` notation. A menu item's `title` is a mouse tooltip;
   *  this is the copy a focused button says out loud. */
  keyshortcuts?: string
  danger?: boolean
  /** A rule rather than an action, for the item that is a different kind of
   *  thing from the ones above it. */
  sep?: boolean
  /** A line of information, e.g. the filtered/total count. Rendered as text,
   *  not as a disabled button: a disabled menu item looks like a command the
   *  reader has somehow failed to enable. */
  note?: boolean
  run?: () => void
}

interface Props {
  icon?: CommandName
  label: string
  title?: string
  /** Why the opener itself is off. A `title` answers "what would this do";
   *  while the button is disabled the reader needs "why can I not do it".
   *  Disabled buttons are not focus stops, so the sentence also goes into
   *  the opener's accessible name, as it already does for disabled items. */
  disabledHint?: string
  disabled?: boolean
  /** Highlighted on the bar itself, for the one case where the menu has
   *  something waiting inside it — an update, say. */
  primary?: boolean
  /** The menu owns a long action outside it; the opener carries its busy
   *  state into the accessibility tree instead of only changing its label. */
  busy?: boolean
  items: MenuItem[]
}

/**
 * Several commands under one entry on the bar.
 *
 * The toolbar is a single row and has to stay one: a button squeezed narrow
 * enough wraps its own label onto two lines, and "检查 / 更新" is harder to
 * read at a glance than a wider button is to fit.  The commands that are not
 * needed every time go in here instead of being squeezed.
 *
 * It stays open until a choice is made, the button is pressed again, Escape,
 * or a press anywhere outside.  It must not close when the pointer leaves the
 * button: the card is `position: fixed` a few pixels below its anchor, so the
 * pointer crosses a strip belonging to neither box on its way to an item.
 * A `mouseleave` on the button therefore dismissed the menu during the
 * ordinary act of reaching for an item, and the horizontal correction near
 * the window edge made the crossing longer and easier to trigger.
 *
 * The column picker and the filter card keep their own pointer-leave rule,
 * but theirs is on the card itself, so moving towards the card never leaves
 * anything.  A dropdown whose items are the whole point of opening it is not
 * the same gesture.
 *
 * Arrow keys, Home/End, Enter/Space and Escape work here too. Opening the
 * menu from the keyboard lands on the first live item, and both Escape and
 * picking a choice give the focus back to the button that opened it rather
 * than dropping it on the body — a keyboard reader should end up where
 * they started.
 *
 * The card is memoised because the toolbar re-renders on every keystroke in
 * the search box. Its own `open` state and refs are unaffected by a skipped
 * render; what changes is that four closed menus no longer re-run their
 * layout effects and allocation of items is decided by the toolbar's memos.
 */
export default memo(function MenuButton({ label, title, disabledHint, disabled, primary, busy, items, icon }: Props) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const spot = usePopSpot(btn, pop, open)

  const close = () => {
    setOpen(false)
    setActive(-1)
    btn.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const first = nextMenuIndex(items, -1, 'first')
    setActive(first)
    // The items have rendered by the time this runs; give the first choice
    // the focus even when the menu was opened with a key rather than a click.
    itemRefs.current[first]?.focus()
    // A press outside is the way out, not a pointer movement.  Capture, so a
    // press on another toolbar button dismisses this menu before that button
    // opens its own; the button and the card are both "inside".
    const outside = (e: PointerEvent) => {
      const t = e.target as Node | null
      const insideCard = !!t && !!pop.current?.contains(t)
      const insideAnchor = !!t && !!btn.current?.contains(t)
      if (!popoverPressCloses(insideCard, insideAnchor)) return
      // `close()` also returns focus, but calling it here would steal the
      // focus of another toolbar button pressed on the same capture turn.
      // Only hand it back when the menu's own card held it; otherwise the
      // next Tab would restart from the top of the window.
      const wasHere = !!pop.current?.contains(document.activeElement)
      setOpen(false)
      setActive(-1)
      if (wasHere) btn.current?.focus()
    }
    // Esc is taken while the event is still travelling down, so that the
    // handler the app keeps on window — which dismisses the settings sheet,
    // the column card and the multi-selection — is not reached on the same
    // press.  One key closing two things is worse than one closing none.
    const h = (e: KeyboardEvent) => {
      if (!isCaptureEscapePress(e)) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', h, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', h, true)
    }
  // `close` and `items` are stable enough for the lifetime of one open menu:
  // re-running this on every parent render would steal the focus back to the
  // first item while the reader was walking down the list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Tab is left to the browser: it moves on to the next control, and a menu
    // left floating behind that focus is a menu that answers the wrong click.
    if (e.key === 'Tab') {
      // `close()` hands the focus back to the opener before the browser moves
      // on; dismissing without it unmounts the focused menuitem and leaves
      // the caret on <body>, so the next Tab starts at the top of the window.
      return close()
    }
    const action = menuKeyAction(e.key)
    if (!action) return
    // A shortcut or an IME composition is not one of the menu's keys, even
    // when its final key happens to be Home or an arrow.
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
    // These keys are ours: the window-level shortcuts must not also move the
    // library list, open a paper or close the sheet under the menu.
    e.preventDefault()
    e.stopPropagation()
    if (action === 'close') return close()
    if (action === 'activate') {
      // A held Enter/Space closes the menu on the first press and leaves the
      // opener focused; its repeat keydown would fire a native click there,
      // reopen the menu and activate the first choice again and again.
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
    <div className="menu-btn">
      <button
        ref={btn}
        className={primary ? 'primary' : ''}
        disabled={disabled}
        title={menuItemTitle(title, disabledHint, !!disabled)}
        aria-busy={busy || undefined}
        // While the menu is closed this button is the control that actually
        // receives ArrowDown / ArrowUp / Escape, so it is the one that has to
        // name those keys to a screen reader. The popup keeps its own copy for
        // the time it is mounted and owns the focus.
        aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // Only the arrows need to open it on their own; Enter and Space
            // are already a click on a button, and the effect focuses the item.
            e.preventDefault()
            e.stopPropagation()
            setOpen(true)
            return
          }
          if (e.key !== 'Enter' && e.key !== ' ') return
          // A held activation key lands on the opener after the first choice
          // closed the card. The browser's synthetic click would reopen it,
          // so claim repeat and IME composition here as well as in the menu.
          if (e.repeat || e.nativeEvent.isComposing) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        {icon ? <><CommandIcon name={icon} /><span className="command-label">{label} ▾</span></> : <>{label} ▾</>}
        {disabled && disabledHint && disabledHint !== label && (
          <span className="sr-only"> · {disabledHint}</span>
        )}
      </button>
      {open && (
        <div
          className="menu-pop"
          role="menu"
          // A menu without a name announces only "menu", so a reader cannot
          // tell which group of commands the choices belong to. The opener's
          // label is already a plain dictionary word with no ▾ in it.
          aria-label={label}
          aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}
          ref={pop}
          style={spot ?? undefined}
          onKeyDown={onMenuKey}
        >
          {items.map((it, i) => {
            // A disabled button is not a focus stop, so its `title` alone
            // reaches neither the keyboard nor a screen reader. The reason
            // becomes part of the button's accessible name instead, the same
            // compensation the plain note below uses for its own tooltip.
            const reason = it.disabled ? (it.disabledHint ?? it.title) : undefined
            return it.sep ? (
              <div key={'s' + i} className="menu-sep" role="separator" />
            ) : it.note ? (
              // A menu owns menuitems and separators only. The plain note is
              // text for the eye, not another choice, so it steps out of the
              // menu's owned children rather than breaking its contract.
              <div key={it.label} className="menu-note" role="presentation" title={it.title}>
                {it.label}
                {/* The note only reaches the eye and a mouse tooltip. Give
                    the same explanation to the accessibility tree instead of
                    leaving a counted line with no sayable context. */}
                {it.title && it.title !== it.label && (
                  <span className="sr-only"> · {it.title}</span>
                )}
              </div>
            ) : (
              <button
                key={it.label}
                ref={(el) => { itemRefs.current[i] = el }}
                className={'menu-item' + (it.danger ? ' danger' : '')}
                role="menuitem"
                disabled={it.disabled}
                aria-keyshortcuts={it.keyshortcuts}
                title={menuItemTitle(it.title, it.disabledHint, !!it.disabled)}
                onFocus={() => setActive(i)}
                onClick={() => {
                  // `close()` also gives the focus back to the opener. A
                  // mouse press and the keyboard's `activate` both land
                  // here, so dismissing without it unmounted the focused
                  // menuitem and dropped the caret on <body> — the next
                  // Tab started again from the top of the window.
                  close()
                  it.run?.()
                }}
              >
                {it.label}
                {reason && reason !== it.label && (
                  <span className="sr-only"> · {reason}</span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
