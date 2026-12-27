import { useRef } from 'react'
import { useDragX } from '../lib/useDragX'
import { useI18n } from '../lib/i18nContext'
import { createDoublePressReset, resetKeyEventAction } from '../lib/resetPress'

interface Props {
  /** Called with the pointer's viewport x on every move of the drag. */
  onMove: (clientX: number) => void
  /** Double click puts the edge back where it started. */
  onReset?: () => void
  title?: string
  /** Nudge with the arrow keys, for anyone not using a mouse. */
  onNudge?: (px: number) => void
  /** Current width and the range the drag clamps to, so a screen reader can
   *  announce what the arrow keys are changing rather than just "separator". */
  value?: number
  min?: number
  max?: number
  ariaLabel?: string
}

/**
 * The draggable edge between two panes.
 *
 * The drag itself lives in `useDragX` rather than here, because the column
 * headers need exactly the same thing and a second copy of "track the pointer
 * on the window" is a second place for it to be wrong.
 */
export default function Splitter({
  onMove, onReset, title, onNudge, value, min = 0, max = 100, ariaLabel
}: Props) {
  const { on, start } = useDragX(onMove)
  const t = useI18n()
  /** `touch-action: none` makes the drag possible and the native double tap
   *  impossible. Two touch presses and Home/Enter answer the same promise
   *  the title makes; a mouse press belongs to `onDoubleClick` alone. */
  const presses = useRef(createDoublePressReset())

  return (
    <div
      className={'splitter' + (on ? ' on' : '')}
      title={title ?? t('拖动改变宽度，双击复位')}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel ?? title ?? t('拖动改变宽度，双击复位')}
      aria-keyshortcuts="ArrowLeft ArrowRight Home Enter"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={onNudge ? 0 : -1}
      onPointerDown={start}
      onPointerUp={(e) => {
        if (presses.current.press({
          pointerType: e.pointerType, x: e.clientX, y: e.clientY, now: e.timeStamp
        })) onReset?.()
      }}
      // Capture keeps move events on this element even when the finger has
      // left the seven-pixel strip, so a real drag can drop the pending pair.
      onPointerMove={(e) => presses.current.move(e.clientX, e.clientY)}
      onPointerCancel={() => presses.current.cancel()}
      onDoubleClick={() => onReset?.()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        const action = resetKeyEventAction(e)
        if (!action) return
        // `role="separator"` is not one of the roles `isClaimedFocus` knows,
        // so the window's library shortcuts answer the same key a second
        // time: Home both reset this edge and jumped to the first paper, and
        // Enter both reset it and opened a paper. The column grips already
        // stop the press here; ownership has to match on both handles.
        e.stopPropagation()
        if (action === 'reset') {
          e.preventDefault()
          onReset?.()
          return
        }
        if (!onNudge) return
        if (action === 'nudge-left') {
          e.preventDefault()
          onNudge(-16)
        } else if (action === 'nudge-right') {
          e.preventDefault()
          onNudge(16)
        }
      }}
    />
  )
}
