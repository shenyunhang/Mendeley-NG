import { useDragX } from '../lib/useDragX'
import { useI18n } from '../lib/i18nContext'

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

  return (
    <div
      className={'splitter' + (on ? ' on' : '')}
      title={title ?? t('拖动改变宽度，双击复位')}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel ?? title ?? t('拖动改变宽度，双击复位')}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={onNudge ? 0 : -1}
      onPointerDown={start}
      onDoubleClick={() => onReset?.()}
      onKeyDown={(e) => {
        if (!onNudge) return
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          onNudge(-16)
        } else if (e.key === 'ArrowRight') {
          e.preventDefault()
          onNudge(16)
        }
      }}
    />
  )
}
