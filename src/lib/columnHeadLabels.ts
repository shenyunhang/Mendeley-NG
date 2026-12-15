/**
 * The four sentences one table header owns.
 *
 * The column name is translated up to six times per header: in its title,
 * in the sorting hint, in the drag hint, in the grip's tooltip and in the
 * grip's accessible name. Ten columns therefore paid sixty dictionary
 * lookups plus the same number of interpolated strings on every App render,
 * including the ones caused by index progress ticks.
 *
 * The column definitions and the interface language are the only inputs, so
 * the answer is computed once per change to either and handed to the header
 * by key. Pure: no React, no DOM, no clock.
 */
import { columnFallbackName } from './columnFallbackName'
import type { ColKey, ColumnDef } from './columns'
import type { Translator } from './i18n'

export interface ColumnHeadLabels {
  /** Visible column name. */
  label: string
  /** Tooltip of the header cell: sorting hint plus reorder hint. */
  title: string
  /** Tooltip of the width grip. */
  gripTitle: string
  /** Accessible name of the width grip. */
  gripLabel: string
}

/** Byte-for-byte the strings the old inline header expressions built. */
export function columnHeadLabels(c: ColumnDef, t: Translator): ColumnHeadLabels {
  const name = columnFallbackName(c.label, t)
  return {
    label: t(c.label),
    title:
      (c.sort ? t('按{label}排序　·　', { label: name }) : '') +
      t('左右拖动可以把「{label}」挪到别的位置', { label: name }),
    gripTitle: t('拖动改变「{label}」的宽度，双击复位', { label: name }),
    gripLabel: t('{label} 列宽', { label: name })
  }
}

export function columnHeadLabelTable(
  defs: readonly ColumnDef[],
  t: Translator
): Map<ColKey, ColumnHeadLabels> {
  const out = new Map<ColKey, ColumnHeadLabels>()
  for (const c of defs) out.set(c.key, columnHeadLabels(c, t))
  return out
}
