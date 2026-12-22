/**
 * What the 全文 button says while its index-status read is out.
 *
 * The press switches the view first and then asks for `ftStatus` under an
 * eight-second ceiling. During that wait the button is disabled, but its
 * label, its tooltip and `aria-pressed` all stay as they were: the tooltip
 * keeps promising "search PDF bodies" while a press does nothing, and the
 * reader's natural conclusion is that the app hung. `aria-busy` says it to
 * the accessibility tree but not to the eye.
 *
 * The other busy controls on this bar already use one shared dot and a whole
 * status sentence, so the toggle uses the same two. The keys rather than the
 * sentences live here: the translator is applied by the caller, and an
 * English interface never assembles a half-translated line.
 *
 * Pure: no React, no IPC, no clock.
 */
export const FULL_TEXT_TOGGLE_KEYS = {
  reading: '正在读取索引状态…',
  leave: '退出全文搜索，回到书目字段',
  enter: '按 PDF 正文搜索，而不是只搜书目字段'
} as const

export interface FullTextToggleView {
  busy: boolean
  titleKey: string
}

export function fullTextToggleView(pending: boolean, inFullText: boolean): FullTextToggleView {
  if (pending) return { busy: true, titleKey: FULL_TEXT_TOGGLE_KEYS.reading }
  return {
    busy: false,
    titleKey: inFullText ? FULL_TEXT_TOGGLE_KEYS.leave : FULL_TEXT_TOGGLE_KEYS.enter
  }
}
